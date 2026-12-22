// Voice: listens for a command while another program is in front, and reads replies out.
//
// ears.rs does the hearing: everything is worked out on this computer and nothing is recorded, saved
// or sent anywhere, which matters in rooms where patients are talking. The microphone is only open
// while it's listening: after the shortcut or the button, or all the time if hands-free is on.
// Replies are the recorded ones (replies.rs) or one of Windows' voices. One thread owns everything
// here, because Windows' voices and shortcuts both belong to the thread that set them up. It reports
// what was said; voice.js decides what it means.
use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver, Sender, TryRecvError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use windows::core::{w, Interface, GUID, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Media::Audio::{WAVEFORMATEX, WAVE_FORMAT_PCM};
use windows::Win32::Media::Speech::*;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
};
use windows::Win32::System::Diagnostics::Debug::Beep;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT, VK_F9, VK_PAUSE, VK_SPACE,
};
use windows::Win32::UI::Shell::SHCreateMemStream;
use windows::Win32::UI::WindowsAndMessaging::{PeekMessageW, MSG, PM_REMOVE, WM_HOTKEY};

use crate::ears::{Microphone, Spotter, Talk, Whisper, RATE};
use crate::replies;

/// The speaker id for the recorded replies.
pub const RECORDED: &str = "recorded";
// says that a sound stream comes with a WAVEFORMATEX (SPDFID_WaveFormatEx in Microsoft's sapi.h)
const WAVE_FORMAT: GUID = GUID::from_u128(0xc31adbae_527f_4ff5_a230_f62bb61ff70c);
const HOTKEY_ID: i32 = 1;
const WAIT_FOR_TALK: Duration = Duration::from_secs(8);
const WAIT_FOR_ANSWER: Duration = Duration::from_secs(12);

pub enum Input {
    #[allow(dead_code)]
    Microphone,
    #[allow(dead_code)] // used by examples/hear.rs, which tests from recordings
    File(PathBuf),
}

pub struct Settings {
    pub model: PathBuf,
    pub hands_free: bool,
    pub hotkey: String,
    pub sounds: bool,
    /// one of the ids from `voices()`, or RECORDED; anything else means the first Windows voice found
    pub speaker: String,
    /// how fast replies are read, from -10 to 10
    pub rate: i32,
    pub input: Input,
}

enum Order {
    Say(String),
    Listen,
    Ask,
    Stop,
}

pub struct Voice {
    orders: Sender<Order>,
    thread: JoinHandle<()>,
}

impl Voice {
    #[allow(dead_code)]
    pub fn say(&self, words: String) {
        let _ = self.orders.send(Order::Say(words));
    }
    /// Same as pressing the shortcut: starts listening, or if it already is, says they've finished.
    #[allow(dead_code)]
    pub fn listen(&self) {
        let _ = self.orders.send(Order::Listen);
    }
    /// Listens for an answer as soon as the question has been read out.
    #[allow(dead_code)]
    pub fn ask(&self) {
        let _ = self.orders.send(Order::Ask);
    }
    /// Returns once the microphone and the shortcut have been let go.
    pub fn stop(self) {
        let _ = self.orders.send(Order::Stop);
        let _ = self.thread.join();
    }
}

pub enum Event {
    Listening,
    Thinking,
    /// the words, and whether they came from hands-free listening
    Heard { words: String, hands_free: bool },
    /// it was asked to listen, but nothing was said
    Unclear,
    Trouble(String),
    /// a recording being tested has finished
    Ended,
}

/// Starts listening. Returns once it's ready, or says why it couldn't start.
pub fn start(settings: Settings, report: impl Fn(Event) + Send + 'static) -> Result<Voice, String> {
    let (orders, inbox) = channel();
    let (ready, started) = channel();
    let thread = std::thread::spawn(move || unsafe {
        let com = CoInitializeEx(None, COINIT_MULTITHREADED);
        match Talker::new(&settings) {
            Ok((talker, whisper)) => {
                let _ = ready.send(Ok(()));
                talker.run(whisper, settings, inbox, report);
            }
            Err(message) => {
                let _ = ready.send(Err(message));
            }
        }
        let _ = UnregisterHotKey(None, HOTKEY_ID);
        if com.is_ok() {
            CoUninitialize();
        }
    });
    started
        .recv_timeout(Duration::from_secs(15))
        .unwrap_or_else(|_| Err("Voice didn't start. Try turning it off and on again.".into()))
        .map(|_| Voice { orders, thread })
}

