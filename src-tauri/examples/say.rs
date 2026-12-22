// Saves recorded replies as WAV files, to check them without the app:
//   cargo run --example say -- <folder> <speed> "3 taken off. 11 GP appointments left." ...
#[path = "../src/replies.rs"]
mod replies;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let speed: f32 = args[1].parse().expect("speed");
    for (i, text) in args[2..].iter().enumerate() {
        let started = std::time::Instant::now();
        let Some(sound) = replies::sound(text, speed) else {
            println!("{i}: not recorded: {text}");
            continue;
        };
        println!("{i}: {:.2}s of sound in {} ms: {text}", sound.len() as f32 / replies::SAMPLE_RATE as f32, started.elapsed().as_millis());
        let size = sound.len() as u32 * 2;
        let mut wav = b"RIFF".to_vec();
        wav.extend((36 + size).to_le_bytes());
        wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
        wav.extend(replies::SAMPLE_RATE.to_le_bytes());
        wav.extend((replies::SAMPLE_RATE * 2).to_le_bytes());
        wav.extend(b"\x02\0\x10\0data");
        wav.extend(size.to_le_bytes());
        wav.extend(sound.iter().flat_map(|s| s.to_le_bytes()));
        std::fs::write(format!("{}/{i:02}.wav", args[0]), wav).expect("save");
    }
}
