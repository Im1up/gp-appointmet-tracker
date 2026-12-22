// Cloudflare Pages: every request needs a signed session cookie, which the site's own
// login page issues in exchange for the shared password. This replaces the browser's
// built-in login box, which some work networks block.
// The password lives in the SITE_PASSWORD secret (never in this file). If the secret
// isn't set the site refuses everyone rather than opening up. Changing the password
// signs everyone out, because it also signs the cookies.

const COOKIE = "__Host-tracker_session";
const SESSION_DAYS = 7;
const LOGIN_PATH = "/__login";
const LOGOUT_PATH = "/__logout";
// The Windows app runs from its own address, so it can't use the cookie. It swaps the password
// for the same signed session as a bearer token, and only it may read these replies across sites.
const TOKEN_PATH = "/__token";
const APP_PATHS = new Set([TOKEN_PATH, "/api/sync", "/version.json", "/download/AppointmentsTrackerSetup.exe"]);
const APP_ORIGIN = "https://tauri.localhost";

const encoder = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (s) => Uint8Array.from(s.match(/../g) || [], (h) => parseInt(h, 16));

// compare via SHA-256 digests so the check takes the same time whatever was typed
async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", encoder.encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

const signingKey = (secret) =>
  crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

async function makeSession(secret) {
  const expires = Date.now() + SESSION_DAYS * 864e5;
  const sig = await crypto.subtle.sign("HMAC", await signingKey(secret), encoder.encode(`session:${expires}`));
  return `${expires}.${hex(sig)}`;
}

async function validSession(request, secret) {
  const match = (request.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d+)\\.([0-9a-f]{64})`))
    || (request.headers.get("Authorization") || "").match(/^Bearer (\d+)\.([0-9a-f]{64})$/);
  if (!match || Number(match[1]) < Date.now()) return false;
  return crypto.subtle.verify("HMAC", await signingKey(secret), fromHex(match[2]), encoder.encode(`session:${match[1]}`));
}

// only ever send people back to a path on this site
const safeNext = (value) => (typeof value === "string" && /^\/(?!\/|\\)/.test(value) && !value.startsWith("/__") ? value : "/");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function loginPage(next, failed) {
  const html = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Sign in – Appointments Tracker</title>
<style>
  :root { color-scheme: light dark; --bg: #f3f5f8; --surface: #fff; --border: #b9c3d1; --text: #15202e; --text-2: #435064; --accent: #1d5fb4; --accent-ink: #fff; --error: #a32626; --error-soft: #fae1e1; }
  @media (prefers-color-scheme: dark) { :root { --bg: #111315; --surface: #191b1e; --border: #454b55; --text: #eef0f3; --text-2: #bfc5ce; --accent: #6aa5f2; --accent-ink: #0c1420; --error: #f29191; --error-soft: #3c1c1c; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--bg); color: var(--text); font: 15px/1.45 "Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif; caret-color: var(--accent); }
  main { width: min(380px, 100%); background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 28px; }
  .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 22px; }
  .mark { width: 34px; height: 34px; border-radius: 8px; background: var(--accent); color: var(--accent-ink); display: grid; place-items: center; font-weight: 750; font-size: 13px; }
  .brand b { display: block; font-weight: 650; line-height: 1.2; }
  .brand span span { font-size: 12px; color: var(--text-2); }
  h1 { font-size: 22px; font-weight: 650; margin: 0 0 16px; }
  label { display: block; font-weight: 600; font-size: 14px; margin-bottom: 6px; }
  input { width: 100%; padding: 10px 12px; font: inherit; color: inherit; background: var(--surface); border: 1px solid var(--border); border-radius: 8px; }
  button { width: 100%; margin-top: 14px; padding: 10px 14px; font: inherit; font-weight: 600; cursor: pointer; color: var(--accent-ink); background: var(--accent); border: 1px solid var(--accent); border-radius: 8px; }
  button:hover { filter: brightness(1.08); }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .error { background: var(--error-soft); color: var(--error); font-weight: 550; font-size: 14px; padding: 9px 12px; border-radius: 8px; margin: 0 0 14px; }
</style>
</head>
<body>
<main>
  <div class="brand"><span class="mark" aria-hidden="true">AT</span><span><b>Appointments Tracker</b><span>All practices</span></span></div>
  <h1>Sign in</h1>
  ${failed ? '<p class="error" role="alert">That password isn\'t right. Check it and try again.</p>' : ""}
  <form method="post" action="${LOGIN_PATH}">
    <input type="hidden" name="next" value="${esc(next)}">
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
    <button type="submit">Sign in</button>
  </form>
</main>
</body>
</html>`;
  return new Response(html, {
    status: failed ? 403 : 401,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

const redirect = (to, cookie) =>
  new Response(null, { status: 303, headers: { Location: to, "Set-Cookie": cookie, "Cache-Control": "no-store" } });

export async function onRequest({ request, env, next }) {
  const secret = env.SITE_PASSWORD;
  if (!secret) return new Response("This site's password hasn't been set up yet.", { status: 503, headers: { "Cache-Control": "no-store" } });

  const url = new URL(request.url);
  const appPath = APP_PATHS.has(url.pathname) || /^\/download\/voice-[\w-]+\.bin$/.test(url.pathname);
  const forApp = (res) => {
    if (request.headers.get("Origin") !== APP_ORIGIN || !appPath) return res;
    const out = new Response(res.body, res);
    out.headers.set("Access-Control-Allow-Origin", APP_ORIGIN);
    out.headers.set("Vary", "Origin");
    return out;
  };

  if (appPath && request.method === "OPTIONS" && request.headers.get("Origin") === APP_ORIGIN) {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": APP_ORIGIN,
        "Access-Control-Allow-Methods": "GET, POST",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        "Access-Control-Max-Age": "86400",
        Vary: "Origin",
      },
    });
  }

  if (url.pathname === TOKEN_PATH && request.method === "POST") {
    const reply = (data, status) => forApp(new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }));
    let body;
    try { body = await request.json(); } catch (e) { return reply({ error: "Send JSON" }, 400); }
    if (!(await same(String((body && body.password) || ""), secret))) return reply({ error: "Wrong password" }, 403);
    return reply({ token: await makeSession(secret) }, 200);
  }

  if (url.pathname === LOGIN_PATH && request.method === "POST") {
    let form;
    try { form = await request.formData(); } catch (e) { return loginPage("/", true); }
    const target = safeNext(form.get("next"));
    if (!(await same(String(form.get("password") || ""), secret))) return loginPage(target, true);
    const cookie = `${COOKIE}=${await makeSession(secret)}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`;
    return redirect(target, cookie);
  }

  if (url.pathname === LOGOUT_PATH && request.method === "POST") {
    return redirect("/", `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`);
  }

  if (!(await validSession(request, secret))) return forApp(loginPage(safeNext(url.pathname + url.search), false));

  const res = await next();
  const out = new Response(res.body, res);
  // scripts and styles linked with ?v=<hash> never change at that address (tools/build.mjs), so the
  // browser keeps them for a year and only the page itself is fetched each visit
  const fixed = res.ok && request.method === "GET" && /\.(js|css|wasm)$/.test(url.pathname) && /^[0-9a-f]{10}$/.test(url.searchParams.get("v") || "");
  out.headers.set("Cache-Control", fixed ? "private, max-age=31536000, immutable" : "private, no-store");
  out.headers.set("X-Robots-Tag", "noindex, nofollow");
  // browsers only let the speech engine use more than one processor core on pages closed off like this
  out.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  out.headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  return forApp(out);
}