fn hotkey(name: &str) -> (HOT_KEY_MODIFIERS, u32) {
    match name {
        "ctrl-alt-space" => (MOD_CONTROL | MOD_ALT, VK_SPACE.0 as u32),
        "ctrl-f9" => (MOD_CONTROL, VK_F9.0 as u32),
        "pause" => (HOT_KEY_MODIFIERS(0), VK_PAUSE.0 as u32),
        _ => (MOD_CONTROL | MOD_SHIFT, VK_SPACE.0 as u32),
    }
}

struct Talker {
    voice: Option<ISpVoice>,
    /// how fast to play the recorded replies, if that's the voice chosen
    recorded: Option<f32>,
}

impl Talker {
    unsafe fn new(settings: &Settings) -> Result<(Self, Whisper), String> {
        let whisper = Whisper::load(&settings.model)?;
        if let Input::Microphone = settings.input {
            Microphone::open()?; // find out now if it can't be used, then let it go
            let (modifiers, key) = hotkey(&settings.hotkey);
            RegisterHotKey(None, HOTKEY_ID, modifiers | MOD_NOREPEAT, key)
                .map_err(|_| "Another program is already using that shortcut. Choose a different one.".to_string())?;
        }
        Ok((Self::with_voice(settings), whisper))
    }

    unsafe fn with_voice(settings: &Settings) -> Self {
        let voice: Option<ISpVoice> = CoCreateInstance(&SpVoice, None, CLSCTX_ALL).ok();
        if let Some(voice) = &voice {
            let speakers = installed_voices();
            let chosen = speakers.iter().find(|s| s.id == settings.speaker).or(speakers.first());
            if let Some(token) = chosen.and_then(|s| voice_token(&s.id)) {
                let _ = voice.SetVoice(&token); // if it can't be used, Windows' default stays
            }
            let _ = voice.SetRate(settings.rate.clamp(-10, 10));
        }
        // Windows' voices take a rate from -10 to 10; this gives the recordings steps of a similar size
        let recorded = (settings.speaker == RECORDED).then(|| 1.0 + settings.rate.clamp(0, 10) as f32 * 0.06);
        Self { voice, recorded }
    }

    unsafe fn speak(&self, text: &str, flags: i32) -> bool {
        let Some(voice) = &self.voice else { return false };
        let text = HSTRING::from(text);
        voice.Speak(&text, flags as u32, None).is_ok()
    }

    unsafe fn reply(&self, text: &str) -> bool {
        let sound = self.recorded.and_then(|speed| replies::sound(text, speed));
        sound.is_some_and(|sound| self.play(&sound).is_ok()) || self.speak(text, SPF_ASYNC.0 | SPF_PURGEBEFORESPEAK.0 | SPF_IS_NOT_XML.0)
    }

    // plays through the Windows voice, so it's cut off and waited for in the same way as speech
    unsafe fn play(&self, sound: &[i16]) -> windows::core::Result<()> {
        let missing = || windows::core::Error::from(windows::Win32::Foundation::E_FAIL);
        let voice = self.voice.as_ref().ok_or_else(missing)?;
        let bytes: Vec<u8> = sound.iter().flat_map(|s| s.to_le_bytes()).collect();
        let memory = SHCreateMemStream(Some(&bytes)).ok_or_else(missing)?;
        let format = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: 1,
            nSamplesPerSec: replies::SAMPLE_RATE,
            nAvgBytesPerSec: replies::SAMPLE_RATE * 2,
            nBlockAlign: 2,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        let stream: ISpStream = CoCreateInstance(&SpStream, None, CLSCTX_ALL)?;
        stream.SetBaseStream(&memory, &WAVE_FORMAT, &format)?;
        voice.SpeakStream(&stream, (SPF_ASYNC.0 | SPF_PURGEBEFORESPEAK.0) as u32, None)
    }

    unsafe fn is_speaking(&self) -> bool {
        let Some(voice) = &self.voice else { return false };
        // called directly because the usual wrapper hides the difference between "done" and "not yet";
        // GetStatus isn't used because it misses the end of a reply played into a file, as the test does
        (Interface::vtable(voice).WaitUntilDone)(voice.as_raw(), 0) != windows::Win32::Foundation::S_OK
    }

