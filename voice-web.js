/* Voice on the website. The Windows app does its listening and talking in Rust (src-tauri/src);
   this does the same jobs with what a browser has, and answers to the same names, so app.js treats
   both alike. Everything happens on this computer: sound is only held in memory until it has been
   turned into words, and is never sent anywhere. */
(function () {
  "use strict";
  if (location.hostname === "tauri.localhost") return;

  const FILES = window.TRACKER_VOICE_WEB; // from tools/build.mjs: where the engine and recordings are
  const supported = !!(FILES && window.crossOriginIsolated && window.isSecureContext && navigator.mediaDevices && window.AudioWorkletNode && window.caches);
  const STORE = "appts-tracker-voice";
  const RATE = 16000, FRAME = 480;
  let settings = null, model = null, worker = null, engine = null, recordings = null, playing = null, asked = 0;
  const jobs = new Map();

  // ---------- files kept in the browser ----------
  async function kept(name) {
    const hit = await (await caches.open(STORE)).match(`/voice/${name}`);
    return hit ? new Uint8Array(await hit.arrayBuffer()) : null;
  }
  async function keep(name, bytes, replaces) {
    const store = await caches.open(STORE);
    for (const old of await store.keys()) if (replaces.test(old.url)) await store.delete(old);
    await store.put(`/voice/${name}`, new Response(bytes));
  }

  // ---------- turning sound into words ----------
  function ask(message, move) {
    return new Promise((resolve, reject) => {
      const id = ++asked;
      jobs.set(id, { resolve, reject });
      worker.postMessage({ id, ...message }, move || []);
      setTimeout(() => { if (jobs.delete(id)) { reject(new Error("Voice took too long. Try again.")); stopEngine(); } }, 45000);
    });
  }
  // starts the first time someone speaks, as it takes a second and a fair bit of memory
  function startEngine() {
    if (engine) return engine;
    engine = (async () => {
      const bytes = (await kept(settings.model)) || model;
      if (!bytes) throw new Error("The voice files have gone. Turn Voice off and on again to fetch them.");
      const at = (f) => new URL(`voice-engine/${f}?v=${FILES.v}`, location.href).href;
      worker = new Worker(at("voice-worker.js"));
      worker.onmessage = ({ data }) => {
        const job = jobs.get(data.id);
        jobs.delete(data.id);
        if (job) data.error ? job.reject(new Error(data.error)) : job.resolve(data.words);
      };
      worker.onerror = () => { jobs.forEach((j) => j.reject(new Error("Voice stopped working. Turn it off and on again."))); jobs.clear(); };
      await ask({ script: at("whisper.js"), wasm: at("whisper.wasm"), model: bytes });
    })();
    engine.catch(stopEngine);
    return engine;
  }
  // it holds about 700 MB, so it's let go after five quiet minutes; starting it again takes a second
  let restAt = null;
  function restEngine() {
    clearTimeout(restAt);
    restAt = setTimeout(() => { if (listening || jobs.size) restEngine(); else stopEngine(); }, 300000);
  }
  function stopEngine() {
    if (worker) worker.terminate();
    worker = engine = null;
  }

  // ---------- spotting when someone starts and stops talking (the same rules as Spotter in ears.rs) ----------
  function makeSpotter() {
    let room = 0.004, before = [], said = [], loud = 0, quiet = 0;
    const all = () => { const out = new Float32Array(said.length * FRAME); said.forEach((f, i) => out.set(f, i * FRAME)); return out; };
    return {
      get talking() { return said.length > 0; },
      all,
      // true once they've finished
      hear(frame) {
        const level = Math.sqrt(frame.reduce((n, s) => n + s * s, 0) / FRAME);
        room = Math.min(0.05, Math.max(0.0005, level < room ? room * 0.8 + level * 0.2 : room * 1.005));
        const talking = level > Math.max(room * 3, 0.004);
        if (!said.length) {
          before.push(frame);
          loud = talking ? loud + 1 : 0;
          if (loud >= 3) { said = before; before = []; } else if (before.length > 12) before.shift();
          return false;
        }
        quiet = talking ? 0 : quiet + 1;
        said.push(frame);
        return quiet >= 25;
      },
    };
  }

  // ---------- the microphone, only open while it's listening ----------
  const TAP = URL.createObjectURL(new Blob([`registerProcessor("tap", class extends AudioWorkletProcessor {
    constructor() { super(); this.f = new Float32Array(${FRAME}); this.n = 0; }
    process([input]) { for (const s of input[0] || []) { this.f[this.n++] = s; if (this.n === ${FRAME}) { this.port.postMessage(this.f); this.n = 0; } } return true; }
  });`], { type: "text/javascript" }));

  let listening = null, cancels = 0; // counts up to call off everything still being heard
  async function listen(question) {
    if (listening) { listening.finish(); return; } // pressed again: they've finished talking, or want longer to start
    hush();
    const session = listening = { finish() { this.pressed = true; }, pressed: false, mine: cancels, get cancelled() { return this.mine !== cancels; } };
    const event = (type, more) => window.trackerVoiceEvent({ type, ...more });
    let stream = null, context = null;
    const close = () => { if (stream) stream.getTracks().forEach((t) => t.stop()); if (context) context.close(); stream = context = null; if (listening === session) listening = null; };
    try {
      show("Getting ready…", "listening", 12);
      startEngine().catch(() => { /* reported below, once it's needed */ });
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      context = new AudioContext({ sampleRate: RATE });
      await context.resume();
      await context.audioWorklet.addModule(TAP);
      if (settings.sounds) await beep(context);
      if (!settings || session.cancelled) { close(); return; } // turned off, or answered by clicking, meanwhile
      const patience = question ? 12000 : 8000; // to start talking
      show(question ? `${question} Listening: just answer` : "Listening…", "listening", 25);
      const spotter = makeSpotter();
      const said = await new Promise((resolve) => {
        const tap = new AudioWorkletNode(context, "tap", { numberOfOutputs: 0 });
        const end = (sound) => { tap.port.onmessage = null; clearInterval(timer); resolve(sound); };
        let since = Date.now(), quiet = true;
        const timer = setInterval(() => {
          if (quiet && spotter.talking) { quiet = false; since = Date.now(); }
          if (session.cancelled) end(null);
          else if (session.pressed && spotter.talking) end(spotter.all());
          else if (session.pressed) { session.pressed = false; since = Date.now(); } // nothing said yet: start the wait again
          else if (Date.now() - since > (quiet ? patience : 11000)) end(null); // no answer, or too long to be a command
        }, 50);
        tap.port.onmessage = ({ data }) => { if (spotter.hear(data.slice())) end(spotter.all()); };
        context.createMediaStreamSource(stream).connect(tap);
      });
      close();
      if (session.cancelled) return;
      if (!said || said.length > 9.5 * RATE) { event("unclear"); return; }
      show("Working it out…", "listening", 20);
      await startEngine();
      const words = await ask({ sound: said }, [said.buffer]);
      restEngine();
      if (!settings || session.cancelled) return;
      if (words) event("heard", { words, handsFree: false }); else event("unclear");
    } catch (e) {
      close();
      const blocked = /^Not(Allowed|Found|Readable)Error$/.test(e.name);
      if (!blocked) stopEngine(); // so the next try starts afresh
      event("trouble", { message: e.name === "NotAllowedError" ? "The browser isn't allowed to use the microphone. Click the icon beside the web address and allow it."
        : e.name === "NotFoundError" ? "The browser couldn't find a microphone. Check one is plugged in."
        : e.name === "NotReadableError" ? "The microphone isn't available. Another program may be using it."
        : /abort|memory|unreachable/i.test(e.message) ? "Voice ran out of memory. Close some tabs or programs, then try again." : e.message });
    }
  }
  function beep(context) {
    return new Promise((resolve) => {
      const tone = context.createOscillator(), volume = context.createGain();
      tone.frequency.value = 880;
      volume.gain.value = 0.15;
      tone.connect(volume).connect(context.destination);
      tone.onended = () => setTimeout(resolve, 60); // so it isn't heard as speech
      tone.start();
      tone.stop(context.currentTime + 0.09);
    });
  }

  // ---------- reading replies out ----------
  // the same recordings as the app, laid out as in replies.rs: a list of what's in the file, then the sounds
  async function loadRecordings() {
    let bytes = await kept(FILES.replies);
    if (!bytes) {
      const res = await fetch(`download/${FILES.replies}`, { cache: "no-store" });
      if (!res.ok) return;
      bytes = new Uint8Array(await res.arrayBuffer());
      await keep(FILES.replies, bytes, /voice-replies/).catch(() => { /* no room: fetched again next time */ });
    }
    const size = new DataView(bytes.buffer).getUint32(0, true);
    recordings = new Map(new TextDecoder().decode(bytes.subarray(4, 4 + size)).trim().split("\n").map((line) => {
      const [words, start, length] = line.split("\t");
      return [words, bytes.subarray(4 + size + +start, 4 + size + +start + +length)];
    }));
  }
  // the longest recordings that match the words, or null if any part wasn't recorded
  function findClips(text) {
    const words = text.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(" ");
    const found = [];
    for (let at = 0; at < words.length;) {
      let end = words.length;
      while (end > at && !recordings.has(words.slice(at, end).join(" "))) end--;
      if (end === at) return null;
      found.push(recordings.get(words.slice(at, end).join(" ")));
      at = end;
    }
    return found;
  }
  function wav(parts, rate) {
    const gap = Math.floor(rate * 0.13), count = parts.reduce((n, p) => n + p.length + gap, -gap);
    const out = new DataView(new ArrayBuffer(44 + count * 2));
    const text = (at, s) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
    text(0, "RIFF"); out.setUint32(4, 36 + count * 2, true); text(8, "WAVEfmt "); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
    out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); text(36, "data"); out.setUint32(40, count * 2, true);
    let at = 44;
    parts.forEach((p) => { for (const s of p) { out.setInt16(at, Math.max(-1, Math.min(1, s)) * 32767, true); at += 2; } at += gap * 2; });
    return new Blob([out], { type: "audio/wav" });
  }
  function hush() {
    if (playing) { playing.pause(); playing = null; }
    if (window.speechSynthesis) speechSynthesis.cancel();
  }
  // only voices that work on this computer: the browser's online ones send the words away to be read
  const localVoices = () => (window.speechSynthesis ? speechSynthesis.getVoices() : []).filter((v) => v.localService && /^en[-_](GB|US)/i.test(v.lang))
    .sort((a, b) => /GB/i.test(b.lang) - /GB/i.test(a.lang));
  // gives true once it's all been said, or false if something cut it off
  async function say(text) {
    hush();
    const clips = settings.speaker === "recorded" && recordings && findClips(text);
    if (clips) {
      const decoder = new OfflineAudioContext(1, 1, 24000);
      const parts = await Promise.all(clips.map((c) => decoder.decodeAudioData(c.slice().buffer).then((b) => b.getChannelData(0))));
      const audio = playing = new Audio(URL.createObjectURL(wav(parts, 24000)));
      audio.preservesPitch = true;
      audio.playbackRate = 1 + settings.rate * 0.06;
      const over = new Promise((resolve) => { audio.onended = audio.onpause = () => { URL.revokeObjectURL(audio.src); resolve(playing === audio); }; });
      await audio.play();
      return over;
    }
    const voices = localVoices();
    if (!voices.length) return true; // it's still on the screen
    const speech = new SpeechSynthesisUtterance(text);
    speech.voice = voices.find((v) => v.voiceURI === settings.speaker) || voices[0];
    speech.rate = 1 + settings.rate * 0.1;
    return new Promise((resolve) => {
      speech.onend = () => resolve(true);
      speech.onerror = () => resolve(false); // cut off by something else
      speechSynthesis.speak(speech);
    });
  }

  // ---------- showing replies ----------
  let hideAt = null;
  function show(text, tone, seconds) {
    clearTimeout(hideAt);
    window.trackerVoiceShow(text, tone);
    hideAt = setTimeout(() => window.trackerVoiceShow("", ""), seconds * 1000);
  }

  // ---------- what app.js asks for, by the same names as the app's commands in main.rs ----------
  const commands = {
    async voice_model_ready({ model: name, size }) {
      const hit = await (await caches.open(STORE)).match(`/voice/${name}`);
      return !!hit && (await hit.blob()).size === size;
    },
    async voice_model_save(bytes, { headers }) {
      model = bytes; // kept for this visit even if the browser has no room to store it
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      await keep(headers.model, bytes, /\/voice\/whisper-/).then(() => { model = null; }, () => {});
    },
    async voice_start(next) {
      if (settings && settings.model !== next.model) stopEngine();
      settings = next;
      if (!recordings) loadRecordings().catch(() => { /* a Windows voice reads replies until it works */ });
      if (window.speechSynthesis) speechSynthesis.getVoices(); // the list arrives a little later
    },
    async voice_stop() { hush(); cancels++; settings = null; stopEngine(); },
    async voice_speakers() { return [["recorded", "Natural voice"], ...localVoices().map((v) => [v.voiceURI, v.name])]; },
    async voice_listen() { if (!settings) throw new Error("Voice is off."); listen(); },
    async voice_cancel() { hush(); cancels++; }, // answered by clicking instead
    async voice_reply({ show: text, say: words, tone, ask: question }) {
      show(text, tone, 7);
      const said = words && settings ? await say(words).catch(() => true /* shown, if not heard */) : true;
      if (question && said && settings && !listening) listen(text);
    },
  };

  window.TrackerWebVoice = { supported, invoke: (name, args, options) => commands[name](args || {}, options || {}) };
})();
