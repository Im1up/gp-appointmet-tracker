// Checks what the app hears in recordings, with no microphone or window:
//   cargo run --release --example hear -- ../voice-model/ggml-base.en-q5_1.bin one.wav two.wav
// Prints each one's name, how long it took to understand in milliseconds, and the words. The
// recordings need to be 16 kHz, 16-bit and mono.
#![allow(dead_code)]
#[path = "../src/ears.rs"]
mod ears;
#[path = "../src/replies.rs"]
mod replies;
#[path = "../src/voice.rs"]
mod voice;
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    for file in &args[1..] {
        let (tx, rx) = channel();
        let settings = voice::Settings {
            model: args[0].clone().into(), hands_free: false, hotkey: String::new(), sounds: false,
            speaker: String::new(), rate: 0, input: voice::Input::File(file.into()),
        };
        let listening = match voice::start(settings, move |e| { let _ = tx.send((Instant::now(), e)); }) {
            Ok(voice) => voice,
            Err(e) => { println!("{file}\tERROR {e}"); continue }
        };
        let (mut said, mut thinking, mut took) = (vec![], Instant::now(), 0);
        loop {
            match rx.recv_timeout(Duration::from_secs(20)) {
                Ok((at, voice::Event::Thinking)) => thinking = at,
                Ok((at, voice::Event::Heard { words, .. })) => { took += (at - thinking).as_millis(); said.push(words) }
                Ok((_, voice::Event::Ended)) | Err(_) => break,
                Ok(_) => {}
            }
        }
        listening.stop();
        let name = std::path::Path::new(file).file_stem().unwrap().to_string_lossy().to_string();
        println!("{name}\t{took}\t{}", said.join(" "));
    }
}