    unsafe fn run(self, whisper: Whisper, settings: Settings, inbox: Receiver<Order>, report: impl Fn(Event)) {
        let mut recording = match &settings.input {
            Input::File(path) => Some(read_wav(path)),
            Input::Microphone => None,
        };
        let testing = recording.is_some();
        let mut microphone: Option<Microphone> = None;
        let mut spotter = Spotter::new();
        let mut asked: Option<Instant> = None; // when the shortcut or button was pressed, while it's still waiting
        let mut speaking = false;
        let mut patience = WAIT_FOR_TALK;
        let mut asking = false; // a question is being read out, and the answer comes next
        let mut retry_at = Instant::now();
        let mut complained = false;

        loop {
            let mut pressed = false;
            let mut message = MSG::default();
            while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                pressed |= message.message == WM_HOTKEY;
            }
            match inbox.try_recv() {
                Ok(Order::Say(text)) => speaking = self.reply(&text),
                Ok(Order::Listen) => pressed = true,
                Ok(Order::Ask) => asking = asked.is_none(),
                Ok(Order::Stop) | Err(TryRecvError::Disconnected) => break,
                Err(TryRecvError::Empty) => {}
            }

            if pressed {
                if asked.is_none() {
                    patience = if asking { WAIT_FOR_ANSWER } else { WAIT_FOR_TALK };
                }
                asking = false;
            } else if asking && !(speaking && self.is_speaking()) {
                asking = false;
                pressed = true;
                patience = WAIT_FOR_ANSWER;
            }

            let mut finished: Option<Vec<f32>> = None;
            if pressed && asked.is_some() {
                match spotter.finish() {
                    Some(said) => finished = Some(said), // pressed again: they've finished talking, so don't wait for the pause
                    None => asked = Some(Instant::now()), // nothing said yet: start the wait again
                }
            } else if pressed {
                self.speak("", SPF_ASYNC.0 | SPF_PURGEBEFORESPEAK.0); // cuts off any reply still being read out
                speaking = false;
                microphone = None;
                if settings.sounds {
                    let _ = Beep(880, 90); // before the microphone opens, so it isn't heard as speech
                }
                report(Event::Listening);
                spotter = Spotter::new();
                asked = Some(Instant::now());
                retry_at = Instant::now();
            }

            // never listen while talking, or it would hear itself
            speaking = speaking && self.is_speaking();
            let wanted = !testing && !speaking && (asked.is_some() || settings.hands_free);
            if !wanted && microphone.is_some() {
                microphone = None;
                spotter = Spotter::new();
            } else if wanted && microphone.is_none() && Instant::now() >= retry_at {
                match Microphone::open() {
                    Ok(open) => {
                        microphone = Some(open);
                        complained = false;
                    }
                    Err(problem) => {
                        // unplugged, or blocked in Windows: say so once, and keep trying quietly
                        asked = None;
                        retry_at = Instant::now() + Duration::from_secs(5);
                        if !complained {
                            complained = true;
                            report(Event::Trouble(problem));
                        }
                    }
                }
            }

            if finished.is_none() {
                let sound = match (&mut recording, &mut microphone) {
                    (Some(sound), _) => {
                        let piece = sound.len().min(RATE / 10);
                        sound.drain(..piece).collect()
                    }
                    (None, Some(open)) => open.listen().unwrap_or_else(|_| {
                        microphone = None;
                        vec![]
                    }),
                    _ => vec![],
                };
                let ended = testing && sound.is_empty();
                match spotter.hear(&sound) {
                    Talk::Done(said) => finished = Some(said),
                    Talk::TooLong if asked.is_some() => finished = Some(vec![]),
                    Talk::Quiet if asked.is_some_and(|since| since.elapsed() > patience) => finished = Some(vec![]),
                    _ if ended => finished = Some(spotter.finish().unwrap_or_default()),
                    _ => {}
                }
                if ended && finished.as_ref().is_some_and(|said| said.is_empty()) {
                    report(Event::Ended);
                    return;
                }
            }

            if let Some(said) = finished {
                let hands_free = asked.take().is_none() && settings.hands_free;
                if !settings.hands_free {
                    microphone = None; // off before working out the words, not after
                }
                if !hands_free && !said.is_empty() {
                    report(Event::Thinking);
                }
                match (!said.is_empty()).then(|| whisper.words(&said)).flatten() {
                    Some(words) => report(Event::Heard { words, hands_free }),
                    None if !hands_free => report(Event::Unclear),
                    None => {}
                }
            }
            if !testing {
                std::thread::sleep(Duration::from_millis(30));
            }
        }
    }
}

// 16 kHz, 16-bit, mono, for testing
fn read_wav(path: &std::path::Path) -> Vec<f32> {
    let bytes = std::fs::read(path).unwrap_or_default();
    bytes.get(44..).unwrap_or_default().chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect()
}

