// The recorded replies: a natural voice, made once by tools/voice/record.py and built into the app,
// so nothing has to be downloaded, set up or sent anywhere to use it.
//
// replies.bin holds a few clips for each kind of reply ("11 GP appointments left", "3 taken off").
// A reply is put together from the longest clips that match its words. If any part of it wasn't
// recorded, such as a count higher than expected, there's no sound for it here and the caller reads
// the whole reply in a Windows voice instead.
use std::collections::HashMap;
use std::sync::OnceLock;

pub const SAMPLE_RATE: u32 = 24_000;
const PACK: &[u8] = include_bytes!("replies.bin");
const GAP: usize = SAMPLE_RATE as usize * 13 / 100; // the pause between clips

type Clips = HashMap<&'static str, &'static [u8]>;

// four bytes giving the length of the list, then the list ("words, tab, start, tab, length" on each
// line), then the clips themselves as MP3s
fn clips() -> &'static Clips {
    static CLIPS: OnceLock<Clips> = OnceLock::new();
    CLIPS.get_or_init(|| read_pack().unwrap_or_default())
}

fn read_pack() -> Option<Clips> {
    let size = u32::from_le_bytes(PACK.get(..4)?.try_into().ok()?) as usize;
    let list = std::str::from_utf8(PACK.get(4..4 + size)?).ok()?;
    let sounds = &PACK[4 + size..];
    list.lines()
        .map(|line| {
            let mut parts = line.split('\t');
            let words = parts.next()?;
            let start: usize = parts.next()?.parse().ok()?;
            let length: usize = parts.next()?.parse().ok()?;
            Some((words, sounds.get(start..start + length)?))
        })
        .collect()
}

// lower case without punctuation, the same as key() in tools/voice/replies.py
fn tidy(text: &str) -> Vec<String> {
    let plain: String = text
        .to_lowercase()
        .chars()
        .filter(|c| !matches!(c, '\'' | '’'))
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect();
    plain.split_whitespace().map(String::from).collect()
}

fn find(text: &str) -> Option<Vec<&'static [u8]>> {
    let words = tidy(text);
    let mut found = vec![];
    let mut at = 0;
    while at < words.len() {
        let (end, clip) = (at + 1..=words.len()).rev().find_map(|end| Some((end, *clips().get(words[at..end].join(" ").as_str())?)))?;
        found.push(clip);
        at = end;
    }
    (!found.is_empty()).then_some(found)
}

/// The reply as 16-bit mono sound, or None if part of it wasn't recorded. A speed of 1 is as recorded.
pub fn sound(text: &str, speed: f32) -> Option<Vec<i16>> {
    let mut all: Vec<f32> = vec![];
    for clip in find(text)? {
        if !all.is_empty() {
            all.resize(all.len() + GAP, 0.0);
        }
        let mut reader = nanomp3::SliceReader::<f32>::new(clip);
        let mut part = [0f32; 4096];
        loop {
            match reader.read(&mut part) {
                Ok(0) => break,
                Ok(n) => all.extend_from_slice(&part[..n]),
                Err(_) => return None,
            }
        }
    }
    Some(quicken(&all, speed).iter().map(|s| (s.clamp(-1.0, 1.0) * 32767.0) as i16).collect())
}

// Speeds speech up without raising its pitch: overlapping slices are laid closer together, each one
// nudged to where it lines up best with the slice before (the method is known as WSOLA).
fn quicken(sound: &[f32], speed: f32) -> Vec<f32> {
    const SLICE: usize = 720; // 30 ms
    const STEP: usize = SLICE / 2;
    const NUDGE: usize = 240; // 10 ms either way
    if speed <= 1.01 || sound.len() < SLICE * 4 {
        return sound.to_vec();
    }
    let fade: Vec<f32> = (0..SLICE).map(|i| 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / SLICE as f32).cos()).collect();
    let mut out = vec![0f32; (sound.len() as f32 / speed) as usize + SLICE * 2];
    let (mut taken, mut laid) = (0usize, 0usize);
    loop {
        for i in 0..SLICE {
            out[laid + i] += sound[taken + i] * fade[i];
        }
        laid += STEP;
        let ideal = (laid as f32 * speed) as usize;
        if ideal + NUDGE + SLICE > sound.len() || taken + STEP + SLICE > sound.len() || laid + SLICE > out.len() {
            break;
        }
        let follows = &sound[taken + STEP..taken + STEP + SLICE];
        let mut best = (f32::MIN, ideal);
        for from in (ideal.saturating_sub(NUDGE)..=ideal + NUDGE).step_by(2) {
            let (mut alike, mut power) = (0f32, 1e-6f32);
            for i in (0..SLICE).step_by(3) {
                alike += follows[i] * sound[from + i];
                power += sound[from + i] * sound[from + i];
            }
            let score = alike / power.sqrt();
            if score > best.0 {
                best = (score, from);
            }
        }
        taken = best.1;
    }
    out.truncate(laid + STEP);
    out
}
