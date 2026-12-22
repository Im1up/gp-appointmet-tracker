// Copies only the site's own files into dist/ for Cloudflare Pages, so project notes,
// tooling and the graph/critique folders are never uploaded. `--app` makes app-dist/ instead:
// the same files, for building into the Windows app. The built app is published with the
// site when the installer sits in the folder above this one, so it can be downloaded
// from the Data page.
// The version in src-tauri/tauri.conf.json is stamped into both, so copies can tell if they're behind.
// Each script and stylesheet link in index.html gets ?v=<a hash of the file>, so browsers can keep
// them (see functions/_middleware.js) and still fetch a new copy the moment a file changes.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const forApp = process.argv.includes("--app");
const dist = join(root, forApp ? "app-dist" : "dist");
const files = ["index.html", "styles.css", "app.js", "voice.js", "voice-web.js", "xls.js", "data/sites.js"];
if (!existsSync(join(root, "data", "sites.js"))) throw new Error("Copy data/sites.example.js to data/sites.js and put your practices in it first");
const { version } = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));

// the server and the app need parts of data/sites.js too
globalThis.window = {};
(0, eval)(readFileSync(join(root, "data", "sites.js"), "utf8"));
const { sites, apiBase } = globalThis.window.TRACKER_CONFIG;
const original = sites.find((s) => s.original);
writeFileSync(join(root, "data", "site-ids.mjs"), `// made by tools/build.mjs from sites.js\nexport const SITE_IDS = ${JSON.stringify(sites.map((s) => s.id))};\nexport const ORIGINAL = ${JSON.stringify(original ? original.id : null)};\n`);
if (forApp) { // the app may only talk to its own site
  const { app } = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
  const csp = app.security.csp.replace("http://ipc.localhost;", `http://ipc.localhost ${new URL(apiBase).origin};`);
  writeFileSync(join(root, "src-tauri", "tauri.site.conf.json"), JSON.stringify({ app: { security: { csp } } }));
}

rmSync(dist, { recursive: true, force: true });
for (const f of files) {
  mkdirSync(dirname(join(dist, f)), { recursive: true });
  cpSync(join(root, f), join(dist, f));
}
// The website's own copy of voice: the engine, and the recorded replies in a smaller form.
function webVoice() {
  const hash = (...parts) => parts.reduce((h, p) => h.update(p), createHash("sha256")).digest("hex").slice(0, 10);
  const parts = [["voice-worker.js", join(root, "voice-worker.js")], ["whisper.js", join(root, "voice-engine", "whisper.js")], ["whisper.wasm", join(root, "voice-engine", "whisper.wasm")]];
  mkdirSync(join(dist, "voice-engine"), { recursive: true });
  parts.forEach(([name, from]) => cpSync(from, join(dist, "voice-engine", name)));
  const recordings = readFileSync(join(root, "voice-engine", "replies.bin"));
  const replies = `voice-replies-${hash(recordings)}.bin`;
  mkdirSync(join(dist, "download"), { recursive: true });
  writeFileSync(join(dist, "download", replies), recordings);
  return `window.TRACKER_VOICE_WEB = ${JSON.stringify({ v: hash(...parts.map(([, from]) => readFileSync(from))), replies })};\n`;
}

// the speech model the app fetches when voice is first turned on: too big for one file on Cloudflare, so it's split
const PART = 24 * 1024 * 1024;
const modelFile = existsSync(join(root, "voice-model")) && readdirSync(join(root, "voice-model")).find((f) => f.endsWith(".bin"));
if (!modelFile) throw new Error("voice-model/ needs the Whisper model in it (see Voice in the README)");
const model = readFileSync(join(root, "voice-model", modelFile));
const modelSha = createHash("sha256").update(model).digest("hex");
const voiceModel = { name: `whisper-${modelSha.slice(0, 10)}`, size: model.length, sha256: modelSha, parts: Math.ceil(model.length / PART) };
writeFileSync(join(dist, "data", "version.js"), `window.TRACKER_VERSION = ${JSON.stringify(version)};\nwindow.TRACKER_VOICE_MODEL = ${JSON.stringify(voiceModel)};\n${forApp ? "" : webVoice()}`);
const page = join(dist, "index.html");
let linked = 0;
writeFileSync(page, readFileSync(page, "utf8").replace(/(href|src)="([\w/.-]+\.(?:js|css))(?:\?v=[^"]*)?"/g, (m, attr, path) => {
  linked++;
  const hash = createHash("sha256").update(readFileSync(join(dist, path))).digest("hex").slice(0, 10);
  return `${attr}="${path}?v=${hash}"`;
}));
if (linked !== files.length) throw new Error(`index.html links ${linked} files, expected ${files.length}`);
if (forApp) {
  console.log(`Built app-dist/ with ${files.length + 1} files, version ${version}`);
} else {
  writeFileSync(join(dist, "robots.txt"), "User-agent: *\nDisallow: /\n");
  mkdirSync(join(dist, "download"), { recursive: true });
  for (let i = 0; i < voiceModel.parts; i++) writeFileSync(join(dist, "download", `voice-${voiceModel.name}-${i + 1}.bin`), model.subarray(i * PART, (i + 1) * PART));
  let installer = {}; // its size and fingerprint, which the app checks before it updates itself
  const app = join(root, "..", "AppointmentsTrackerSetup.exe");
  if (existsSync(app)) {
    if (statSync(app).size > 25 * 1024 * 1024) throw new Error("The app is over Cloudflare's 25 MB limit for one file");
    mkdirSync(join(dist, "download"), { recursive: true });
    cpSync(app, join(dist, "download", "AppointmentsTrackerSetup.exe"));
    installer = { size: statSync(app).size, sha256: createHash("sha256").update(readFileSync(app)).digest("hex") };
  }
  writeFileSync(join(dist, "version.json"), JSON.stringify({ version, ...installer }));
  console.log(`Built dist/, version ${version}${existsSync(app) ? ", with the Windows app" : ""}`);
}
