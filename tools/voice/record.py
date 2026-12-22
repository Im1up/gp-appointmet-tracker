# Records every reply in replies.py in one fixed voice, checks each one says the right words, and
# packs them into src-tauri/src/replies.bin for the app and voice-engine/replies.bin for the website. Needs an NVIDIA graphics card.
#
#   python record.py <work folder> <voice sample.wav> "<what the sample says>"
#
# The work folder holds the model (qwen-base: Qwen/Qwen3-TTS-12Hz-1.7B-Base from Hugging Face, Apache
# 2.0) and the finished recordings. It can be stopped and run again: only what's missing gets made.
# The voice was made up by Qwen's VoiceDesign model from a description, so it isn't a real person's.
import io, os, re, struct, sys, time
import numpy as np, soundfile as sf, librosa, torch
from replies import MONTHS, ORDINALS, replies

WORK, SAMPLE, SAMPLE_SAYS = sys.argv[1:4]
os.environ["HF_HOME"] = f"{WORK}/models"
BATCH = int(os.environ.get("BATCH", 16))
DONE = f"{WORK}/replies"
PACK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../src-tauri/src/replies.bin")
WEB_PACK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../voice-engine/replies.bin")
RATE = 24000
os.makedirs(DONE, exist_ok=True)
torch.cuda.set_per_process_memory_fraction(0.72)  # past the card's own memory it still works, but ten times slower
path = lambda key: f"{DONE}/{key.replace(' ', '_')}.wav"

from transformers import WhisperForConditionalGeneration, WhisperProcessor
from qwen_tts import Qwen3TTSModel


def tidy_sound(a):
    """Cuts the silence off both ends and evens out the volume."""
    level = librosa.feature.rms(y=a, frame_length=480, hop_length=120)[0]
    loud = np.flatnonzero(level > max(0.004, level.max() * 0.03))
    a = a[max(0, loud[0] * 120 - 720):loud[-1] * 120 + 1440].copy()
    a[:240] *= np.linspace(0, 1, 240)
    a[-720:] *= np.linspace(1, 0, 720)
    voiced = a[np.abs(a) > 0.02]
    return a * min(0.1 / np.sqrt((voiced ** 2).mean()), 0.95 / np.abs(a).max())


hear = WhisperProcessor.from_pretrained("openai/whisper-small.en")
ears = WhisperForConditionalGeneration.from_pretrained("openai/whisper-small.en", torch_dtype=torch.float16).to("cuda")


def heard(sounds):
    x = hear([librosa.resample(np.pad(a, 4800), orig_sr=RATE, target_sr=16000) for a in sounds], sampling_rate=16000, return_tensors="pt").input_features
    with torch.no_grad():
        ids = ears.generate(x.to("cuda", torch.float16), max_new_tokens=60)
    return hear.batch_decode(ids, skip_special_tokens=True)


SOUNDS_LIKE = {"for": "4", "to": "2", "too": "2", "won": "1", "ate": "8", "nun": "none", "eh": "ea"}


def plain(text):
    """Different ways of writing the same words come out the same: 'The fourth of January', '4 January'."""
    for n in range(len(ORDINALS), 0, -1):  # the longer ones first: "twenty-ninth" before "ninth"
        text = re.sub(rf"\b{ORDINALS[n - 1]}\b", str(n), text, flags=re.I)
    text = hear.tokenizer.normalize(re.sub(r"(\d)([A-Za-z])(?!t\b|h\b|d\b)", r"\1\2", text))
    parts = [SOUNDS_LIKE.get(w, w) if len(text.split()) < 3 else w for w in text.split() if w not in ("the", "of", "and")]
    if any(m.lower() in parts for m in MONTHS):
        parts.sort()  # it often writes "the ninth of January" as "January 9th"
    return re.sub(r"[^a-z0-9]", "", re.sub(r"(\d)(st|nd|rd|th)\b", r"\1", " ".join(parts)))


def main():
    wanted = replies()
    missing = [k for k in wanted if not os.path.exists(path(k))]
    print(len(wanted) - len(missing), "already done,", len(missing), "to make", flush=True)
    if missing:
        tts = Qwen3TTSModel.from_pretrained(f"{WORK}/qwen-base", device_map="cuda:0", dtype=torch.bfloat16, attn_implementation="sdpa")
        voice = tts.create_voice_clone_prompt(ref_audio=SAMPLE, ref_text=SAMPLE_SAYS)
        started = time.time()
        for turn in range(8):  # a clip that comes out wrong is made again, up to eight times
            missing = sorted((k for k in missing if not os.path.exists(path(k))), key=lambda k: len(wanted[k]))
            for i in range(0, len(missing), BATCH):
                keys = missing[i:i + BATCH]
                torch.seed()  # different every time, so running this again gets past a clip that kept failing
                longest = max(len(wanted[k]) for k in keys)
                sounds, rate = tts.generate_voice_clone(text=[wanted[k] for k in keys], language=["English"] * len(keys),
                                                        voice_clone_prompt=voice * len(keys), max_new_tokens=int(24 + longest * 1.6))
                assert rate == RATE
                good = [(k, tidy_sound(a)) for k, a in zip(keys, sounds) if len(a) > 2400 and np.abs(a).max() > 0.05]
                for (k, a), text in zip(good, heard([a for _, a in good]) if good else []):
                    seconds = len(a) / RATE
                    if plain(text) == plain(wanted[k]) and seconds < 0.75 + len(wanted[k]) * 0.11:
                        sf.write(path(k), a, RATE)
                    elif turn > 1:
                        print("  again:", k, "| heard", text.strip(), f"| {seconds:.1f}s", flush=True)
                torch.cuda.empty_cache()
                if i // BATCH % 10 == 0:
                    print(f"turn {turn}: {i + len(keys)}/{len(missing)} in {time.time() - started:.0f}s, {torch.cuda.max_memory_allocated() / 1e9:.1f} GB", flush=True)
    missing = [k for k in wanted if not os.path.exists(path(k))]
    print(len(missing), "couldn't be made:", missing, flush=True)

    ready = [k for k in wanted if k not in missing]
    pack(PACK, ready, format="MP3", subtype="MPEG_LAYER_III", bitrate_mode="CONSTANT", compression_level=0.8)
    pack(WEB_PACK, ready, format="OGG", subtype="OPUS", compression_level=0.95)  # half the size, for the website to download


def pack(file, keys, **how):
    index, sounds = [], b""
    for k in keys:
        a, _ = sf.read(path(k), dtype="float32")
        clip = io.BytesIO()
        sf.write(clip, a, RATE, **how)
        index.append(f"{k}\t{len(sounds)}\t{clip.tell()}\n")
        sounds += clip.getvalue()
    index = "".join(index).encode()
    with open(file, "wb") as f:
        f.write(struct.pack("<I", len(index)) + index + sounds)
    print(f"packed {len(keys)} replies into {os.path.getsize(file) / 1e6:.1f} MB")


main()
