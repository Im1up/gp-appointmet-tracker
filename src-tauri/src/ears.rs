// Ears for voice.rs: the microphone, spotting when someone starts and stops talking, and turning
// what they said into words. The words come from Whisper, a speech model that runs on this
// computer. Sound is only ever held in memory, and is gone once it's been turned into words.
use std::collections::VecDeque;
use std::path::Path;

use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};
use windows::Win32::Media::Audio::*;
use windows::core::PSTR;

pub const RATE: usize = 16_000;
const FRAME: usize = RATE * 30 / 1000; // 30 ms, the size of each piece of sound looked at
const BEFORE: usize = 12; // frames kept from before the talking starts, so the first word isn't clipped
const PAUSE: usize = 25; // this many quiet frames (0.75 s) means they've finished
const LONGEST: usize = 9 * RATE; // commands are short; anything longer is conversation
// Tells Whisper which unusual words to expect. It's a plain list, not commands, because on a bad
// day Whisper can repeat its hint back, and that mustn't change a count.
const HINT: &str = "At the surgery we count EA, SDA, resp hub, routine and on the day appointments. How many EAs, SDAs? Take off, add, minus, set to.";

pub struct Whisper(WhisperContext);

impl Whisper {
    pub fn load(model: &Path) -> Result<Self, String> {
        if !(is_x86_feature_detected!("avx2") && is_x86_feature_detected!("fma") && is_x86_feature_detected!("f16c") && is_x86_feature_detected!("bmi2")) {
            return Err("This computer's processor is too old for voice.".into());
        }
        whisper_rs::install_logging_hooks(); // keeps it quiet
        WhisperContext::new_with_params(model, WhisperContextParameters::default())
            .map(Self)
            .map_err(|_| "The voice files are damaged. Turn Voice off and on again to fetch them.".into())
    }

    pub fn words(&self, sound: &[f32]) -> Option<String> {
        let mut padded = sound.to_vec();
        padded.resize(sound.len() + RATE * 8 / 10, 0.0); // it needs a little silence to know the end
        let mut how = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        let cores = std::thread::available_parallelism().map_or(4, |n| n.get());
        how.set_n_threads((cores / 2).clamp(2, 4) as i32);
        how.set_language(Some("en"));
        how.set_initial_prompt(HINT);
        how.set_audio_ctx(512); // look at 10 seconds rather than its usual 30, which is much quicker
        how.set_no_timestamps(true);
        how.set_single_segment(true);
        how.set_no_context(true);
        how.set_temperature_inc(0.0);
        how.set_suppress_nst(true);
        how.set_max_tokens(48);
        how.set_print_progress(false);
        how.set_print_realtime(false);
        how.set_print_timestamps(false);
        let mut state = self.0.create_state().ok()?;
        state.full(how, &padded).ok()?;
        let text: String = (0..state.full_n_segments()).filter_map(|i| state.get_segment(i).map(|s| s.to_string())).collect();
        let text = text.trim().to_string();
        (!text.is_empty()).then_some(text)
    }
}

pub enum Talk {
    Quiet,
    Going,
    /// someone has just finished saying this
    Done(Vec<f32>),
    /// it went on too long to be a command, so it was dropped
    TooLong,
}

/// Finds the talking in a stream of sound, by how much louder it is than the room.
pub struct Spotter {
    room: f32,
    waiting: Vec<f32>, // sound that doesn't fill a frame yet
    before: VecDeque<Vec<f32>>,
    said: Vec<f32>,
    loud: usize,
    quiet: usize,
    skipping: bool,
}

impl Spotter {
    pub fn new() -> Self {
        Self { room: 0.004, waiting: vec![], before: VecDeque::new(), said: vec![], loud: 0, quiet: 0, skipping: false }
    }

