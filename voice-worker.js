/* Runs the speech engine off to one side, so the page never freezes while it works out what was
   said. voice-web.js sends it the model, then each thing said, and gets the words back. */
"use strict";
let engine = null;
const threads = Math.max(2, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 2)));

async function load({ script, wasm, model }) {
  importScripts(script);
  engine = await self.makeWhisper({ locateFile: (name) => (name.endsWith(".wasm") ? wasm : name), mainScriptUrlOrBlob: script, print() {}, printErr() {} });
  const at = engine._malloc(model.length);
  engine.HEAPU8.set(model, at);
  const ok = engine._load_model(at, model.length);
  if (!ok) throw new Error("The voice files are damaged. Turn Voice off and on again to fetch them.");
}

function hear(sound) {
  const count = sound.length + 12800; // it needs a little silence to know where the end is
  const at = engine._malloc(count * 4);
  engine.HEAPF32.fill(0, at >> 2, (at >> 2) + count);
  engine.HEAPF32.set(sound, at >> 2);
  const words = engine.UTF8ToString(engine._hear(at, count, threads)).trim();
  engine._free(at);
  return words;
}

self.onmessage = async ({ data }) => {
  try {
    if (data.model) await load(data);
    self.postMessage({ id: data.id, words: data.sound ? hear(data.sound) : "" });
  } catch (e) { self.postMessage({ id: data.id, error: String((e && e.message) || e) }); }
};