pub struct Speaker {
    pub id: String,
    pub name: String,
}

// Windows keeps two sets of voices. The newer "OneCore" set has more British ones, so it goes first.
const VOICE_LISTS: [PCWSTR; 2] = [
    w!("HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Speech_OneCore\\Voices"),
    w!("HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Speech\\Voices"),
];

/// The English voices installed on this computer, British ones first.
#[allow(dead_code)]
pub fn voices() -> Vec<Speaker> {
    std::thread::spawn(|| unsafe {
        let com = CoInitializeEx(None, COINIT_MULTITHREADED);
        let found = installed_voices();
        if com.is_ok() {
            CoUninitialize();
        }
        found
    })
    .join()
    .unwrap_or_default()
}

unsafe fn installed_voices() -> Vec<Speaker> {
    let mut found: Vec<(bool, Speaker)> = vec![];
    for list in VOICE_LISTS {
        let Ok(category) = CoCreateInstance::<_, ISpObjectTokenCategory>(&SpObjectTokenCategory, None, CLSCTX_ALL) else { continue };
        if category.SetId(list, false).is_err() {
            continue;
        }
        for (british, language) in [(true, w!("Language=809")), (false, w!("Language=409"))] {
            let Ok(set) = category.EnumTokens(language, None) else { continue };
            loop {
                let mut token = None;
                if set.Next(1, &mut token, None).is_err() {
                    break;
                }
                let Some(token) = token else { break };
                let (Ok(id), Ok(name)) = (token.GetId(), token.GetStringValue(None)) else { continue };
                let speaker = Speaker { id: take_text(id), name: take_text(name) };
                if !speaker.id.is_empty() && !found.iter().any(|(_, s)| s.id == speaker.id) {
                    found.push((british, speaker));
                }
            }
        }
    }
    found.sort_by_key(|(british, _)| !british); // stable, so the newer list still leads within each
    found.into_iter().map(|(_, s)| s).collect()
}

unsafe fn voice_token(id: &str) -> Option<ISpObjectToken> {
    let token: ISpObjectToken = CoCreateInstance(&SpObjectToken, None, CLSCTX_ALL).ok()?;
    token.SetId(None, &HSTRING::from(id), false).ok()?;
    Some(token)
}

unsafe fn take_text(text: PWSTR) -> String {
    let out = text.to_string().unwrap_or_default();
    CoTaskMemFree(Some(text.0 as _));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // plays a recorded reply into a file instead of the speakers, and checks all of it arrives
    #[test]
    fn recorded_replies_play() {
        let folder = std::env::temp_dir();
        let played = folder.join("tracker-test-out.wav");
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let settings = Settings { model: PathBuf::new(), hands_free: false, hotkey: String::new(), sounds: true, speaker: RECORDED.into(), rate: 3, input: Input::File(PathBuf::new()) };
            let listener = Talker::with_voice(&settings);
            let format = WAVEFORMATEX { wFormatTag: 1, nChannels: 1, nSamplesPerSec: 24_000, nAvgBytesPerSec: 48_000, nBlockAlign: 2, wBitsPerSample: 16, cbSize: 0 };
            let file: ISpStream = CoCreateInstance(&SpStream, None, CLSCTX_ALL).unwrap();
            file.BindToFile(&HSTRING::from(played.as_os_str()), SPFM_CREATE_ALWAYS, Some(&WAVE_FORMAT), Some(&format), 0).unwrap();
            let voice = listener.voice.as_ref().unwrap();
            voice.SetOutput(&file, false).unwrap();
            let sound = replies::sound("3 taken off. 11 GP appointments left.", listener.recorded.unwrap()).unwrap();
            listener.play(&sound).unwrap();
            assert!(listener.is_speaking());
            voice.WaitUntilDone(10_000).unwrap();
            let finished = Instant::now();
            while listener.is_speaking() {
                assert!(finished.elapsed() < Duration::from_secs(1), "still says it's speaking, so hands-free would stay deaf");
                std::thread::sleep(Duration::from_millis(5));
            }
            file.Close().unwrap();
            let bytes = std::fs::read(&played).unwrap();
            let expected: Vec<u8> = sound.iter().flat_map(|s| s.to_le_bytes()).collect();
            assert!(bytes.windows(4000).any(|w| w == &expected[20_000..24_000]), "the sound that came out isn't the recording");
            assert!(bytes.len() >= expected.len());
        }
    }
}