    pub fn hear(&mut self, sound: &[f32]) -> Talk {
        self.waiting.extend_from_slice(sound);
        let mut now = if self.said.is_empty() { Talk::Quiet } else { Talk::Going };
        while self.waiting.len() >= FRAME {
            let frame: Vec<f32> = self.waiting.drain(..FRAME).collect();
            let level = (frame.iter().map(|s| s * s).sum::<f32>() / FRAME as f32).sqrt();
            // the room's own noise: falls quickly to a quieter level and creeps up to a louder one
            self.room = if level < self.room { self.room * 0.8 + level * 0.2 } else { self.room * 1.005 }.clamp(0.0005, 0.05);
            let talking = level > (self.room * 3.0).max(0.004);
            if self.said.is_empty() {
                self.before.push_back(frame);
                self.loud = if talking { self.loud + 1 } else { 0 };
                if self.loud >= 3 {
                    self.said = self.before.drain(..).flatten().collect();
                    self.quiet = 0;
                    now = Talk::Going;
                } else if self.before.len() > BEFORE {
                    self.before.pop_front();
                }
                continue;
            }
            self.quiet = if talking { 0 } else { self.quiet + 1 };
            if !self.skipping {
                self.said.extend_from_slice(&frame);
            }
            if self.quiet >= PAUSE {
                let skipped = self.skipping;
                let said = self.start_again();
                return if skipped { Talk::TooLong } else { Talk::Done(said) };
            }
            self.skipping |= self.said.len() > LONGEST;
        }
        now
    }

    /// Whatever has been said so far, for when they press the button to say they've finished.
    pub fn finish(&mut self) -> Option<Vec<f32>> {
        let skipped = self.skipping;
        let said = self.start_again();
        (!said.is_empty() && !skipped).then_some(said)
    }

    fn start_again(&mut self) -> Vec<f32> {
        self.loud = 0;
        self.quiet = 0;
        self.skipping = false;
        self.before.clear();
        std::mem::take(&mut self.said)
    }
}

const HEADER: u32 = std::mem::size_of::<WAVEHDR>() as u32;

/// The microphone Windows is set to use. It's open for as long as this exists.
pub struct Microphone {
    device: HWAVEIN,
    pieces: Vec<Box<(WAVEHDR, [i16; FRAME])>>,
    next: usize,
}

impl Microphone {
    pub fn open() -> Result<Self, String> {
        let format = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: 1,
            nSamplesPerSec: RATE as u32,
            nAvgBytesPerSec: RATE as u32 * 2,
            nBlockAlign: 2,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        unsafe {
            if waveInGetNumDevs() == 0 {
                return Err("Windows couldn't find a microphone. Check one is plugged in.".into());
            }
            let mut device = HWAVEIN::default();
            if waveInOpen(Some(&mut device), WAVE_MAPPER, &format, None, None, CALLBACK_NULL) != 0 {
                return Err("The microphone isn't available. Check it's plugged in, and that Windows Settings lets desktop apps use it (Privacy & security, then Microphone).".into());
            }
            let mut mic = Self { device, pieces: vec![], next: 0 };
            for _ in 0..80 { // 2.4 seconds' worth, so nothing's missed while it's working out some words
                let mut piece = Box::new((WAVEHDR::default(), [0i16; FRAME]));
                piece.0.lpData = PSTR(piece.1.as_mut_ptr() as *mut u8);
                piece.0.dwBufferLength = (FRAME * 2) as u32;
                waveInPrepareHeader(device, &mut piece.0, HEADER);
                waveInAddBuffer(device, &mut piece.0, HEADER);
                mic.pieces.push(piece);
            }
            if waveInStart(device) != 0 {
                return Err("The microphone wouldn't start. Another program may be using it.".into());
            }
            Ok(mic)
        }
    }

    /// The sound that has arrived since last time, or an error if the microphone has gone.
    pub fn listen(&mut self) -> Result<Vec<f32>, ()> {
        let mut sound = vec![];
        for _ in 0..self.pieces.len() {
            let piece = &mut self.pieces[self.next];
            // Windows fills these in the background, so the flag has to be read afresh
            let header = unsafe { std::ptr::read_volatile(&piece.0) };
            if header.dwFlags & WHDR_DONE == 0 {
                break;
            }
            let count = (header.dwBytesRecorded as usize / 2).min(FRAME);
            sound.extend(piece.1[..count].iter().map(|s| *s as f32 / 32768.0));
            if unsafe { waveInAddBuffer(self.device, &mut piece.0, HEADER) } != 0 {
                return Err(());
            }
            self.next = (self.next + 1) % self.pieces.len();
        }
        Ok(sound)
    }
}

impl Drop for Microphone {
    fn drop(&mut self) {
        unsafe {
            waveInReset(self.device); // hands every piece back, so they're safe to let go of
            for piece in &mut self.pieces {
                waveInUnprepareHeader(self.device, &mut piece.0, HEADER);
            }
            waveInClose(self.device);
        }
    }
}
