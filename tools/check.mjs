// Quick health check, changing nothing: node tools/check.mjs
//   - voice still understands every phrase in tools/voice/phrases.json
//   - the live site answers, and shows nothing but the sign-in page to someone who isn't signed in
// Ends with "ALL OK", or a list of what's wrong.
import { readFileSync } from "node:fs";
import { connect } from "node:tls";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const wrong = [];

globalThis.window = {};
(0, eval)(readFileSync(join(root, "data", "sites.js"), "utf8"));
const SITE = new URL(globalThis.window.TRACKER_CONFIG.apiBase).host;
(0, eval)(readFileSync(join(root, "voice.js"), "utf8"));
const { parse, answer } = globalThis.window.TrackerVoice;
const { commands, answers } = JSON.parse(readFileSync(join(root, "tools", "voice", "phrases.json"), "utf8"));
const short = (c) => [c.kind, c.what, c.step ?? c.left].filter((x) => x !== undefined).join(" ");
for (const [said, want] of Object.entries(commands)) {
  const got = parse(said).map(short).join(" + ") || "null";
  if (got !== want) wrong.push(`voice: "${said}" gave ${got}, should be ${want}`);
}
for (const [said, want] of Object.entries(answers)) if (String(answer(said)) !== want) wrong.push(`voice answer: "${said}" gave ${answer(said)}, should be ${want}`);
console.log(`voice: ${Object.keys(commands).length + Object.keys(answers).length} phrases checked`);

const get = async (path) => {
  const started = Date.now();
  const res = await fetch(`https://${SITE}${path}`, { signal: AbortSignal.timeout(20000), redirect: "manual" });
  return { status: res.status, text: await res.text(), ms: Date.now() - started };
};
try {
  const page = await get("/");
  if (page.status !== 401 || !/type="password"/.test(page.text)) wrong.push(`site: the sign-in page didn't come up (status ${page.status})`);
  if (page.ms > 5000) wrong.push(`site: slow, ${page.ms} ms`);
  console.log(`site: sign-in page in ${page.ms} ms`);
  for (const path of ["/app.js", "/version.json", "/api/sync", "/voice-engine/whisper.wasm", "/download/AppointmentsTrackerSetup.exe"]) {
    const { status } = await get(path);
    if (status !== 401) wrong.push(`PRIVACY: ${path} can be reached without signing in (status ${status})`);
  }
  const days = await new Promise((resolve, reject) => {
    const socket = connect({ host: SITE, port: 443, servername: SITE }, () => { resolve((new Date(socket.getPeerCertificate().valid_to) - Date.now()) / 86400000); socket.end(); });
    socket.on("error", reject);
  });
  if (days < 7) wrong.push(`site: its security certificate runs out in ${Math.floor(days)} days`);
} catch (e) { wrong.push(`site: couldn't be reached (${e.message})`); }

console.log(wrong.length ? `\nPROBLEMS\n${wrong.join("\n")}` : "\nALL OK");
process.exitCode = wrong.length ? 1 : 0;
