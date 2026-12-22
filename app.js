/* Appointments Tracker - works out everything the workbook's formulas did:
   EA total, total on the day, target colours, month summaries, weekday
   averages and the Daily Summary, plus an end-of-day snapshot for Teams.
   Each site has its own figures. They live in this browser (localStorage) and,
   on the hosted site, are shared through /api/sync. Months come from the
   calendar, and data/sites.js lists the sites. */
(function () {
  "use strict";

  const SITES = window.TRACKER_CONFIG.sites;
  const DEFAULT_TARGETS = window.TRACKER_CONFIG.defaultTargets;
  const CHOSEN_SITE_KEY = "appts-tracker-site";
  // each tab keeps its own site, so reloading one tab can't quietly move it to another site
  const SITE = (function () {
    let id = null;
    try { id = sessionStorage.getItem(CHOSEN_SITE_KEY) || localStorage.getItem(CHOSEN_SITE_KEY); } catch (e) { /* storage blocked */ }
    return SITES.find((s) => s.id === id) || SITES[0];
  })();
  // a site marked `original` keeps the names it had before there were several sites, so nothing saved is lost
  const siteKey = (name) => (SITE.original ? name : `${name}:${SITE.id}`);

  // the Windows app runs its own copy of these files, so it reaches the shared figures across
  // sites and signs in with a token rather than a cookie
  const IN_APP = location.hostname === "tauri.localhost";
  const API = IN_APP ? window.TRACKER_CONFIG.apiBase : "";
  const TOKEN_KEY = "appts-tracker-token";
  // the app's pop-out runs these same files in a second window
  const HAS_VOICE = IN_APP || !!(window.TrackerWebVoice && window.TrackerWebVoice.supported);
  const WINDOW_LABEL = IN_APP ? (() => { try { return window.__TAURI_INTERNALS__.metadata.currentWindow.label; } catch (e) { return "main"; } })() : "main";
  const IS_POPOUT = WINDOW_LABEL === "popout" || WINDOW_LABEL === "popout-admin";
  const POPOUT_ADMIN = WINDOW_LABEL === "popout-admin";
  const IS_VOICE_BAR = WINDOW_LABEL === "voice"; // the bar in the corner showing what voice heard
  const POPOUT_CMD_KEY = "appts-tracker-popout-cmd";
  const apiAuth = () => {
    if (!IN_APP) return {};
    try { const t = localStorage.getItem(TOKEN_KEY); return t ? { Authorization: `Bearer ${t}` } : {}; } catch (e) { return {}; }
  };

  const STORE_KEY = siteKey("appts-tracker-v1");
  const DAY =["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const DAY_PLURAL = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
  const WEEKDAYS = [1, 2, 3, 4, 5];
  const INT_FIELDS = ["appts", "sda", "ea", "resp", "gp", "locum", "anp", "klinik", "routineF2f", "klinikLast"];
  const FONT = '"Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif';
  const LIVE_FIELDS = [["appts", "GP appts on the day"], ["sda", "SDA"], ["ea", "EA"], ["resp", "Resp hub"]];

  const TARGET_FIELDS = [
    ["sdaF2F", "SDA – F2F on the day"],
    ["sda48", "SDA – within 48 hrs (to be contacted)"],
    ["eaPerDay", "EA – per day"],
    ["eaTue", "EA – Tuesdays"],
    ["respHub", "Resp hub – per day", "Winter pressure"],
    ["apptsMon", "Appts on the day – Monday target"],
    ["apptsOther", "Appts on the day – other days target"],
    ["amberBand", "Amber band", "Up to this many below the appts target shows amber, not red"],
    ["totalMon", "Total on the day – Monday target"],
    ["totalOther", "Total on the day – other days target"],
    ["routineDays", "Next routine date – days ahead", "14 = two weeks to the day"],
  ];

  // ---------- icons (one stroke family, 16px grid) ----------
  const svg = (body, cls) => `<svg class="icon${cls ? " " + cls : ""}" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  const ICON = {
    good: svg('<circle cx="8" cy="8" r="6.4"/><path d="M5.2 8.3l1.9 1.9 3.8-4"/>'),
    warning: svg('<path d="M8 2.3l6.1 10.8H1.9z"/><path d="M8 6.6v3M8 11.4v.1"/>'),
    critical: svg('<circle cx="8" cy="8" r="6.4"/><path d="M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2"/>'),
    info: svg('<circle cx="8" cy="8" r="6.4"/><path d="M8 7.3v3.9M8 4.9v.1"/>'),
    pending: svg('<circle cx="8" cy="8" r="6.4" stroke-dasharray="2.2 2.2"/>'),
    mic: svg('<rect x="6" y="1.8" width="4" height="7.6" rx="2"/><path d="M3.4 7.6a4.6 4.6 0 009.2 0M8 12.2v2"/>'),
    camera: svg('<path d="M2 5.5h2.6l1.2-1.8h4.4l1.2 1.8H14v7.2H2z"/><circle cx="8" cy="9" r="2.3"/>'),
    left: svg('<path d="M10 3.5L5.5 8l4.5 4.5"/>'),
    right: svg('<path d="M6 3.5L10.5 8 6 12.5"/>'),
  };
  const statusIcon = (st) => ICON[st] || "";

  // ---------- state ----------
  const SYNC_KEY = siteKey("appts-tracker-sync-v1");
  const SYNC_MODE_KEY = "appts-tracker-sync-mode"; // tells the app's pop-outs whether the main window is connected
  const OLD_COPY_KEY = siteKey("appts-tracker-before-shared");
  const sync = { mode: "off", base: null, rev: 0, pending: null, busy: false, dirty: false, timer: null };
  let state = load();
  let saveTimer = null;
  let undo = null;
  let currentMonth = null;
  let liveFollowing = null; // the day Daily summary is showing, when it should follow the calendar
  let liveShowing = null; // the day whose live count is on screen

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function storedHere() { try { return !!localStorage.getItem(STORE_KEY); } catch (e) { return false; } }
  function hasStored() { return !!sync.base || storedHere(); }

  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        if (s && s.days && s.targets) return withDefaults(s);
      }
    } catch (e) { /* storage blocked or corrupt - start empty; shared figures arrive when connected */ }
    return withDefaults({});
  }

  function withDefaults(s) {
    // only numbers and real dates get through, whatever a backup file contains
    s.targets = Object.assign({}, DEFAULT_TARGETS, s.targets);
    Object.keys(s.targets).forEach((k) => {
      if (typeof s.targets[k] !== "number" || !isFinite(s.targets[k])) {
        if (k in DEFAULT_TARGETS) s.targets[k] = DEFAULT_TARGETS[k]; else delete s.targets[k];
      }
    });
    s.days = s.days && typeof s.days === "object" ? s.days : {};
    Object.keys(s.days).forEach((k) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !s.days[k] || typeof s.days[k] !== "object") delete s.days[k];
    });
    s.notes = s.notes || {};
    s.live = s.live && typeof s.live === "object" ? s.live : {};
    s.meta = s.meta || {};
    s.practice = SITE.name;
    return s;
  }

  // Every month up to the current one has its weekdays, so a new month just appears. Waits until
  // the shared figures have arrived, so nothing here is mistaken for this browser's own changes.
  function ensureCalendar() {
    if (IS_POPOUT || IS_VOICE_BAR) return; // the pop-out only shows what the main window keeps
    if (sync.mode !== "off" && !sync.base) return;
    const have = new Set(Object.keys(state.days).map((d) => d.slice(0, 7)));
    const current = todayISO().slice(0, 7);
    const earliest = [...have].sort()[0];
    let added = false;
    for (let ym = earliest && earliest < current ? earliest : current; ym <= current; ym = nextMonth(ym)) {
      if (have.has(ym)) continue;
      weekdaysOfMonth(ym).forEach((iso) => { state.days[iso] = {}; });
      added = true;
    }
    if (!added) return;
    persist();
    if (sync.base) syncSoon();
  }

  // every edit goes through commit(); it stamps the time and saves
  function commit() {
    state.meta.lastChanged = new Date().toISOString();
    persist();
    if (sync.base) syncSoon();
  }

  function saveNow() {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
    if (sync.base) localStorage.setItem(SYNC_KEY, JSON.stringify({ base: sync.base, rev: sync.rev, pending: sync.pending }));
  }

  function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        saveNow();
        renderSaveState();
      } catch (e) {
        renderSaveState("Couldn't save in this browser – use Data → Export backup");
      }
    }, 250);
  }

  function lastChangedText() {
    const t = state.meta.lastChanged;
    if (!t) return null;
    const d = new Date(t);
    const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    if (iso === todayISO()) return `today at ${time}`;
    if (iso === addDays(todayISO(), -1)) return `yesterday at ${time}`;
    return `${fmtShort(iso)} at ${time}`;
  }

  function renderSaveState(error) {
    const el = document.getElementById("save-state");
    if (error) { el.innerHTML = `${ICON.warning}<span>${esc(error)}</span>`; return; }
    const last = lastChangedText();
    if (sync.mode === "offline") { el.innerHTML = `${ICON.warning}<span>Not connected · changes will send when back</span>`; return; }
    if (sync.mode === "signedout") { el.innerHTML = `${ICON.warning}<span>Signed out · changes aren't being shared</span>`; return; }
    if (sync.mode === "shared") { el.textContent = last ? `Shared · last change ${last}` : "Shared"; return; }
    el.textContent = last && hasStored() ? `Saved on this computer · last change ${last}` : "Nothing entered here yet";
  }

  // ---------- undo ----------
  function checkpoint() { undo = JSON.stringify(state); }
  function offerUndo(msg) {
    const snapshot = undo;
    const after = flatten(state);
    toast(msg, {
      duration: 12000,
      action: {
        label: "Undo",
        fn: () => {
          if (!snapshot) return;
          // reverse only what this action changed, so anyone else's edits since then stay
          const reverse = diffOps(after, flatten(JSON.parse(snapshot)));
          state = fromFlat(applyOps(flatten(state), reverse));
          commit();
          route();
          toast("Undone");
        },
      },
    });
  }

  // ---------- shared figures ----------
  // state is flattened to one key per figure ("days/2026-11-04/appts"). sync.base is what the
  // server last told us; whatever differs between it and state is an edit not yet sent. So no
  // page needs to know about syncing: it edits state and calls commit() as it always did.
  const SECTIONS = ["days", "live", "notes", "targets"];
  const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
  const sameValue = (a, b) => a === b || (isPlain(a) && isPlain(b));

  function flatten(s) {
    const out = {};
    SECTIONS.forEach((sec) => {
      if (!isPlain(s[sec])) return;
      Object.keys(s[sec]).forEach((id) => {
        const v = s[sec][id];
        if (isPlain(v)) {
          const fields = Object.keys(v).filter((f) => v[f] !== null && v[f] !== undefined && typeof v[f] !== "object");
          if (!fields.length) out[`${sec}/${id}`] = {};
          fields.forEach((f) => { out[`${sec}/${id}/${f}`] = v[f]; });
        } else if (v !== null && v !== undefined && typeof v !== "object") {
          out[`${sec}/${id}`] = v;
        }
      });
    });
    if (s.meta && s.meta.lastChanged) out["meta/lastChanged"] = s.meta.lastChanged;
    return out;
  }

  function fromFlat(map) {
    const s = { days: {}, live: {}, notes: {}, targets: {}, meta: {} };
    Object.keys(map).forEach((key) => {
      const [sec, id, field] = key.split("/");
      if (sec === "meta") s.meta[id] = map[key];
      else if (!s[sec]) return;
      else if (field === undefined) { if (!isPlain(map[key]) || !isPlain(s[sec][id])) s[sec][id] = map[key]; }
      else { if (!isPlain(s[sec][id])) s[sec][id] = {}; s[sec][id][field] = map[key]; }
    });
    return withDefaults(s);
  }

  // used-counts on Live today travel as +/- amounts, so two people's presses add together
  const isCountKey = (k) => /^live\/\d{4}-\d{2}-\d{2}\/(appts|sda|ea|resp|routineF2f)$/.test(k);

  function diffOps(from, to) {
    const ops = [];
    Object.keys(to).forEach((k) => {
      if (sameValue(from[k], to[k])) return;
      const was = from[k] === undefined ? 0 : from[k];
      if (isCountKey(k) && Number.isInteger(to[k]) && Number.isInteger(was)) ops.push({ k, add: to[k] - was });
      else ops.push({ k, v: to[k] });
    });
    Object.keys(from).forEach((k) => { if (!(k in to)) ops.push({ k, v: null }); });
    return ops;
  }

  function applyOps(map, ops) {
    const out = Object.assign({}, map);
    ops.forEach((op) => {
      if ("add" in op) out[op.k] = (Number.isInteger(out[op.k]) ? out[op.k] : 0) + op.add;
      else if (op.v === null) delete out[op.k];
      else out[op.k] = op.v;
    });
    return out;
  }

  function applyRows(map, rows) {
    const out = Object.assign({}, map);
    rows.forEach(([k, raw]) => {
      let v;
      try { v = JSON.parse(raw); } catch (e) { return; }
      if (v === null) delete out[k]; else out[k] = v;
    });
    return out;
  }

  function setSyncMode(mode) {
    if (sync.mode === mode) return;
    sync.mode = mode;
    noteSyncMode();
    if (mode === "shared") listenIn();
    renderSyncBanner();
    renderSaveState();
    sync.dirty = true;
    flushRedraw();
  }

  function syncSoon() {
    clearTimeout(sync.timer);
    sync.timer = setTimeout(syncTick, 400);
  }

  const dialogOpen = () => document.getElementById("dialog").open;
  // figures hold still while a box is open, as it may be about to change them; the Voice box isn't
  const syncPaused = () => dialogOpen() && !document.getElementById("dialog").dataset.keepSyncing;
  // tells the pop-outs whether their figures are current
  function noteSyncMode() {
    if (IN_APP) try { localStorage.setItem(SYNC_MODE_KEY, syncPaused() ? "paused" : sync.mode); } catch (e) { /* only the pop-outs' warning needs it */ }
    paintPopout();
  }
  const newBatchId = () => (crypto.randomUUID ? crypto.randomUUID() : `b-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);

  // The pop-outs and voice are used while the main window is hidden, so figures must keep arriving then.
  // A browser counts as hidden when it's minimised, on another tab, or completely covered, as by EMIS.
  const inUse = () => IN_APP || !document.hidden || !!(pipWindow && !pipWindow.closed);

  // Hears about other people's changes within a couple of seconds: it asks the server to hold the
  // question open until something changes, then asks again. Replies aren't slowed down in a hidden
  // window the way timers are. syncTick still does the sending, and takes over if this can't get through.
  const HOLD_MS = 45000; // the server answers within half a minute, so longer than this means it's lost
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  let listeningIn = false, holdsLost = 0;
  async function listenIn() {
    if (listeningIn) return;
    listeningIn = true;
    try {
      while (inUse() && sync.mode !== "off" && sync.mode !== "signedout") {
        if (sync.mode !== "shared" || sync.busy || sync.pending || !sync.base || syncPaused()) { await pause(1000); continue; }
        const since = sync.rev, started = Date.now();
        const call = sync.call = new AbortController();
        const lost = setTimeout(() => call.abort(), HOLD_MS);
        let data = null;
        try {
          const res = await fetch(`${API}/api/sync?site=${encodeURIComponent(SITE.id)}&since=${since}&wait=1`, { headers: apiAuth(), signal: call.signal });
          if (res.ok) data = await res.json();
        } catch (e) { /* cut short to send something, or the connection dropped */ }
        clearTimeout(lost);
        if (sync.call === call) sync.call = null;
        if (!data) {
          if (call.signal.aborted && Date.now() - started < HOLD_MS) { await pause(200); continue; }
          sync.heard = 0;
          await syncTick(true); // finds out whether that's offline, signed out or just this one request
          // something in between may not allow long waits: leave it to syncTick, asking every 30 s, and try again later
          await pause(++holdsLost < 3 ? 20000 : 300000);
          continue;
        }
        sync.heard = Date.now();
        holdsLost = 0;
        // something was sent, or a dialog opened, while this was waiting: ask again rather than mix them up
        if (sync.busy || sync.pending || syncPaused() || sync.rev !== since) continue;
        receive(data);
        if (!data.rows.length && Date.now() - started < 5000) await pause(20000); // answered at once with nothing new: don't ask nonstop
      }
    } finally { listeningIn = false; }
  }

  async function syncTick(force) {
    if (sync.mode === "off" || sync.busy || syncPaused()) return;
    flushRedraw();
    if (sync.base && !sync.pending) {
      const ops = diffOps(sync.base, flatten(state));
      if (ops.length) {
        // counted as sent straight away; resent unchanged until the server confirms it
        sync.pending = { id: newBatchId(), ops };
        sync.base = applyOps(sync.base, ops);
        // kept before it's sent: if the page closes before the reply, the same batch goes again and only counts once
        try { saveNow(); } catch (e) { /* storage blocked */ }
      }
    }
    listenIn();
    if (!sync.pending && force !== true && (!inUse() || (sync.mode === "shared" && sync.base && Date.now() - (sync.heard || 0) < HOLD_MS))) return;
    if (sync.call) sync.call.abort(); // this answers the same question sooner
    await syncRequest(sync.pending
      ? { method: "POST", body: { site: SITE.id, id: sync.pending.id, ops: sync.pending.ops, since: sync.rev } }
      : { method: "GET" });
  }

  async function syncRequest(req) {
    sync.busy = true;
    try {
      const res = req.method === "POST"
        ? await fetch(`${API}/api/sync`, { method: "POST", headers: Object.assign({ "Content-Type": "application/json" }, apiAuth()), body: JSON.stringify(req.body), signal: AbortSignal.timeout(20000) })
        : await fetch(`${API}/api/sync?site=${encodeURIComponent(SITE.id)}&since=${sync.rev}`, { headers: apiAuth(), signal: AbortSignal.timeout(20000) });
      if (res.status === 404) { setSyncMode("off"); return; } // a plain local copy with no server behind it
      if (res.status === 401) {
        setSyncMode("signedout");
        if (IN_APP && !sync.askedSignIn) { sync.askedSignIn = true; setTimeout(() => appSignIn(), 0); }
        return;
      }
      if (res.status === 400) {
        // the server refused this: drop it and go back to what everyone else has
        sync.pending = null; sync.base = null; sync.rev = 0;
        toast("That change couldn't be shared, so it was undone");
        state = fromFlat({}); // nothing here to keep as an old copy: this browser was already sharing
        sync.busy = false;
        await syncRequest({ method: "GET" });
        return;
      }
      if (!res.ok) { setSyncMode("offline"); return; }
      const data = await res.json();
      if (req.method === "POST") sync.pending = null;
      receive(data);
    } catch (e) {
      setSyncMode("offline");
    } finally {
      sync.busy = false;
    }
    if (sync.base && !sync.pending && diffOps(sync.base, flatten(state)).length) syncSoon();
  }

  function receive(data) {
    if (data.rev < sync.rev) { sync.base = null; sync.rev = 0; sync.heard = 0; syncSoon(); return; } // the store was rebuilt

    if (!sync.base) {
      // first contact: this browser's own copy gives way to the shared one, and is kept aside
      const shared = applyRows({}, data.rows);
      const ownChanges = storedHere() && Object.keys(state.days).length > 0 && diffOps(flatten(state), shared).some((op) => op.k !== "meta/lastChanged");
      if (ownChanges) {
        try {
          localStorage.setItem(OLD_COPY_KEY, JSON.stringify(state));
          toast("This browser now shows the shared figures. Its own old copy is on the Data page.", { duration: 8000 });
        } catch (e) { /* storage blocked: nothing to keep it in */ }
      }
      sync.base = shared;
      sync.rev = data.rev;
      state = fromFlat(shared);
      afterReceive(null);
      setSyncMode("shared");
      return;
    }

    const before = flatten(state);
    const unsent = diffOps(sync.base, before);
    sync.base = applyRows(sync.base, data.rows);
    if (data.rows.length) sync.rev = data.rev; // it also counts other sites' changes, which don't matter here
    const after = applyOps(sync.base, unsent);
    const changed = diffOps(before, after).map((op) => op.k);
    if (changed.length) state = fromFlat(after);
    setSyncMode("shared");
    afterReceive(changed);
  }

  function afterReceive(changed) {
    try { saveNow(); } catch (e) { /* the page still works; it just can't keep a copy */ }
    if (changed === null) { sync.dirty = true; flushRedraw(); paintPopout(); return; }
    if (changed.length) showRemoteChanges(changed);
    renderSaveState();
  }

  // A box stays "active" when someone goes off to another program, but it's only being typed in then if
  // there's something in it that hasn't been handed over yet.
  let halfTyped = null;
  document.addEventListener("input", (ev) => { halfTyped = ev.target; }, true);
  ["change", "focusout"].forEach((t) => document.addEventListener(t, (ev) => { if (halfTyped === ev.target) halfTyped = null; }, true));
  const editing = (el) => document.activeElement === el && (document.hasFocus() || halfTyped === el);
  const isTyping = () => {
    if (!document.hasFocus() && !(halfTyped && halfTyped === document.activeElement)) return false;
    const a = document.activeElement;
    return !!a && !!a.closest("#view") && a.matches("input, textarea, select");
  };

  // draw the page again, unless someone's in the middle of typing or in a dialog
  function flushRedraw() {
    if (!sync.dirty || isTyping() || dialogOpen()) return;
    sync.dirty = false;
    ensureCalendar();
    const wrap = document.getElementById("table-wrap");
    const top = wrap ? wrap.scrollTop : 0, left = wrap ? wrap.scrollLeft : 0;
    if (currentMonth) renderMonth(currentMonth);
    else route();
    renderSaveState();
    const again = document.getElementById("table-wrap");
    if (again) { again.scrollTop = top; again.scrollLeft = left; }
  }

  // someone else changed something: update in place where a full redraw would disturb the page
  function showRemoteChanges(changed) {
    const figures = changed.filter((k) => k !== "meta/lastChanged");
    if (!figures.length) return;
    paintPopout();
    if (liveShowing && figures.every((k) => k.startsWith("live/"))) {
      // only counts changed: update them without redrawing the charts around them
      paintLive(liveShowing, true);
      return;
    }
    if (currentMonth) {
      const relevant = figures.filter((k) => !k.startsWith("live/"));
      if (!relevant.length) return;
      const reshape = relevant.some((k) => k.startsWith("targets/") || /^days\/[\d-]+(\/(closed|estimated))?$/.test(k));
      if (reshape) { sync.dirty = true; flushRedraw(); return; }
      const rows = new Set();
      relevant.forEach((k) => {
        const [sec, id, field] = k.split("/");
        if (sec === "notes" && id === currentMonth) {
          const note = $("#month-note");
          if (note && !editing(note)) note.value = state.notes[id] || "";
        }
        if (sec === "days" && id.slice(0, 7) === currentMonth) {
          const input = document.querySelector(`#sheet input[data-date="${id}"][data-field="${field}"]`);
          if (input && !editing(input)) {
            const v = (state.days[id] || {})[field];
            input.value = v === undefined || v === null ? "" : v;
            if (input.type !== "text") input.classList.toggle("is-empty", !v);
          }
          rows.add(id);
        }
      });
      if (rows.size) { rows.forEach(refreshRow); refreshMonth(currentMonth); }
      return;
    }
    if (figures.every((k) => k.startsWith("live/"))) return;
    sync.dirty = true;
    flushRedraw();
  }

  function renderSyncBanner() {
    const el = document.getElementById("sync-banner");
    const set = (cls, html) => {
      el.hidden = !html;
      el.classList.toggle("is-warning", cls === "warning");
      el.innerHTML = html;
    };
    if (sync.mode === "offline") {
      set("warning", `<div class="banner">${ICON.warning}<span><b>Can't reach the shared figures.</b> These numbers may be out of date. Changes made here are kept and will send when the connection is back.</span></div>`);
    } else if (sync.mode === "signedout") {
      set("warning", `<div class="banner">${ICON.warning}<span><b>${IN_APP ? "You're not signed in." : "Your sign-in has ended."}</b> Changes made here are kept on this computer but aren't being shared.</span>
        <button class="btn" id="sign-in-again">${IN_APP ? "Sign in" : "Sign in again"}</button></div>`);
      document.getElementById("sign-in-again").onclick = () => (IN_APP ? appSignIn() : location.reload());
    } else {
      set("", "");
    }
  }

  // ---------- new version notice ----------
  const VERSION = window.TRACKER_VERSION || null;
  const SKIPPED_UPDATE_KEY = "appts-tracker-update-later";
  const isNewer = (a, b) => {
    const x = a.split(".").map(Number), y = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return false;
  };

  async function checkForUpdate() {
    if (!VERSION || !location.protocol.startsWith("http")) return;
    try {
      const res = await fetch(`${API}/version.json`, { headers: apiAuth(), cache: "no-store" });
      if (!res.ok) return;
      const { version } = await res.json();
      if (typeof version !== "string" || !isNewer(version, VERSION)) return;
      if (sessionStorage.getItem(SKIPPED_UPDATE_KEY) === version) return;
      showUpdate(version);
    } catch (e) { /* offline or signed out: try again next time */ }
  }

  function showUpdate(version) {
    const el = document.getElementById("update-banner");
    el.hidden = false;
    el.innerHTML = `<div class="banner">${ICON.info}<span id="update-text"><b>A new version is available (${esc(version)}).</b> ${IN_APP ? "The app will close, update and open again. It takes about a minute." : "Refresh this page to get it."}</span>
      <button class="btn btn-primary" id="update-go">${IN_APP ? "Update now" : "Refresh"}</button>
      <button class="btn" id="update-later">Later</button></div>`;
    document.getElementById("update-later").onclick = () => {
      try { sessionStorage.setItem(SKIPPED_UPDATE_KEY, version); } catch (e) { /* it just comes back next check */ }
      el.hidden = true;
    };
    document.getElementById("update-go").onclick = async (ev) => {
      if (!IN_APP) { location.reload(); return; }
      const button = ev.currentTarget, later = document.getElementById("update-later");
      const text = document.getElementById("update-text");
      button.disabled = later.disabled = true;
      let installer = null;
      try {
        installer = await fetchInstaller((done) => { button.textContent = done === null ? "Downloading…" : `Downloading ${done}%`; });
        button.textContent = "Installing…";
        text.innerHTML = "<b>Installing the update.</b> The app will close and open again by itself.";
        await Promise.race([syncTick(true), new Promise((r) => setTimeout(r, 3000))]); // send any last change first
        await window.__TAURI_INTERNALS__.invoke("install_update", installer); // closes the app
      } catch (e) {
        button.disabled = later.disabled = false;
        button.textContent = "Try again";
        text.innerHTML = installer
          ? `<b>The update couldn't install itself.</b> <button class="btn" id="update-save">Save the installer</button> to your Downloads folder, close this app, then run it.`
          : "<b>Couldn't download the update.</b> Check the connection and try again, or get it from the website's Data page.";
        if (installer) document.getElementById("update-save").onclick = () => download("AppointmentsTrackerSetup.exe", new Blob([installer]));
      }
    };
  }

  const sha256 = async (bytes) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

  // the installer's bytes, checked against the fingerprint published with it so a broken download never runs
  async function fetchInstaller(progress) {
    progress(null);
    const [info, res] = await Promise.all([
      fetch(`${API}/version.json`, { headers: apiAuth(), cache: "no-store" }).then((r) => r.json()),
      fetch(`${API}/download/AppointmentsTrackerSetup.exe`, { headers: apiAuth(), cache: "no-store" }),
    ]);
    if (!res.ok) throw new Error(String(res.status));
    const parts = [], reader = res.body.getReader();
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      size += value.length;
      if (info.size) progress(Math.min(100, Math.floor(size / info.size * 100)));
    }
    const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
    if (await sha256(bytes) !== info.sha256) throw new Error("The download was incomplete");
    return bytes;
  }

  // says so once, the first time a new version opens
  function noteUpdated() {
    try {
      const before = localStorage.getItem("appts-tracker-version");
      if (before === VERSION) return;
      localStorage.setItem("appts-tracker-version", VERSION);
      if (before) toast(`Updated to version ${VERSION}`, { duration: 6000 });
    } catch (e) { /* storage blocked: no message */ }
  }

  async function appSignIn(message) {
    if (dialogOpen()) return;
    const choice = await openDialog({
      title: "Sign in",
      blur: true,
      html: `${message ? `<div class="callout">${ICON.warning}<span>${esc(message)}</span></div>` : "<p>Sign in to see and share the figures.</p>"}
        <label class="field-label" for="app-password">Password</label>
        <input class="field" id="app-password" type="password" autocomplete="current-password" style="width:100%">`,
      actions: [{ label: "Sign in", value: "ok", kind: "btn-primary" }], // Esc still closes it, to see this computer's copy offline
      onOpen: (dlg) => $("#app-password", dlg).focus(),
    });
    const input = document.getElementById("app-password");
    const password = input.value;
    input.value = "";
    if (choice !== "ok") return;
    let res;
    try {
      res = await fetch(`${API}/__token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
    } catch (e) {
      appSignIn("Can't reach the shared figures. Check the connection and try again.");
      return;
    }
    if (!res.ok) { appSignIn(res.status === 403 ? "That password isn't right. Check it and try again." : "Couldn't sign in just now. Try again in a moment."); return; }
    const { token } = await res.json();
    try { localStorage.setItem(TOKEN_KEY, token); } catch (e) { appSignIn("This computer is blocking saved settings, so sign-in can't be kept."); return; }
    sync.askedSignIn = false;
    syncTick();
    checkForUpdate();
  }

  // send this site's changes before leaving it; false means some are still only on this computer
  async function sendChangesNow() {
    clearTimeout(saveTimer);
    clearTimeout(sync.timer);
    try { saveNow(); } catch (e) { /* carry on: the send below is what matters */ }
    if (!sync.base) return true;
    for (let i = 0; i < 20; i++) {
      if (sync.busy) { await new Promise((r) => setTimeout(r, 150)); continue; }
      if (!sync.pending && !diffOps(sync.base, flatten(state)).length) return true;
      await syncTick();
      if (sync.mode === "offline" || sync.mode === "signedout") return false;
    }
    return false;
  }

  async function switchSite(id) {
    const select = document.getElementById("site-select");
    const site = SITES.find((s) => s.id === id);
    if (!site || site === SITE) return;
    select.disabled = true;
    if (!(await sendChangesNow())) {
      const ok = await confirmDialog("Your latest changes haven't been sent",
        `<p>They're saved on this computer and will send the next time ${esc(SITE.name)} is opened here. Until then, nobody else can see them.</p>`,
        `Switch to ${site.name}`);
      if (!ok) { select.value = SITE.id; select.disabled = false; return; }
    }
    try {
      saveNow();
      sessionStorage.setItem(CHOSEN_SITE_KEY, id);
      localStorage.setItem(CHOSEN_SITE_KEY, id);
    } catch (e) {
      toast("This browser is blocking saved settings, so the site can't be changed");
      select.value = SITE.id; select.disabled = false;
      return;
    }
    location.reload(); // starts clean, so nothing from this site can carry over to the next
  }

  function startSync() {
    if (!location.protocol.startsWith("http")) return;
    try {
      const saved = JSON.parse(localStorage.getItem(SYNC_KEY) || "null");
      if (saved && isPlain(saved.base) && Number.isSafeInteger(saved.rev)) {
        sync.base = saved.base;
        sync.rev = saved.rev;
        sync.pending = saved.pending && Array.isArray(saved.pending.ops) ? saved.pending : null;
      }
    } catch (e) { /* no usable copy: first contact will fetch everything */ }
    sync.mode = "connecting";
    syncTick();
    setInterval(syncTick, 30000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) syncTick(); });
    window.addEventListener("focus", syncTick);
    document.addEventListener("focusout", () => setTimeout(flushRedraw, 0));
  }

  // ---------- dates (all ISO yyyy-mm-dd, handled in UTC so time zones never shift a day) ----------
  const pad = (n) => String(n).padStart(2, "0");
  const parse = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
  const toISO = (dt) => dt.toISOString().slice(0, 10);
  const addDays = (iso, n) => toISO(new Date(parse(iso).getTime() + n * 864e5));
  const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 864e5);
  const dow = (iso) => parse(iso).getUTCDay();
  const todayISO = () => { const n = new Date(); return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`; };
  const { dayStart: DAY_START, dayEnd: DAY_END } = window.TRACKER_CONFIG;
  const toMinutes = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
  const nowMinutes = () => { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); };
  // has this day finished? Earlier days have; today has once the working day ends
  const dayOver = (iso) => iso < todayISO() || (iso === todayISO() && nowMinutes() >= toMinutes(DAY_END));
  function dayClock() {
    const now = nowMinutes(), left = toMinutes(DAY_END) - now;
    if (now < toMinutes(DAY_START)) return `Day starts at ${DAY_START}`;
    if (left <= 0) return `Day ended at ${DAY_END}`;
    const h = Math.floor(left / 60), m = left % 60;
    return `${h ? `${h}h ` : ""}${h && !m ? "" : `${m}m `}left · day ends ${DAY_END}`;
  }
  const fmt = (iso, opts) => new Intl.DateTimeFormat("en-GB", Object.assign({ timeZone: "UTC" }, opts)).format(parse(iso));
  const fmtShort = (iso) => fmt(iso, { weekday: "short", day: "numeric", month: "short" });
  const fmtLong = (iso) => fmt(iso, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const monthName = (ym) => fmt(ym + "-01", { month: "long", year: "numeric" });
  const monthOnly = (ym) => fmt(ym + "-01", { month: "long" });

  function weekdaysOfMonth(ym) {
    const out = [];
    const [y, m] = ym.split("-").map(Number);
    for (let d = new Date(Date.UTC(y, m - 1, 1)); d.getUTCMonth() === m - 1; d = new Date(d.getTime() + 864e5)) {
      if (WEEKDAYS.includes(d.getUTCDay())) out.push(toISO(d));
    }
    return out;
  }
  function weekOf(iso) {
    const monday = addDays(iso, -((dow(iso) + 6) % 7));
    return WEEKDAYS.map((d) => addDays(monday, d - 1));
  }
  function months() { return [...new Set(Object.keys(state.days).map((d) => d.slice(0, 7)).concat(todayISO().slice(0, 7)))].sort(); }
  function nextMonth(ym) { const [y, m] = ym.split("-").map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`; }
  function parseDateText(s) {
    s = s.trim();
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return s;
    m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
    if (!m) return null;
    const y = m[3].length === 2 ? "20" + m[3] : m[3];
    return `${y}-${pad(+m[2])}-${pad(+m[1])}`;
  }
  const routineSpan = () => { const d = T().routineDays; return d === 14 ? "2 weeks" : d % 7 === 0 ? `${d / 7} weeks` : `${d} days`; };

  // ---------- the workbook's formulas ----------
  const isNum = (v) => typeof v === "number" && isFinite(v);
  const T = () => state.targets;

  function eaTotal(e) {
    if (!e || ![e.sda, e.ea, e.resp].some(isNum)) return null;
    return (e.sda || 0) + (e.ea || 0) + (e.resp || 0);
  }
  function totalOnDay(e) {
    if (!e || !isNum(e.appts)) return null;
    return e.appts + (eaTotal(e) || 0);
  }
  const apptsTarget = (iso) => (dow(iso) === 1 ? T().apptsMon : T().apptsOther);
  const totalTarget = (iso) => (dow(iso) === 1 ? T().totalMon : T().totalOther);
  const sdaTarget = () => T().sdaF2F + T().sda48;
  const eaOnlyTarget = (iso) => (dow(iso) === 2 ? T().eaTue : T().eaPerDay);
  const eaTarget = (iso) => sdaTarget() + T().respHub + eaOnlyTarget(iso);

  // appts: green on target · amber up to the band below · red further below
  function apptsStatus(v, iso) {
    if (!isNum(v)) return null;
    const t = apptsTarget(iso);
    return v >= t ? "good" : v >= t - T().amberBand ? "warning" : "critical";
  }
  // totals: green on target · amber below (never red)
  const totalStatus = (v, iso) => (!isNum(v) ? null : v >= totalTarget(iso) ? "good" : "warning");
  const eaStatus = (v, iso) => (!isNum(v) ? null : v >= eaTarget(iso) ? "good" : "warning");
  // SDA, EA, Resp hub: amber only when below their own target
  const belowOnly = (v, t) => (isNum(v) && v < t ? "warning" : null);
  // the last date a routine appointment still counts as on time for this day
  function routineLimit(iso) {
    const base = addDays(iso, T().routineDays);
    return SITE.mondayRoutineToWednesday && dow(iso) === 1 && dow(base) === 1 ? addDays(base, 2) : base;
  }
  const routineLate = (e, iso) => !!(e && e.routine && e.routine > routineLimit(iso));

  const STATUS_TEXT = {
    appts: { good: "On target", warning: "Just below", critical: "Well below" },
    plain: { good: "On target", warning: "Below target" },
  };

  function fieldStatus(f, e, iso) {
    switch (f) {
      case "appts": return { st: apptsStatus(e.appts, iso), text: STATUS_TEXT.appts[apptsStatus(e.appts, iso)], target: apptsTarget(iso) };
      case "sda": return { st: belowOnly(e.sda, sdaTarget()), text: "Below target", target: sdaTarget() };
      case "ea": return { st: belowOnly(e.ea, eaOnlyTarget(iso)), text: "Below target", target: eaOnlyTarget(iso) };
      case "resp": return { st: belowOnly(e.resp, T().respHub), text: "Below target", target: T().respHub };
      // in the sheet EA total flags only when below, like the SDA / EA / Resp hub it adds up
      case "eaTotal": return { st: belowOnly(eaTotal(e), eaTarget(iso)), text: "Below target", target: eaTarget(iso) };
      case "total": { const st = totalStatus(totalOnDay(e), iso); return { st, text: STATUS_TEXT.plain[st], target: totalTarget(iso) }; }
      case "routine": return { st: routineLate(e, iso) ? "critical" : null, text: `More than ${routineSpan()} ahead`, target: null };
      default: return { st: null };
    }
  }

  function avg(list, dp) {
    const nums = list.filter(isNum);
    if (!nums.length) return null;
    const f = Math.pow(10, dp);
    return Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * f) / f;
  }
  const isTime = (v) => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  const nowTime = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  function avgTime(list) {
    const mins = list.filter(isTime).map((t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)));
    if (!mins.length) return null;
    const m = Math.round(mins.reduce((a, b) => a + b, 0) / mins.length);
    return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
  }
  function sum(list) {
    const nums = list.filter(isNum);
    return nums.length ? nums.reduce((a, b) => a + b, 0) : null;
  }
  const show = (v, dp) => (v === null || v === undefined ? "–" : dp ? v.toFixed(dp) : v.toLocaleString("en-GB"));

  function monthRows(ym, upTo) {
    return weekdaysOfMonth(ym).filter((iso) => !upTo || iso <= upTo).map((iso) => ({ iso, e: state.days[iso] || {} }));
  }
  const openRows = (rows) => rows.filter((r) => !r.e.closed);

  function monthStats(ym, upTo) {
    const rows = openRows(monthRows(ym, upTo));
    const col = (f) => rows.map((r) => (typeof f === "function" ? f(r) : r.e[f]));
    return {
      avgAppts: avg(col("appts"), 0),
      avgTotal: avg(col((r) => totalOnDay(r.e)), 0),
      routineF2f: sum(col("routineF2f")), // slots left, so a total rather than an average; 0 on a day is normal
      klinik: sum(col("klinik")),
      avgLastAt: avgTime(col("lastAt")), avgKlinikLast: avg(col("klinikLast"), 0),
      gp: avg(col("gp"), 1), locum: avg(col("locum"), 1), anp: avg(col("anp"), 1),
      avgSda: avg(col("sda"), 1), avgEa: avg(col("ea"), 1), avgResp: avg(col("resp"), 1),
      avgEaTotal: avg(col((r) => eaTotal(r.e)), 1),
      eaBelow: rows.filter((r) => eaStatus(eaTotal(r.e), r.iso) === "warning").length,
      apptsRed: rows.filter((r) => apptsStatus(r.e.appts, r.iso) === "critical").length,
      routineLate: rows.filter((r) => routineLate(r.e, r.iso)).length,
      hasSessions: col("gp").concat(col("locum"), col("anp")).some(isNum),
      hasAny: rows.some((r) => INT_FIELDS.some((f) => isNum(r.e[f]))),
    };
  }

  function weekdayAverages(ym, upTo) {
    const rows = openRows(monthRows(ym, upTo));
    return WEEKDAYS.map((d) => {
      const rs = rows.filter((r) => dow(r.iso) === d);
      const col = (f) => rs.map((r) => (typeof f === "function" ? f(r) : r.e[f]));
      return {
        d,
        apptsTarget: d === 1 ? T().apptsMon : T().apptsOther,
        appts: avg(col("appts"), 0),
        totalTarget: d === 1 ? T().totalMon : T().totalOther,
        total: avg(col((r) => totalOnDay(r.e)), 0),
        klinik: avg(col("klinik"), 0),
        gp: avg(col("gp"), 1), locum: avg(col("locum"), 1), anp: avg(col("anp"), 1),
      };
    });
  }

  // ---------- small DOM helpers ----------
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => [...(root || document).querySelectorAll(sel)];
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const statusPill = (st, text) => `<span class="status status-${st || "none"}">${statusIcon(st)}${esc(text)}</span>`;

  function toast(msg, opts) {
    opts = opts || {};
    const host = document.getElementById("toasts");
    const t = document.createElement("div");
    t.className = "toast";
    t.innerHTML = `<span>${esc(msg)}</span>`;
    if (opts.action) {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = opts.action.label;
      b.onclick = () => { t.remove(); opts.action.fn(); };
      t.appendChild(b);
    }
    host.appendChild(t);
    setTimeout(() => t.remove(), opts.duration || 3000);
  }

  // a single <dialog> serves confirms, the closed-day reason and the snapshot
  function openDialog({ title, html, actions, wide, blur, onOpen, keepSyncing }) {
    const dlg = document.getElementById("dialog");
    dlg.dataset.keepSyncing = keepSyncing ? "1" : "";
    const closed = () => { noteSyncMode(); syncTick(); }; // send and show whatever waited
    dlg.classList.toggle("wide", !!wide);
    dlg.classList.toggle("blur-behind", !!blur);
    dlg.innerHTML = `<form method="dialog">
      <div class="dialog-body"><h2 id="dialog-title">${esc(title)}</h2>${html}</div>
      <div class="dialog-actions">${actions.map((a) =>
        a.spacer ? '<span class="spacer"></span>' :
        `<button class="btn ${a.kind || ""}" ${a.value !== undefined ? `value="${esc(a.value)}"` : 'type="button"'} ${a.id ? `id="${a.id}"` : ""}>${a.icon || ""}${esc(a.label)}</button>`).join("")}
      </div></form>`;
    dlg.returnValue = "";
    return new Promise((resolve) => {
      dlg.addEventListener("close", () => { resolve(dlg.returnValue || null); closed(); }, { once: true });
      // the close event waits for the next frame, which never comes in a hidden window, so a button answers straight away
      dlg.querySelector("form").addEventListener("submit", (ev) => {
        resolve((ev.submitter && ev.submitter.value) || null);
        setTimeout(closed, 0);
      });
      dlg.showModal();
      noteSyncMode();
      if (onOpen) onOpen(dlg);
    });
  }
  const confirmDialog = (title, html, label, danger) =>
    openDialog({ title, html, actions: [{ label: "Cancel", value: "" }, { label, value: "ok", kind: danger ? "btn-danger-solid" : "btn-primary" }] })
      .then((v) => v === "ok");

  const tip = document.getElementById("tooltip");
  function showTip(html, ev) { tip.innerHTML = html; tip.hidden = false; moveTip(ev); }
  function moveTip(ev) {
    const gap = 14, r = tip.getBoundingClientRect();
    let x = ev.clientX + gap, y = ev.clientY + gap;
    if (x + r.width > window.innerWidth - 8) x = ev.clientX - r.width - gap;
    if (y + r.height > window.innerHeight - 8) y = ev.clientY - r.height - gap;
    tip.style.left = Math.max(8, x) + "px"; tip.style.top = Math.max(8, y) + "px";
  }
  function hideTip() { tip.hidden = true; }

  const hint = document.getElementById("cell-hint");
  function showHint(el, msg) {
    hint.textContent = msg; hint.hidden = false;
    const r = el.getBoundingClientRect();
    hint.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 290)) + "px";
    hint.style.top = r.bottom + 6 + "px";
  }
  function hideHint() { hint.hidden = true; }

  function download(name, blob) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {
      const ta = document.createElement("textarea");
      ta.value = text; document.body.appendChild(ta); ta.select();
      const ok = document.execCommand("copy"); ta.remove(); return ok;
    }
  }

  // ---------- routing ----------
  function route() {
    ensureCalendar();
    const [, view, arg] = (location.hash || "#/today").split("/");
    const ms = months();
    const current = todayISO().slice(0, 7);
    const defaultMonth = ms.includes(current) ? current : ms[ms.length - 1];
    renderTabs(view === "live" ? "today" : view || "today");
    hideTip(); hideHint();
    currentMonth = null;
    liveFollowing = null;
    liveShowing = null;
    document.getElementById("view").oninput = null;
    document.getElementById("view").onchange = null;
    if (view === "month") renderMonth(ms.includes((arg || "").slice(0, 7)) ? arg.slice(0, 7) : defaultMonth, arg && arg.length === 10 ? arg : null);
    else if (view === "targets") renderTargets();
    else if (view === "data") renderData();
    else {
      const chosen = arg && /^\d{4}-\d{2}-\d{2}$/.test(arg) ? arg : null;
      if (!chosen) liveFollowing = todayISO();
      renderToday(chosen || todayISO()); // old #/live links land here too
    }
    renderSaveState();
  }

  function renderTabs(active) {
    const items = [["today", "Daily summary", "#/today"], ["month", "Months", "#/month"], ["targets", "Targets", "#/targets"], ["data", "Data", "#/data"]];
    document.getElementById("tabs").innerHTML = items
      .map(([k, label, href]) => `<a href="${href}"${k === active ? ' aria-current="page"' : ""}>${label}</a>`).join("");
  }

  function sourceLine() {
    const last = lastChangedText();
    if (sync.mode === "shared") {
      return `<p class="source">${ICON.info}<span>Shared figures – everyone signed in sees the same numbers, updating every 30 seconds.
        ${last ? `Last change ${esc(last)}.` : ""}</span>
        <a href="#/data">Back up figures</a></p>`;
    }
    return `<p class="source">${ICON.info}<span>Figures are saved on this computer only – other computers won't see changes made here.
      ${last && hasStored() ? `Last change ${esc(last)}.` : "Nothing has been entered here yet."}</span>
      <a href="#/data">Back up or move figures</a></p>`;
  }

  // ---------- Daily summary ----------
  function stepWeekday(iso, dir) {
    let d = addDays(iso, dir);
    while (!WEEKDAYS.includes(dow(d))) d = addDays(d, dir);
    return d;
  }

  function dayFacts(iso) {
    const e = state.days[iso];
    const open = !!e && !e.closed;
    const ym = iso.slice(0, 7);
    const ea = open ? eaTotal(e) : null, total = open ? totalOnDay(e) : null;
    const rows = openRows(monthRows(ym, iso));
    return {
      e, open, ym,
      appts: open && isNum(e.appts) ? e.appts : null,
      ea, total,
      aSt: open ? apptsStatus(e.appts, iso) : null,
      eSt: open ? eaStatus(ea, iso) : null,
      tSt: open ? totalStatus(total, iso) : null,
      wkAvg: open ? avg(rows.filter((r) => dow(r.iso) === dow(iso)).map((r) => r.e.appts), 0) : null,
      mtd: e ? sum(monthRows(ym, iso).map((r) => r.e.klinik)) : null,
      // a typed date wins; otherwise the routine slots still free give the date
      routineDate: routineDateFor(iso),
      routineOver: routineDateFor(iso) ? daysBetween(routineLimit(iso), routineDateFor(iso)) : null,
    };
  }

  function routineDateFor(iso) {
    const e = state.days[iso];
    if (!e) return null;
    // a date copied from a report goes stale as slots get used, so today follows the live slots
    const fromReport = state.live[iso] && state.live[iso].routineAuto;
    if (e.routine && !(fromReport && iso === todayISO())) return e.routine;
    return routineCheck(iso).next || e.routine || null;
  }

  // what's left of the routine slots after this day, from the Routine F2F figures and what's been used
  function routineCheck(iso) {
    const next = Object.keys(state.days).filter((d) => d > iso).sort()
      .find((d) => { const c = liveCount(d, "routineF2f"); return c && c.left > 0; });
    return { next: next || null };
  }

  // The routine count follows the date exactly 2 weeks on from the day shown. If a site's Monday
  // runs on to Wednesday, it covers each date with slots up to then, as one count.
  function routineDates(iso) {
    const out = [];
    for (let d = addDays(iso, T().routineDays); d <= routineLimit(iso); d = addDays(d, 1)) out.push(d);
    return out;
  }
  function routineCount(iso) {
    const dates = routineDates(iso).filter((d) => liveCount(d, "routineF2f"));
    if (!dates.length) return null;
    const counts = dates.map((d) => liveCount(d, "routineF2f"));
    return { dates, start: counts.reduce((n, c) => n + c.start, 0), left: counts.reduce((n, c) => n + c.left, 0) };
  }
  // takes slots from the earliest date first, and gives back to the latest first
  function setRoutineLeft(iso, left) {
    const count = routineCount(iso);
    if (!count) return;
    let change = Math.min(count.start, Math.max(0, left)) - count.left;
    if (!change) return;
    const dates = change < 0 ? count.dates : [...count.dates].reverse();
    dates.forEach((d) => {
      if (!change) return;
      const c = liveCount(d, "routineF2f");
      const step = change < 0 ? Math.max(change, -c.left) : Math.min(change, c.start - c.left);
      if (!step) return;
      if (!state.live[d] || typeof state.live[d] !== "object") state.live[d] = {};
      state.live[d].routineF2f = c.start - (c.left + step);
      change -= step;
    });
    commit();
    paintLive(liveShowing || iso);
    sayLive(`Routine appts: ${routineCount(iso).left} left`);
  }
  function routineDatesText(iso) {
    const dates = routineDates(iso);
    const shown = routineCount(iso) ? routineCount(iso).dates : dates;
    return shown.length > 1 ? `${fmtShort(shown[0])} – ${fmtShort(shown[shown.length - 1])}` : fmtShort(shown[0]);
  }

  function routineStatusHtml(iso) {
    const dates = routineDates(iso);
    const c = routineCount(iso);
    if (!c) {
      const e = state.days[dates[0]];
      return e && e.closed ? statusPill(null, `Closed ${fmtShort(dates[0])}`) : statusPill(null, "No figure yet");
    }
    if (c.left > 0) return statusPill("good", `Available in ${routineSpan()}`);
    const { next } = routineCheck(dates[dates.length - 1]);
    return statusPill("critical", `None left${next ? ` · next ${fmtShort(next)}` : ""}`);
  }

  function routineMetricHtml(iso) {
    const f = dayFacts(iso);
    if (!f.routineDate) return { value: "–", pill: dayOver(iso) ? statusPill("warning", "Not entered yet") : statusPill(null, `Due by ${DAY_END}`) };
    return {
      value: esc(fmtShort(f.routineDate)),
      pill: f.routineOver <= 0 ? statusPill("good", `Within ${routineSpan()}`) : statusPill("critical", `${f.routineOver} day${f.routineOver === 1 ? "" : "s"} past ${routineSpan()}`),
    };
  }

  // the page's switches, off until turned on: remembered on this computer only
  const DETAILS_KEY = "appts-tracker-details";
  const LIVE_KEY = "appts-tracker-live";
  function switchOn(key) { try { return localStorage.getItem(key) === "1"; } catch (e) { return false; } }
  const switchHtml = (id, key, label) => `<button class="switch" id="${id}" type="button" role="switch" aria-checked="${switchOn(key)}"><span class="switch-track" aria-hidden="true"></span>${label}</button>`;
  function wireSwitch(id, key, cls) {
    const button = $("#" + id);
    if (!button) return;
    button.onclick = () => {
      const on = button.getAttribute("aria-checked") !== "true";
      try { localStorage.setItem(key, on ? "1" : "0"); } catch (err) { /* storage blocked: it still switches for now */ }
      button.setAttribute("aria-checked", String(on));
      glideChange(() => $("#today-page").classList.toggle(cls, on));
    };
  }

  // Makes a layout change, then slides what moved from its old place and fades in what's new. Only
  // transforms and opacity animate, so it stays smooth on computers without graphics acceleration.
  function glideChange(change) {
    const page = $("#today-page");
    if (!page.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) { change(); return; }
    const shown = (el) => el.getClientRects().length > 0;
    const sections = [...page.children];
    const inner = [...page.querySelectorAll(".detail-only")].filter((el) => el.parentElement !== page);
    const was = new Map(sections.map((el) => [el, shown(el) ? el.getBoundingClientRect().top : null]));
    const innerWas = new Map(inner.map((el) => [el, shown(el)]));
    change();
    const timing = { duration: 260, easing: "cubic-bezier(.2, 0, 0, 1)" };
    sections.forEach((el) => {
      if (!shown(el)) return;
      const from = was.get(el), now = el.getBoundingClientRect().top;
      if (from === null) el.animate([{ opacity: 0, transform: "translateY(-8px)" }, { opacity: 1, transform: "none" }], timing);
      else if (Math.abs(from - now) >= 1) el.animate([{ transform: `translateY(${from - now}px)` }, { transform: "none" }], timing);
    });
    inner.forEach((el) => { if (!innerWas.get(el) && shown(el)) el.animate([{ opacity: 0 }, { opacity: 1 }], timing); });
  }

  function renderToday(iso) {
    const view = document.getElementById("view");
    const today = todayISO();
    const f = dayFacts(iso);
    const { e, open, ym } = f;
    const upcoming = iso > today;

    let banner = "";
    if (!e) banner = `No entry for this date – it's a weekend, or ${esc(monthName(ym))} hasn't been set up yet (Data → Add a month).`;
    else if (e.closed) banner = `Practice closed – ${esc(e.closed)}.`;

    // headline figure with its target beside it, then the verdict
    const metric = (label, value, st, kind, t, sub) => `
      <div class="metric metric-lead${st ? " is-" + st : ""}">
        <div class="metric-label">${label}</div>
        <div class="metric-figure">
          <span class="metric-value">${value}</span>
          <span class="metric-target"><small>Target</small>${t}</span>
        </div>
        <div><span class="status status-lg status-${st || "none"}">${statusIcon(st)}${st ? esc(STATUS_TEXT[kind][st]) : "No figure yet"}</span></div>
        ${sub ? `<div class="metric-sub detail-only">${sub}</div>` : ""}
      </div>`;
    const part = (label, v, t) => {
      const st = belowOnly(v, t);
      return `<span class="${st ? "st-ink-warning" : ""}">${label} ${show(isNum(v) ? v : null)}${st ? ` <span class="sr-only">(below ${t})</span>` : ""}</span>`;
    };

    const routineShown = routineMetricHtml(iso);

    // end-of-day check: the figures entered at close
    let eod = "";
    if (open && !upcoming) {
      const items = [
        ["Klinik forms", isNum(e.klinik)],
        ["Sessions", [e.gp, e.locum, e.anp].some(isNum)],
        ["Next routine date", !!f.routineDate],
      ];
      const done = items.every((i) => i[1]);
      // in the simple view this only appears once the day is over and something's missing
      eod = done
        ? `<div class="eod complete detail-only">${ICON.good}<span class="eod-title">All end-of-day figures are in for ${esc(fmtShort(iso))}</span></div>`
        : `<div class="eod${dayOver(iso) ? "" : " detail-only"}"><span class="eod-title">End-of-day figures${dayOver(iso) ? "" : ` · due by ${DAY_END}`}</span>${items.map(([l, ok]) =>
            `<span class="eod-item ${ok ? "done" : "missing"}">${ok ? ICON.good : ICON.pending}${l}<span class="sr-only">${ok ? " entered" : " not entered"}</span></span>`).join("")}
            <a href="#/month/${iso}">Enter them</a></div>`;
    }

    view.innerHTML = `
      <div class="today-page${switchOn(DETAILS_KEY) ? " show-details" : ""}${switchOn(LIVE_KEY) ? " show-live" : ""}" id="today-page">
      <div class="page-head">
        <div>
          <h1>${esc(fmtLong(iso))}${iso === today ? '<span class="tag tag-today" style="font-size:13px;vertical-align:4px">Today</span>' : ""}</h1>
        </div>
        <div class="controls">
          <button class="btn btn-icon" id="prev-day" aria-label="Previous weekday">${ICON.left}</button>
          <input class="field" type="date" id="pick-day" value="${iso}" aria-label="Date shown">
          <button class="btn btn-icon" id="next-day" aria-label="Next weekday">${ICON.right}</button>
          ${iso !== today ? '<a class="btn" href="#/today">Today</a>' : ""}
          ${open ? `<button class="btn btn-primary" id="snapshot">${ICON.camera}Snapshot for Teams</button>` : ""}
          ${open && canPopOut() ? `<button class="btn" id="popout-btn" title="Live count numbers in a small window that stays on top of other programs – for the triage doctor">Pop out</button>
          <button class="btn" id="popout-admin-btn" title="The same small window with −1 and +1 buttons – for the admin team">Admin pop out</button>` : ""}
          ${HAS_VOICE ? `<button class="btn" id="voice-btn" title="Ask for the counts, or change them, by speaking">${ICON.mic}<span></span></button>
          <button class="btn btn-primary" id="speak-btn" hidden title="Click, wait for the beep, then talk">${ICON.mic}Speak</button>` : ""}
          ${open ? switchHtml("live-toggle", LIVE_KEY, "Live count") : ""}
          ${switchHtml("details-toggle", DETAILS_KEY, "Details")}
        </div>
      </div>
      <div class="details-bar detail-only">
        <p class="muted">Daily summary · ${open ? `${upcoming ? "upcoming day, planned figures" : "figures"} from the ${esc(monthName(ym))} sheet` : "no figures for this date"}</p>
        <div class="controls">
          ${e ? `<a class="btn" href="#/month/${iso}">Edit this day</a>` : ""}
          ${iso.slice(0, 7) <= today.slice(0, 7) ? `<button class="btn" id="recap">Monthly recap</button>` : ""}
        </div>
      </div>
      <div class="detail-only">${sourceLine()}</div>
      ${banner ? `<div class="banner">${ICON.info}<span>${banner}</span></div>` : ""}
      ${open ? `
      <div class="live-only">${livePanelHtml(iso)}</div>
      <section class="card day-sheet" aria-label="Figures for ${esc(fmtShort(iso))}">
        <div class="day-main">
          ${metric("Appts available on the day", show(f.appts), f.aSt, "appts", apptsTarget(iso),
            isNum(f.wkAvg) ? `Average for ${DAY_PLURAL[dow(iso)]} this month so far: ${f.wkAvg}` : "")}
          ${metric("EA total <small>SDA + EA + Resp hub</small>", show(f.ea), f.eSt, "plain", eaTarget(iso),
            `${part("SDA", e.sda, sdaTarget())} · ${part("EA", e.ea, eaOnlyTarget(iso))} · ${part("Resp hub", e.resp, T().respHub)}`)}
          ${metric("Total on the day", show(f.total), f.tSt, "plain", totalTarget(iso), "Appts on the day + EA total")}
        </div>
        <div class="day-facts detail-only">
          <div class="metric">
            <div class="metric-label">Klinik forms <small>end of day</small></div>
            <div class="metric-value">${show(isNum(e.klinik) ? e.klinik : null)}</div>
            <div class="metric-sub">${isNum(f.mtd) ? `Month to date: ${f.mtd.toLocaleString("en-GB")}` : "Month to date: –"}</div>
          </div>
          <div class="metric">
            <div class="metric-label">Sessions</div>
            <div class="split">
              <span><b>${show(isNum(e.gp) ? e.gp : null)}</b><small>GP</small></span>
              <span><b>${show(isNum(e.locum) ? e.locum : null)}</b><small>Locum</small></span>
              <span><b>${show(isNum(e.anp) ? e.anp : null)}</b><small>ANP</small></span>
            </div>
          </div>
          <div class="metric">
            <div class="metric-label">Next routine date</div>
            <div class="metric-value" id="routine-date">${routineShown.value}</div>
            <div id="routine-date-pill">${routineShown.pill}</div>
            <div class="metric-sub">Should be by ${esc(fmtShort(routineLimit(iso)))}</div>
          </div>
        </div>
        ${eod}
      </section>` : ""}
      ${months().includes(ym) ? `
      <section class="section detail-only">
        <h2>${esc(monthOnly(ym))} so far <span class="muted small" style="font-weight:500">to ${esc(fmtShort(iso))}</span></h2>
        ${stripHtml(ym, iso)}
      </section>
      <section class="section">
        <div class="section-head"><h2>${esc(monthName(ym))} charts</h2><a href="#/month/${ym}">Open the ${esc(monthOnly(ym))} sheet</a></div>
        <div class="grid grid-charts" id="day-charts"></div>
      </section>` : ""}
      </div>
    `;
    if ($("#day-charts")) renderCharts(ym, $("#day-charts"), { highlight: iso });

    wireSwitch("details-toggle", DETAILS_KEY, "show-details");
    wireSwitch("live-toggle", LIVE_KEY, "show-live");
    if ($("#popout-btn")) $("#popout-btn").onclick = () => openPopout(false);
    if ($("#popout-admin-btn")) $("#popout-admin-btn").onclick = () => openPopout(true);

    if ($("#voice-btn")) { paintVoiceButton(); $("#voice-btn").onclick = openVoiceSettings; $("#speak-btn").onclick = () => invoke("voice_listen").catch((e) => toast(String(e))); }

    $("#prev-day").onclick = () => (location.hash = "#/today/" + stepWeekday(iso, -1));
    $("#next-day").onclick = () => (location.hash = "#/today/" + stepWeekday(iso, 1));
    $("#pick-day").onchange = (ev) => { if (ev.target.value) location.hash = "#/today/" + ev.target.value; };
    if ($("#snapshot")) $("#snapshot").onclick = () => openSnapshot(iso);
    if ($("#recap")) $("#recap").onclick = () => openRecap(iso.slice(0, 7));
    if (open) wireLive(iso);
  }

  // ---------- Live today ----------
  // Counts down from the day's Months figures. Only what's been used is stored (state.live),
  // so the sheet, the Daily summary and the Teams snapshot keep the day's starting figures,
  // and a correction to the sheet mid-day carries through to what's left.
  function liveCount(iso, f) {
    const e = state.days[iso];
    if (!e || e.closed || !isNum(e[f])) return null;
    const rec = state.live[iso];
    const used = rec && isNum(rec[f]) ? rec[f] : 0;
    return { start: e[f], left: Math.max(0, e[f] - used) };
  }

  function setLiveLeft(iso, f, left) {
    const c = liveCount(iso, f);
    if (!c || left === c.left) return;
    let rec = state.live[iso];
    if (!rec || typeof rec !== "object") rec = state.live[iso] = {};
    rec[f] = c.start - left;
    rec.at = new Date().toISOString();
    if (f === "appts" && iso === todayISO()) {
      const e = state.days[iso];
      if (left === 0 && !e.lastAt) { e.lastAt = nowTime(); rec.lastAuto = true; }
      else if (left > 0 && rec.lastAuto) { delete e.lastAt; delete rec.lastAuto; } // pressed by mistake and put back
    }
    commit();
    paintLive(liveShowing || iso);
    const known = LIVE_FIELDS.find(([k]) => k === f);
    sayLive(`${known ? known[1] : `Routine appts on ${fmtShort(iso)}`}: ${left} left`);
  }

  // for screen readers; the count may be changed from a pop-out or by voice while another page is open
  function sayLive(text) { const el = $("#live-said"); if (el) el.textContent = text; }

  function liveChanged(iso) {
    const routine = routineCount(iso);
    return (!!routine && routine.left !== routine.start) || LIVE_FIELDS.some(([f]) => { const c = liveCount(iso, f); return c && c.left !== c.start; });
  }

  function paintLive(iso, keepFocused) {
    paintPopout();
    if (!$("#live-grid")) return; // the pop-out can change counts while another page is open
    const totals = { all: [0, 0], ea: [0, 0] };
    LIVE_FIELDS.forEach(([f]) => {
      const c = liveCount(iso, f);
      if (!c) return;
      const card = $(`[data-live="${f}"]`);
      if (!card) return; // its first figure has just arrived: the redraw that's waiting will add it
      const used = c.start - c.left;
      const input = $("input", card);
      if (!keepFocused || !editing(input)) input.value = c.left;
      $('[data-step="-1"]', card).disabled = c.left === 0;
      $(".live-of", card).textContent = `of ${c.start}${used > 0 ? ` · ${used} used` : used < 0 ? ` · ${-used} added` : ""}`;
      $(".live-bar span", card).style.width = (c.start ? Math.min(100, (c.left / c.start) * 100) : 0) + "%";
      card.classList.toggle("is-empty", c.left === 0);
      totals.all[0] += c.left; totals.all[1] += c.start;
      if (f !== "appts") { totals.ea[0] += c.left; totals.ea[1] += c.start; }
    });
    $("#live-total").textContent = totals.all[0].toLocaleString("en-GB");
    $("#live-total-of").textContent = `of ${totals.all[1].toLocaleString("en-GB")}`;
    $("#live-ea").textContent = totals.ea[0].toLocaleString("en-GB");
    $("#live-ea-of").textContent = `of ${totals.ea[1].toLocaleString("en-GB")}`;
    const rec = state.live[iso];
    const at = rec && rec.at ? new Date(rec.at) : null;
    $("#live-at").textContent = at && !isNaN(at) ? `Last changed ${at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : "No changes yet";
    $("#live-reset").disabled = !liveChanged(iso);
    paintLastAppt(iso, keepFocused);
    paintDayClock();
    paintRoutine(iso, keepFocused);
  }

  // once the last GP appt has gone: the time it went, and a box for the Klinik cases in by then
  function paintLastAppt(iso, keepFocused) {
    const box = $("#last-appt");
    if (!box) return;
    const e = state.days[iso] || {};
    box.hidden = !isTime(e.lastAt);
    if (box.hidden) return;
    $("#last-appt-time").textContent = e.lastAt;
    const input = $("#last-appt-klinik");
    if (!keepFocused || !editing(input)) input.value = isNum(e.klinikLast) ? e.klinikLast : "";
  }

  // every routine slot left from the next working day up to and including the 2-week date
  function routineTotal(iso) {
    const target = routineLimit(iso);
    const days = Object.keys(state.days).filter((d) => d > iso && d <= target)
      .map((d) => liveCount(d, "routineF2f")).filter(Boolean);
    return { total: days.reduce((n, d) => n + d.left, 0), has: days.length > 0 };
  }

  function paintRoutine(iso, keepFocused) {
    const target = routineLimit(iso);
    const c = routineCount(iso);
    const card = $("#routine-row");
    const input = $("input", card);
    card.classList.toggle("is-missing", !c);
    card.classList.toggle("is-empty", !!c && c.left === 0);
    if (c) {
      const used = c.start - c.left;
      if (!keepFocused || !editing(input)) input.value = c.left;
      $('[data-step="-1"]', card).disabled = c.left === 0;
      $(".live-of", card).textContent = `${routineDatesText(iso)} · of ${c.start}${used > 0 ? ` · ${used} used` : used < 0 ? ` · ${-used} added` : ""}`;
      $(".live-bar span", card).style.width = (c.start ? Math.min(100, (c.left / c.start) * 100) : 0) + "%";
    } else {
      $(".live-of", card).textContent = routineDatesText(iso);
    }
    $("#routine-status").innerHTML = routineStatusHtml(iso);
    const { total, has } = routineTotal(iso);
    $("#routine-total").textContent = has ? total.toLocaleString("en-GB") : "–";
    $("#routine-total-dates").textContent = `${fmtShort(stepWeekday(iso, 1))} – ${fmtShort(target)}`;
    $("#routine-total-box").classList.toggle("is-none", has && total === 0);
    const shown = routineMetricHtml(iso);
    if ($("#routine-date")) { $("#routine-date").innerHTML = shown.value; $("#routine-date-pill").innerHTML = shown.pill; }
  }

  function paintDayClock() {
    const el = $("#live-day");
    if (el) el.textContent = dayClock();
  }

  function livePanelHtml(iso) {
    const e = state.days[iso];
    const row = (f, label) => {
      const c = liveCount(iso, f);
      if (!c) return `<article class="live-row" aria-label="${label}">
        <div class="live-row-text"><h3>${label}</h3>
        <p class="live-missing">No starting figure yet. <a href="#/month/${iso}">Add it in Months</a></p></div>
      </article>`;
      return `<article class="live-row" data-live="${f}" aria-label="${label}">
        <div class="live-row-text">
          <h3>${label}</h3>
          <span class="live-of"></span>
          <div class="live-bar detail-only" aria-hidden="true"><span></span></div>
          <div class="status status-critical live-none">${ICON.critical}None left</div>
        </div>
        <input class="live-input" type="text" inputmode="numeric" maxlength="4" autocomplete="off" data-field="${f}" aria-label="${label} left">
        <div class="live-steps">
          <button class="btn btn-primary live-down" type="button" data-step="-1" data-field="${f}" aria-label="${label}: one fewer">− 1</button>
          <button class="btn live-up" type="button" data-step="1" data-field="${f}" aria-label="${label}: one more">+ 1</button>
        </div>
      </article>`;
    };
    return `<section class="card live-panel" aria-label="Live count for ${esc(fmtShort(iso))}">
      <div class="live-head">
        <h2>Live count${iso === todayISO() ? "" : ` · ${esc(fmtShort(iso))}`}</h2>
        <span class="live-at detail-only" id="live-at"></span>
      </div>
      ${iso === todayISO() ? '<p class="live-day" id="live-day"></p>' : ""}
      <p class="live-hint detail-only">${e.estimated ? "Starting figures are estimates from the rota. " : ""}Press − 1 as each one goes, or click a number to type over it.</p>
      <div class="live-totals">
        <div class="live-total"><span class="live-total-label">Total left</span><b id="live-total"></b><span class="muted" id="live-total-of"></span></div>
        <div class="live-total"><span class="live-total-label">EA total left</span><b id="live-ea"></b><span class="muted" id="live-ea-of"></span></div>
      </div>
      <div id="live-grid">
        ${LIVE_FIELDS.map(([f, label]) => row(f, label)).join("")}
        <article class="live-row routine-row" id="routine-row" aria-label="Routine appts in ${esc(routineSpan())}">
          <div class="live-row-text">
            <h3>Routine appts in ${esc(routineSpan())}</h3>
            <span class="live-of"></span>
            <div class="live-bar detail-only" aria-hidden="true"><span></span></div>
            <div id="routine-status"></div>
          </div>
          <input class="live-input" type="text" inputmode="numeric" maxlength="4" autocomplete="off" data-field="routineF2f" aria-label="Routine appts in ${esc(routineSpan())} left">
          <div class="live-steps">
            <button class="btn btn-primary live-down" type="button" data-step="-1" data-field="routineF2f" aria-label="Routine appts: one fewer">− 1</button>
            <button class="btn live-up" type="button" data-step="1" data-field="routineF2f" aria-label="Routine appts: one more">+ 1</button>
          </div>
        </article>
      </div>
      <div class="last-appt" id="last-appt" hidden>
        <span class="last-appt-text"><b>Last GP appt used at <span id="last-appt-time"></span></b><span>Both go on the Months sheet</span></span>
        <label for="last-appt-klinik">Klinik cases by then</label>
        <input class="live-input" id="last-appt-klinik" type="text" inputmode="numeric" maxlength="4" autocomplete="off">
      </div>
      <div class="routine-total" id="routine-total-box">
        <span class="routine-total-text"><b>All routine in the next ${esc(routineSpan())}</b><span id="routine-total-dates"></span></span>
        <span class="routine-total-value" id="routine-total"></span>
      </div>
      <p class="sr-only" id="live-said" role="status"></p>
      <div class="live-foot detail-only"><button class="btn" id="live-reset">Back to starting figures</button></div>
    </section>`;
  }

  function wireLive(iso) {
    liveShowing = iso;
    const grid = $("#live-grid");
    const count = (f) => (f === "routineF2f" ? routineCount(iso) : liveCount(iso, f));
    const setLeft = (f, left) => (f === "routineF2f" ? setRoutineLeft(iso, left) : setLiveLeft(iso, f, left));
    grid.onclick = (ev) => {
      const b = ev.target.closest("[data-step]");
      if (!b) return;
      const f = b.dataset.field;
      const c = count(f);
      if (c) setLeft(f, Math.max(0, c.left + Number(b.dataset.step)));
    };
    // clicking a count selects it, ready to type over (a fresh grid each time, so no listeners pile up)
    grid.addEventListener("focusout", () => setTimeout(() => { if (liveShowing === iso) paintLive(iso, true); }, 0)); // it may have changed meanwhile
    grid.addEventListener("focusin", (ev) => { if (ev.target.matches(".live-input")) ev.target.select(); });
    grid.onchange = (ev) => {
      if (!ev.target.matches(".live-input")) return;
      const f = ev.target.dataset.field, v = ev.target.value.trim();
      if (!/^\d+$/.test(v)) {
        ev.target.value = count(f).left;
        toast("Enter a whole number, 0 or more – not saved");
        return;
      }
      setLeft(f, Number(v));
      ev.target.value = count(f).left;
    };
    grid.onkeydown = (ev) => {
      if (!ev.target.matches(".live-input")) return;
      const f = ev.target.dataset.field;
      if (ev.key === "Enter") ev.target.blur();
      else if (ev.key === "Escape") { ev.target.value = count(f).left; ev.target.blur(); }
      else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        setLeft(f, Math.max(0, count(f).left + (ev.key === "ArrowUp" ? 1 : -1)));
        ev.target.select();
      }
    };
    $("#last-appt-klinik").onchange = (ev) => {
      const v = ev.target.value.trim();
      const e = state.days[iso];
      if (v !== "" && !/^\d+$/.test(v)) { toast("Enter a whole number, 0 or more – not saved"); paintLastAppt(iso); return; }
      if (v === "") delete e.klinikLast; else e.klinikLast = Number(v);
      commit();
      $("#live-said").textContent = v === "" ? "Klinik cases cleared" : `Klinik cases at last appt: ${v}`;
    };
    $("#last-appt-klinik").onkeydown = (ev) => { if (ev.key === "Enter") ev.target.blur(); };
    $("#live-reset").onclick = async () => {
      if (!(await confirmDialog(`Go back to the starting figures for ${fmtShort(iso)}?`, "<p>Every count on this page goes back to its figure on the Months sheet. You can undo straight after.</p>", "Reset counts"))) return;
      checkpoint();
      if (state.live[iso] && state.live[iso].lastAuto) { delete state.days[iso].lastAt; delete state.days[iso].klinikLast; }
      delete state.live[iso];
      routineDates(iso).forEach((d) => { if (state.live[d]) delete state.live[d].routineF2f; });
      commit();
      route();
      offerUndo("Counts reset");
    };
    paintLive(iso);
  }

  function stripHtml(ym, upTo) {
    const s = monthStats(ym, upTo);
    const stat = (label, value, alert) => `<div class="stat${alert ? " alert" : ""}"><b>${alert ? ICON.critical : ""}${value}</b><span>${label}${alert ? '<span class="sr-only"> – needs attention</span>' : ""}</span></div>`;
    const count = (n) => (s.hasAny ? n : "–");
    return `<div class="card strip">
      <div class="strip-group"><div class="strip-title">Averages</div><div class="strip-row">
        ${stat("Appts on the day", show(s.avgAppts))}
        ${stat("Total on the day", show(s.avgTotal))}
        ${stat("Sessions GP · Locum · ANP", s.hasSessions ? `${show(s.gp, 1)} · ${show(s.locum, 1)} · ${show(s.anp, 1)}` : "–")}
      </div></div>
      <div class="strip-group"><div class="strip-title">Klinik forms</div><div class="strip-row">
        ${stat("Total", show(s.klinik))}
      </div></div>
      <div class="strip-group"><div class="strip-title">Days off target</div><div class="strip-row">
        ${stat("EA total below", count(s.eaBelow), s.eaBelow > 0)}
        ${stat("Appts well below", count(s.apptsRed), s.apptsRed > 0)}
        ${stat(`Routine over ${routineSpan()}`, count(s.routineLate), s.routineLate > 0)}
      </div></div>
    </div>`;
  }

  // ---------- End-of-day snapshot for Teams ----------
  const SNAP = {
    bg: "#ffffff", panel: "#f3f5f8", line: "#dbe1ea", text: "#15202e", text2: "#435064", text3: "#5a6576",
    good: { soft: "#e1f3e1", ink: "#0a660a", solid: "#0ca30c" },
    warning: { soft: "#fff0cc", ink: "#855600", solid: "#e09a00" },
    critical: { soft: "#fae1e1", ink: "#a32626", solid: "#d03b3b" },
    none: { soft: "#edf1f6", ink: "#435064", solid: "#435064" },
  };

  function snapCanvas(W, H) {
    const scale = 2;
    const c = document.createElement("canvas");
    c.width = W * scale; c.height = H * scale;
    const ctx = c.getContext("2d");
    ctx.scale(scale, scale);
    const font = (size, weight) => `${weight || 400} ${size}px ${FONT}`;
    const text = (s, x, y, size, weight, color, align) => {
      ctx.font = font(size, weight); ctx.fillStyle = color; ctx.textAlign = align || "left"; ctx.textBaseline = "alphabetic";
      ctx.fillText(s, x, y); return ctx.measureText(s).width;
    };
    const rr = (x, y, w, h, r, fill) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
      ctx.fillStyle = fill; ctx.fill();
    };
    const icon = (st, x, y, s, color) => {
      ctx.save(); ctx.translate(x, y); ctx.scale(s / 16, s / 16);
      ctx.strokeStyle = color; ctx.lineWidth = 1.8; ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.beginPath();
      if (st === "warning") { ctx.moveTo(8, 2.3); ctx.lineTo(14.1, 13.1); ctx.lineTo(1.9, 13.1); ctx.closePath(); ctx.moveTo(8, 6.6); ctx.lineTo(8, 9.6); ctx.moveTo(8, 11.4); ctx.lineTo(8, 11.5); }
      else {
        ctx.arc(8, 8, 6.4, 0, Math.PI * 2);
        if (st === "good") { ctx.moveTo(5.2, 8.3); ctx.lineTo(7.1, 10.2); ctx.lineTo(10.9, 6.2); }
        else if (st === "critical") { ctx.moveTo(5.9, 5.9); ctx.lineTo(10.1, 10.1); ctx.moveTo(10.1, 5.9); ctx.lineTo(5.9, 10.1); }
      }
      ctx.stroke(); ctx.restore();
    };
    const pill = (st, label, x, y) => {
      const pal = SNAP[st || "none"];
      ctx.font = font(16, 600);
      const w = ctx.measureText(label).width + (st ? 52 : 28);
      rr(x, y, w, 32, 16, pal.soft);
      if (st) icon(st, x + 12, y + 7, 18, pal.ink);
      text(label, x + (st ? 38 : 14), y + 22, 16, 600, pal.ink);
      return w;
    };
    ctx.fillStyle = SNAP.bg; ctx.fillRect(0, 0, W, H);
    return { c, ctx, text, rr, icon, pill };
  }

  function drawSnapshot(iso) {
    const f = dayFacts(iso);
    const e = f.e;
    const W = 1200, P = 48, GAP = 20, H = 720;
    const { c, ctx, text, rr, icon, pill } = snapCanvas(W, H);

    // header
    text(state.practice, P, P + 26, 26, 700, SNAP.text);
    text(dayOver(iso) ? "Appointments – end of day" : "Appointments – so far", P, P + 56, 18, 400, SNAP.text2);
    text(fmtLong(iso), W - P, P + 26, 24, 650, SNAP.text, "right");
    text(`Snapshot taken ${fmt(todayISO(), { day: "numeric", month: "short" })} at ${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`, W - P, P + 56, 15, 400, SNAP.text3, "right");
    ctx.fillStyle = SNAP.line; ctx.fillRect(P, P + 80, W - 2 * P, 1);

    let y = P + 104;
    const bw = (W - 2 * P - 2 * GAP) / 3;
    const verdict = (st, kind, t) => (st ? `${STATUS_TEXT[kind][st]} · target ${t}` : `Target ${t}`);
    const big = [
      ["Appts available on the day", show(f.appts), f.aSt, verdict(f.aSt, "appts", apptsTarget(iso))],
      ["EA total (SDA + EA + Resp hub)", show(f.ea), f.eSt, verdict(f.eSt, "plain", eaTarget(iso))],
      ["Total on the day", show(f.total), f.tSt, verdict(f.tSt, "plain", totalTarget(iso))],
    ];
    big.forEach(([label, value, st, v], i) => {
      const x = P + i * (bw + GAP);
      rr(x, y, bw, 192, 14, SNAP.panel);
      text(label, x + 24, y + 38, 17, 600, SNAP.text2);
      text(value, x + 24, y + 116, 66, 700, SNAP.text);
      pill(st, v, x + 24, y + 136);
    });

    y += 192 + GAP;
    const sessions = [e.gp, e.locum, e.anp].map((v) => show(isNum(v) ? v : null)).join("  ·  ");
    let routineV = "–", routineSub = dayOver(iso) ? "Not entered yet" : `Due by ${DAY_END}`, routineSt = dayOver(iso) ? "warning" : null;
    if (f.routineDate) {
      routineV = fmtShort(f.routineDate);
      routineSt = f.routineOver <= 0 ? "good" : "critical";
      routineSub = f.routineOver <= 0 ? `Within ${routineSpan()}` : `${f.routineOver} day${f.routineOver === 1 ? "" : "s"} past ${routineSpan()}`;
    }
    const small = [
      ["Klinik forms (end of day)", show(isNum(e.klinik) ? e.klinik : null), null, isNum(f.mtd) ? `Month to date: ${f.mtd.toLocaleString("en-GB")}` : "Month to date: –"],
      ["Sessions", sessions, null, "GP  ·  Locum  ·  ANP"],
      ["Next routine date", routineV, routineSt, routineSub],
    ];
    small.forEach(([label, value, st, sub], i) => {
      const x = P + i * (bw + GAP);
      rr(x, y, bw, 132, 14, SNAP.panel);
      text(label, x + 24, y + 36, 17, 600, SNAP.text2);
      text(value, x + 24, y + 84, 36, 700, SNAP.text);
      if (st) { icon(st, x + 24, y + 98, 18, SNAP[st].ink); text(sub, x + 48, y + 113, 15, 600, SNAP[st].ink); }
      else text(sub, x + 24, y + 113, 15, 400, SNAP.text3);
    });

    // this week
    y += 132 + 34;
    text("This week", P, y, 18, 650, SNAP.text);
    y += 14;
    const week = weekOf(iso);
    const cw = (W - 2 * P) / 5;
    rr(P, y, W - 2 * P, 128, 14, SNAP.panel);
    week.forEach((d, i) => {
      const x = P + i * cw;
      if (i) { ctx.fillStyle = SNAP.line; ctx.fillRect(x, y + 16, 1, 96); }
      const de = state.days[d];
      const isSel = d === iso;
      text(fmtShort(d), x + 22, y + 34, 15, isSel ? 700 : 600, isSel ? SNAP.text : SNAP.text2);
      if (!de) { text("No entry", x + 22, y + 76, 16, 400, SNAP.text3); return; }
      if (de.closed) { text("Closed", x + 22, y + 76, 18, 600, SNAP.text3); text("Bank holiday", x + 22, y + 102, 14, 400, SNAP.text3); return; }
      const ast = apptsStatus(de.appts, d), tot = totalOnDay(de), tst = totalStatus(tot, d);
      const future = d > todayISO();
      const ink = (st) => (st ? SNAP[st].ink : SNAP.text);
      if (ast) icon(ast, x + 22, y + 56, 20, ink(ast));
      const w = text(show(isNum(de.appts) ? de.appts : null), x + (ast ? 50 : 22), y + 76, 26, 700, ink(ast));
      text(future ? "appts (planned)" : "appts", x + (ast ? 56 : 28) + w, y + 76, 14, 400, SNAP.text3);
      if (tst) icon(tst, x + 22, y + 88, 16, ink(tst));
      text(`Total ${show(tot)}`, x + (tst ? 46 : 22), y + 102, 15, 600, ink(tst));
    });

    return c;
  }

  // ---------- Monthly recap for Teams ----------
  // the current month counts finished days only: today joins once the working day ends
  function recapFacts(ym) {
    const today = todayISO();
    const upTo = ym !== today.slice(0, 7) ? null : dayOver(today) ? today : stepWeekday(today, -1);
    const rows = openRows(monthRows(ym, upTo));
    const onTarget = (value, status) => {
      const counted = rows.filter((r) => isNum(value(r)));
      return { good: counted.filter((r) => status(value(r), r.iso) === "good").length, of: counted.length };
    };
    return {
      upTo,
      s: monthStats(ym, upTo),
      wk: weekdayAverages(ym, upTo),
      appts: onTarget((r) => r.e.appts, apptsStatus),
      ea: onTarget((r) => eaTotal(r.e), eaStatus),
      total: onTarget((r) => totalOnDay(r.e), totalStatus),
    };
  }
  const onTargetText = (n) => (n.of ? `${n.good} of ${n.of} days on target` : "No figures yet");
  const recapPeriod = (r) => (r.upTo ? `Figures to ${fmtShort(r.upTo)}` : "Whole month");
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  function drawRecap(ym) {
    const r = recapFacts(ym);
    const W = 1200, P = 48, GAP = 20, H = 720;
    const { c, ctx, text, rr, icon, pill } = snapCanvas(W, H);

    text(state.practice, P, P + 26, 26, 700, SNAP.text);
    text("Appointments – monthly recap", P, P + 56, 18, 400, SNAP.text2);
    text(monthName(ym), W - P, P + 26, 24, 650, SNAP.text, "right");
    text(recapPeriod(r), W - P, P + 56, 15, 400, SNAP.text3, "right");
    ctx.fillStyle = SNAP.line; ctx.fillRect(P, P + 80, W - 2 * P, 1);

    let y = P + 104;
    const bw = (W - 2 * P - 2 * GAP) / 3;
    [
      ["Average appts on the day", show(r.s.avgAppts), r.appts],
      ["Average EA total", show(r.s.avgEaTotal, 1), r.ea],
      ["Average total on the day", show(r.s.avgTotal), r.total],
    ].forEach(([label, value, n], i) => {
      const x = P + i * (bw + GAP);
      rr(x, y, bw, 192, 14, SNAP.panel);
      text(label, x + 24, y + 38, 17, 600, SNAP.text2);
      text(value, x + 24, y + 116, 66, 700, SNAP.text);
      pill(null, onTargetText(n), x + 24, y + 136);
    });

    y += 192 + GAP;
    const sessions = [r.s.gp, r.s.locum, r.s.anp].map((v) => show(v, 1)).join("  ·  ");
    const late = r.s.routineLate;
    [
      ["Klinik forms", show(r.s.klinik), null, "Month total"],
      ["Average sessions a day", sessions, null, "GP  ·  Locum  ·  ANP"],
      [`Routine date over ${routineSpan()}`, plural(late, "day"), late ? "critical" : "good", late ? "Past the limit" : "All within the limit"],
    ].forEach(([label, value, st, sub], i) => {
      const x = P + i * (bw + GAP);
      rr(x, y, bw, 132, 14, SNAP.panel);
      text(label, x + 24, y + 36, 17, 600, SNAP.text2);
      text(value, x + 24, y + 84, 36, 700, SNAP.text);
      if (st) { icon(st, x + 24, y + 98, 18, SNAP[st].ink); text(sub, x + 48, y + 113, 15, 600, SNAP[st].ink); }
      else text(sub, x + 24, y + 113, 15, 400, SNAP.text3);
    });

    y += 132 + 34;
    text("Average by weekday", P, y, 18, 650, SNAP.text);
    y += 14;
    const cw = (W - 2 * P) / 5;
    rr(P, y, W - 2 * P, 128, 14, SNAP.panel);
    const ink = (st) => (st ? SNAP[st].ink : SNAP.text);
    r.wk.forEach((w, i) => {
      const x = P + i * cw;
      if (i) { ctx.fillStyle = SNAP.line; ctx.fillRect(x, y + 16, 1, 96); }
      text(DAY_PLURAL[w.d], x + 22, y + 34, 15, 600, SNAP.text2);
      const ast = isNum(w.appts) ? (w.appts >= w.apptsTarget ? "good" : w.appts >= w.apptsTarget - T().amberBand ? "warning" : "critical") : null;
      const tst = isNum(w.total) ? (w.total >= w.totalTarget ? "good" : "warning") : null;
      if (ast) icon(ast, x + 22, y + 56, 20, ink(ast));
      const tw = text(show(w.appts), x + (ast ? 50 : 22), y + 76, 26, 700, ink(ast));
      text("appts", x + (ast ? 56 : 28) + tw, y + 76, 14, 400, SNAP.text3);
      if (tst) icon(tst, x + 22, y + 88, 16, ink(tst));
      text(`Total ${show(w.total)}`, x + (tst ? 46 : 22), y + 102, 15, 600, ink(tst));
    });
    return c;
  }

  function recapText(ym) {
    const r = recapFacts(ym);
    return [
      `${state.practice} – ${monthName(ym)} recap (${r.upTo ? `figures to ${fmtShort(r.upTo)}` : "whole month"})`,
      `Average appts on the day: ${show(r.s.avgAppts)} (${onTargetText(r.appts)})`,
      `Average EA total: ${show(r.s.avgEaTotal, 1)} (${onTargetText(r.ea)})`,
      `Average total on the day: ${show(r.s.avgTotal)} (${onTargetText(r.total)})`,
      `Klinik forms: ${show(r.s.klinik)}`,
      `Average sessions a day: GP ${show(r.s.gp, 1)}, Locum ${show(r.s.locum, 1)}, ANP ${show(r.s.anp, 1)}`,
      `Routine date over ${routineSpan()}: ${plural(r.s.routineLate, "day")}`,
    ].join("\n");
  }

  function openRecap(ym) {
    if (!recapFacts(ym).s.hasAny) { toast(`No figures yet for ${monthName(ym)}`); return; }
    openImageDialog({
      title: `Monthly recap for Teams – ${monthName(ym)}`,
      canvas: drawRecap(ym),
      name: `appointments-${SITE.id}-${ym}-recap.png`,
      alt: `Monthly recap for ${monthName(ym)}`,
      getText: () => recapText(ym),
    });
  }

  function snapshotText(iso) {
    const f = dayFacts(iso);
    const e = f.e;
    const v = (st, kind, t) => (st ? `target ${t} – ${STATUS_TEXT[kind][st].toLowerCase()}` : `target ${t}`);
    const n = (x) => show(isNum(x) ? x : null);
    let routine = "not entered";
    if (f.routineDate) routine = `${fmtShort(f.routineDate)} (${f.routineOver <= 0 ? `within ${routineSpan()}` : `${f.routineOver} days past ${routineSpan()}`})`;
    return [
      `${state.practice} – ${fmtLong(iso)}`,
      `Appts available on the day: ${show(f.appts)} (${v(f.aSt, "appts", apptsTarget(iso))})`,
      `EA total: ${show(f.ea)} (SDA ${n(e.sda)}, EA ${n(e.ea)}, Resp hub ${n(e.resp)}; ${v(f.eSt, "plain", eaTarget(iso))})`,
      `Total on the day: ${show(f.total)} (${v(f.tSt, "plain", totalTarget(iso))})`,
      `Klinik forms: ${n(e.klinik)} (month to date ${show(f.mtd)})`,
      `Sessions: GP ${n(e.gp)}, Locum ${n(e.locum)}, ANP ${n(e.anp)}`,
      `Next routine date: ${routine}`,
    ].join("\n");
  }

  function openSnapshot(iso) {
    openImageDialog({
      title: `Snapshot for Teams – ${fmtShort(iso)}`,
      canvas: drawSnapshot(iso),
      name: `appointments-${SITE.id}-${iso}.png`,
      alt: `End-of-day figures for ${fmtLong(iso)}`,
      getText: () => snapshotText(iso),
    });
  }

  function openImageDialog({ title, canvas, name, alt, getText }) {
    const url = canvas.toDataURL("image/png");
    openDialog({
      title,
      wide: true,
      html: `<p>Copy the image, then paste it into the Teams channel with <kbd>Ctrl</kbd> + <kbd>V</kbd>.</p>
        <div class="snapshot-preview"><img src="${url}" alt="${esc(alt)}"></div>
        <p class="small" id="snap-status" role="status"></p>`,
      actions: [
        { label: "Copy as text", id: "snap-text" },
        { spacer: true },
        { label: "Close", value: "" },
        { label: "Download PNG", id: "snap-download" },
        { label: "Copy image", id: "snap-copy", kind: "btn-primary" },
      ],
      onOpen: (dlg) => {
        const status = $("#snap-status", dlg);
        const say = (msg, st) => { status.innerHTML = `${statusIcon(st)} ${esc(msg)}`; status.className = "small " + (st ? "st-ink-" + st : ""); };
        $("#snap-copy", dlg).onclick = async () => {
          try {
            // hand the clipboard a promise straight away so the click still counts as the user's action
            const blob = new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
            await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
            say("Image copied – paste it into the Teams channel with Ctrl + V.", "good");
          } catch (err) {
            console.warn("Snapshot copy failed:", err);
            say("This browser wouldn't copy the image. Use Download PNG and attach the file in Teams instead.", "warning");
          }
        };
        $("#snap-download", dlg).onclick = () => canvas.toBlob((blob) => { download(name, blob); say(`Downloaded ${name}.`, "good"); }, "image/png");
        $("#snap-text", dlg).onclick = async () => {
          (await copyText(getText())) ? say("Figures copied as text – paste them into Teams.", "good") : say("Couldn't copy the text.", "warning");
        };
        $("#snap-copy", dlg).focus();
      },
    });
  }

  // ---------- Month sheet ----------
  const COLUMNS = [
    { f: "appts", label: "Appts available", sub: () => "on the day" },
    { f: "sda", label: "SDA", sub: () => `${sdaTarget()} a day` },
    { f: "ea", label: "EA", sub: () => `${T().eaPerDay} · Tue ${T().eaTue}` },
    { f: "resp", label: "Resp hub", sub: () => `${T().respHub} · winter` },
    { calc: "eaTotal", label: "EA total", sub: () => "SDA + EA + Resp hub" },
    { calc: "total", label: "Total on the day", sub: () => "appts + EA total" },
    { f: "gp", label: "GP", sub: () => "sessions" },
    { f: "locum", label: "Locum", sub: () => "sessions" },
    { f: "anp", label: "ANP", sub: () => "sessions" },
    { f: "routine", label: "Next routine date", sub: () => `within ${routineSpan()}`, date: true },
    { f: "klinik", label: "Klinik forms", sub: () => "end of day" },
    { f: "routineF2f", label: "Routine F2F", sub: () => "available that day · not in totals" },
    { f: "lastAt", label: "Last appt used", sub: () => "time GP appts ran out", time: true },
    { f: "klinikLast", label: "Klinik at last appt", sub: () => "cases by that time" },
  ];
  const INPUT_ORDER = COLUMNS.filter((c) => c.f).map((c) => c.f);
  const colOf = (key) => COLUMNS.find((c) => c.f === key || c.calc === key);

  function renderMonth(ym, focusIso) {
    currentMonth = ym;
    const view = document.getElementById("view");
    const ms = months();
    const i = ms.indexOf(ym);
    const today = todayISO();
    const rows = monthRows(ym);
    const hasToday = rows.some((r) => r.iso === today);

    const rowHtml = (r) => {
      const { iso, e } = r;
      const kind = e.closed ? "closed" : e.estimated ? "estimated" : "open";
      const cls = [iso === today ? "is-today" : "", dow(iso) === 1 ? "week-start" : "", iso > today ? "upcoming" : "", e.estimated ? "estimated" : ""].join(" ");
      const kindSel = `<td><select class="row-kind" data-date="${iso}" data-kind="${kind}" aria-label="Row type for ${esc(fmtShort(iso))}">
          <option value="open"${kind === "open" ? " selected" : ""}>Open</option>
          <option value="estimated"${kind === "estimated" ? " selected" : ""}>Estimated</option>
          <option value="closed"${kind === "closed" ? " selected" : ""}>Closed</option>
        </select></td>`;
      const head = `<td class="col-day">${DAY[dow(iso)]}</td><td class="col-date">${esc(fmt(iso, { day: "numeric", month: "short" }))}${iso === today ? '<span class="tag tag-today">Today</span>' : ""}${e.estimated ? '<span class="tag tag-est" title="Estimated from the rota">est.</span>' : ""}</td>`;
      if (e.closed) {
        return `<tr class="${cls}" data-date="${iso}">${head}
          <td class="closed-cell" colspan="${COLUMNS.length}"><button type="button" data-closed="${iso}" aria-label="Closed: ${esc(e.closed)}. Change reason">${esc(e.closed)}</button></td>${kindSel}</tr>`;
      }
      const cells = COLUMNS.map((c) => {
        if (c.calc) return `<td class="calc" data-calc="${c.calc}"></td>`;
        const v = e[c.f];
        const pick = c.date || c.time;
        const val = pick ? v || "" : isNum(v) ? v : "";
        return `<td data-cell="${c.f}"><input class="cell-input ${c.f}${pick && !val ? " is-empty" : ""}" ${c.date ? 'type="date"' : c.time ? 'type="time"' : 'type="text" inputmode="numeric" autocomplete="off"'}
          data-date="${iso}" data-field="${c.f}" value="${esc(val)}" aria-label="${esc(c.label)} ${esc(fmtShort(iso))}"><span class="cell-mark"></span></td>`;
      }).join("");
      return `<tr class="${cls}" data-date="${iso}">${head}${cells}${kindSel}</tr>`;
    };

    const legend = `<div class="legend">
        <span class="st-ink-good">${ICON.good}On target</span>
        <span class="st-ink-warning">${ICON.warning}Just below / below target</span>
        <span class="st-ink-critical">${ICON.critical}Appts more than ${T().amberBand} below · routine date over ${routineSpan()}</span>
        <span><span class="tag tag-est" style="margin:0">est.</span> estimated (rota)</span>
        <span>Lighter rows: upcoming days</span>
      </div>`;

    view.innerHTML = `
      <div class="page-head">
        <div>
          <h1>${esc(monthName(ym))}</h1>
          <p class="muted">Weekdays only · grey columns work themselves out · targets: appts Mon ${T().apptsMon}+, others ${T().apptsOther}+ · total Mon ${T().totalMon}+, others ${T().totalOther}+</p>
        </div>
        <div class="controls">
          <button class="btn btn-icon" id="prev-month" aria-label="Previous month"${i > 0 ? "" : " disabled"}>${ICON.left}</button>
          <select class="field" id="month-pick" aria-label="Month">
            ${ms.map((m) => `<option value="${m}"${m === ym ? " selected" : ""}>${esc(monthName(m))}</option>`).join("")}
          </select>
          <button class="btn btn-icon" id="next-month" aria-label="Next month"${i < ms.length - 1 ? "" : " disabled"}>${ICON.right}</button>
          ${hasToday ? '<button class="btn" id="jump-today">Jump to today</button>' : ""}
          <button class="btn" id="csv-month">Export CSV</button>
          ${ym <= today.slice(0, 7) ? `<button class="btn btn-primary" id="recap-month">${ICON.camera}Monthly recap</button>` : ""}
        </div>
      </div>

      <div id="month-strip"></div>

      <section class="section" style="margin-top:16px">
        <div class="card">
          <div class="sheet-toolbar">${legend}</div>
          <div class="table-wrap" id="table-wrap">
            <table class="sheet" id="sheet">
              <thead><tr>
                <th class="col-day">Day</th><th class="col-date">Date</th>
                ${COLUMNS.map((c) => `<th class="${c.calc ? "calc" : ""}" scope="col">${c.label}<small>${esc(c.sub())}</small></th>`).join("")}
                <th><span class="sr-only">Row type</span></th>
              </tr></thead>
              <tbody>${rows.map(rowHtml).join("")}</tbody>
              <tfoot><tr id="sheet-foot"></tr></tfoot>
            </table>
          </div>
          <div class="sheet-tips">
            <span><kbd>Enter</kbd> / <kbd>↓</kbd> next row · <kbd>Shift</kbd>+<kbd>Enter</kbd> / <kbd>↑</kbd> row above</span>
            <span><kbd>←</kbd> <kbd>→</kbd> at the edge of a cell move across</span>
            <span><kbd>Esc</kbd> puts back the cell's old value</span>
            <span>Paste a column or block straight from Excel or EMIS</span>
          </div>
        </div>
        <div class="note">
          <label class="small muted" for="month-note">Notes for ${esc(monthName(ym))}</label>
          <textarea class="field" id="month-note" placeholder="e.g. where figures came from, anything unusual this month">${esc(state.notes[ym] || "")}</textarea>
        </div>
      </section>

      <section class="section">
        <h2>Charts</h2>
        <div class="grid grid-charts" id="charts"></div>
      </section>

      <section class="section">
        <h2>Weekday averages <span class="muted small" style="font-weight:500">whole month, like the workbook</span></h2>
        <div class="card"><div class="table-wrap" style="max-height:none" id="weekday-table"></div></div>
      </section>
    `;

    $("#month-pick").onchange = (ev) => (location.hash = "#/month/" + ev.target.value);
    $("#prev-month").onclick = () => (location.hash = "#/month/" + ms[i - 1]);
    $("#next-month").onclick = () => (location.hash = "#/month/" + ms[i + 1]);
    if ($("#jump-today")) $("#jump-today").onclick = () => focusRow(today);
    if ($("#recap-month")) $("#recap-month").onclick = () => openRecap(ym);
    $("#csv-month").onclick = () =>download(`appointments-${SITE.id}-${ym}.csv`, new Blob([toCSV(rows.map((r) => r.iso))], { type: "text/csv" }));
    $("#month-note").oninput = (ev) => {
      if (ev.target.value.trim()) state.notes[ym] = ev.target.value; else delete state.notes[ym];
      commit();
    };

    wireSheet(ym);
    rows.forEach((r) => refreshRow(r.iso));
    refreshMonth(ym);
    if (focusIso) setTimeout(() => focusRow(focusIso), 0);
  }

  function focusRow(iso) {
    const row = document.querySelector(`#sheet tr[data-date="${iso}"]`);
    if (!row) return;
    const wrap = $("#table-wrap");
    // bring the sheet to the top of the window, then scroll inside it to the row
    window.scrollTo(0, wrap.getBoundingClientRect().top + window.scrollY - 70);
    wrap.scrollTop = Math.max(0, row.offsetTop - wrap.clientHeight / 2);
    wrap.scrollLeft = 0;
    const inp = row.querySelector("input, button");
    if (inp) inp.focus({ preventScroll: true });
  }

  // parse one typed value; returns true when stored
  function applyValue(input) {
    const iso = input.dataset.date, f = input.dataset.field;
    const e = state.days[iso] || (state.days[iso] = {});
    const v = input.value.trim();
    if (f === "routine") {
      if (v) e.routine = v; else delete e.routine;
      if (state.live[iso]) delete state.live[iso].routineAuto; // typed by hand now, not from a report
      input.classList.toggle("is-empty", !v);
    } else if (f === "lastAt") {
      if (isTime(v)) e.lastAt = v; else if (v === "") delete e.lastAt; else return false;
      if (state.live[iso]) delete state.live[iso].lastAuto; // typed by hand now, so the Live count leaves it alone
      input.classList.toggle("is-empty", !v);
    } else if (v === "") {
      delete e[f];
    } else if (/^\d+$/.test(v)) {
      e[f] = Number(v);
    } else {
      return false;
    }
    commit();
    return true;
  }

  function storedText(input) {
    const e = state.days[input.dataset.date] || {};
    const v = e[input.dataset.field];
    return v === undefined || v === null ? "" : String(v);
  }

  function wireSheet(ym) {
    const sheet = $("#sheet");

    sheet.addEventListener("focusin", (ev) => {
      const t = ev.target;
      if (t.dataset.field) { t.dataset.orig = storedText(t); if (t.type === "text") t.select(); }
    });

    sheet.addEventListener("input", (ev) => {
      const t = ev.target;
      if (!t.dataset.field) return;
      if (applyValue(t)) {
        t.removeAttribute("aria-invalid"); hideHint();
        refreshRow(t.dataset.date); refreshMonth(ym);
      } else {
        t.setAttribute("aria-invalid", "true");
        showHint(t, "Whole numbers only – this hasn't been saved. Esc puts back the old value.");
      }
    });

    sheet.addEventListener("focusout", (ev) => {
      const t = ev.target;
      if (t.dataset.field && t.getAttribute("aria-invalid") === "true") {
        t.value = storedText(t); t.removeAttribute("aria-invalid"); hideHint();
        toast("That cell wasn't a whole number, so the old value was kept");
      }
    });

    sheet.addEventListener("change", async (ev) => {
      const t = ev.target;
      if (!t.classList.contains("row-kind")) return;
      const iso = t.dataset.date;
      let e = state.days[iso] || (state.days[iso] = {});
      if (t.value === "closed") {
        const reason = await askClosedReason(iso, e.closed || "Bank holiday");
        if (reason === null) { t.value = e.estimated ? "estimated" : "open"; return; }
        e = state.days[iso] || (state.days[iso] = {}); // shared figures may have arrived meanwhile
        e.closed = reason;
        delete e.estimated;
      } else {
        delete e.closed;
        if (t.value === "estimated") e.estimated = true; else delete e.estimated;
      }
      commit();
      renderMonth(ym, iso);
    });

    sheet.addEventListener("click", async (ev) => {
      const b = ev.target.closest("[data-closed]");
      if (!b) return;
      const iso = b.dataset.closed;
      const reason = await askClosedReason(iso, state.days[iso].closed);
      if (reason === null) return;
      state.days[iso].closed = reason;
      commit();
      renderMonth(ym, iso);
    });

    sheet.addEventListener("keydown", (ev) => {
      const t = ev.target;
      if (!t.dataset.field) return;
      if (ev.key === "Escape") {
        ev.preventDefault();
        t.value = t.dataset.orig || "";
        t.removeAttribute("aria-invalid"); hideHint();
        if (t.value !== storedText(t)) { applyValue(t); refreshRow(t.dataset.date); refreshMonth(ym); }
        if (t.type === "text") t.select();
        return;
      }
      const isDate = t.type !== "text"; // date and time boxes use the arrow keys themselves
      let dRow = 0, dCol = 0;
      if (ev.key === "Enter") dRow = ev.shiftKey ? -1 : 1;
      else if (!isDate && ev.key === "ArrowDown") dRow = 1;
      else if (!isDate && ev.key === "ArrowUp") dRow = -1;
      else if (!isDate && ev.key === "ArrowLeft" && t.selectionStart === 0 && t.selectionEnd === 0) dCol = -1;
      else if (!isDate && ev.key === "ArrowRight" && t.selectionStart === t.value.length) dCol = 1;
      else return;
      ev.preventDefault();
      moveFocus(t, dRow, dCol);
    });

    sheet.addEventListener("paste", (ev) => {
      const t = ev.target;
      if (!t.dataset.field) return;
      const text = (ev.clipboardData || window.clipboardData).getData("text");
      if (!/[\t\n]/.test(text.trim())) return; // a single value: let the cell take it
      ev.preventDefault();
      pasteBlock(t, text, ym);
    });
  }

  function moveFocus(from, dRow, dCol) {
    const trs = $$("#sheet tbody tr").filter((tr) => tr.querySelector("input[data-field]"));
    let r = trs.indexOf(from.closest("tr"));
    let c = INPUT_ORDER.indexOf(from.dataset.field);
    if (dRow) r += dRow; else c += dCol;
    if (r < 0 || r >= trs.length || c < 0 || c >= INPUT_ORDER.length) return;
    const next = trs[r].querySelector(`input[data-field="${INPUT_ORDER[c]}"]`);
    if (next) next.focus();
  }

  function pasteBlock(start, text, ym) {
    const lines = text.replace(/\r/g, "").replace(/\n+$/, "").split("\n").map((l) => l.split("\t"));
    const rowIsos = openRows(monthRows(ym)).map((r) => r.iso);
    const r0 = rowIsos.indexOf(start.dataset.date), c0 = INPUT_ORDER.indexOf(start.dataset.field);
    checkpoint();
    let n = 0, skipped = 0;
    lines.forEach((cells, r) => {
      const iso = rowIsos[r0 + r];
      if (!iso) { skipped += cells.length; return; }
      cells.forEach((raw, c) => {
        const f = INPUT_ORDER[c0 + c];
        const v = raw.trim().replace(/,/g, "");
        if (!f || v === "") return;
        const e = state.days[iso] || (state.days[iso] = {});
        if (f === "routine") {
          const d = parseDateText(v);
          if (d) { e.routine = d; n++; if (state.live[iso]) delete state.live[iso].routineAuto; } else skipped++;
        } else if (f === "lastAt") {
          const m = /^(\d{1,2})[:.](\d{2})(?::\d{2})?$/.exec(v);
          const t = m ? `${pad(Number(m[1]))}:${m[2]}` : "";
          if (isTime(t)) { e.lastAt = t; n++; if (state.live[iso]) delete state.live[iso].lastAuto; } else skipped++;
        } else if (/^\d+$/.test(v)) { e[f] = Number(v); n++; } else skipped++;
      });
    });
    if (!n) { toast("Nothing in the pasted text looked like figures"); return; }
    commit();
    renderMonth(ym);
    focusRow(start.dataset.date);
    offerUndo(`Pasted ${n} figure${n === 1 ? "" : "s"}${skipped ? ` · ${skipped} skipped (not whole numbers or past the month)` : ""}`);
  }

  function askClosedReason(iso, current) {
    return openDialog({
      title: `Practice closed – ${fmtShort(iso)}`,
      html: `<label for="closed-reason" class="small muted">Reason (shown in the sheet)</label>
        <input class="field" id="closed-reason" value="${esc(current || "")}" placeholder="e.g. Bank holiday – Easter Monday">`,
      actions: [{ label: "Cancel", value: "" }, { label: "Save", value: "ok", kind: "btn-primary" }],
      onOpen: (dlg) => { const i = $("#closed-reason", dlg); i.focus(); i.select(); },
    }).then((v) => (v === "ok" ? ($("#closed-reason").value.trim() || "Closed") : null));
  }

  function refreshRow(iso) {
    const tr = document.querySelector(`#sheet tr[data-date="${iso}"]`);
    if (!tr) return;
    const e = state.days[iso] || {};
    if (e.closed) return;
    const setCell = (td, key, label) => {
      const s = fieldStatus(key, e, iso);
      td.classList.remove("st-good", "st-warning", "st-critical");
      if (s.st) td.classList.add("st-" + s.st);
      const desc = s.st ? `${s.text}${s.target !== null && s.target !== undefined ? ` (target ${s.target})` : ""}` : "";
      td.title = desc;
      const mark = td.querySelector(".cell-mark");
      if (mark) mark.innerHTML = statusIcon(s.st);
      const inp = td.querySelector("input");
      if (inp) inp.setAttribute("aria-label", `${label} ${fmtShort(iso)}${desc ? ", " + desc : ""}`);
      return desc;
    };
    INPUT_ORDER.forEach((f) => {
      const td = tr.querySelector(`[data-cell="${f}"]`);
      if (td) setCell(td, f, colOf(f).label);
    });
    [["eaTotal", eaTotal(e)], ["total", totalOnDay(e)]].forEach(([key, v]) => {
      const td = tr.querySelector(`[data-calc="${key}"]`);
      td.innerHTML = `${v === null ? "" : v}<span class="sr-only"></span><span class="cell-mark"></span>`;
      const desc = setCell(td, key, colOf(key).label);
      td.querySelector(".sr-only").textContent = desc ? `, ${desc}` : "";
    });
  }

  function refreshMonth(ym) {
    $("#month-strip").innerHTML = stripHtml(ym);
    const s = monthStats(ym);
    $("#sheet-foot").innerHTML = `
      <td class="col-day">Month</td><td class="col-date">summary</td>
      <td>${show(s.avgAppts)}</td><td>${show(s.avgSda, 1)}</td><td>${show(s.avgEa, 1)}</td><td>${show(s.avgResp, 1)}</td>
      <td>${show(s.avgEaTotal, 1)}</td><td>${show(s.avgTotal)}</td>
      <td>${show(s.gp, 1)}</td><td>${show(s.locum, 1)}</td><td>${show(s.anp, 1)}</td>
      <td></td><td>${show(s.klinik)}</td><td>${show(s.routineF2f)}</td>
      <td title="Average time">${s.avgLastAt || "–"}</td><td title="Average">${show(s.avgKlinikLast)}</td><td></td>`;

    const wk = weekdayAverages(ym);
    const line = (label, key, dp, cls) => `<tr class="${cls || ""}"><td>${label}</td>${wk.map((w) => `<td>${show(w[key], dp)}</td>`).join("")}</tr>`;
    const statusLine = (label, key, fn, kind) => `<tr><td>${label}</td>${wk.map((w) => {
      if (!isNum(w[key])) return "<td>–</td>";
      const st = fn(w);
      return `<td>${statusPill(st, String(w[key]))}<span class="sr-only"> ${STATUS_TEXT[kind][st]}</span></td>`;
    }).join("")}</tr>`;
    $("#weekday-table").innerHTML = `
      <table class="plain">
        <thead><tr><th scope="col"></th>${wk.map((w) => `<th scope="col">${DAY[w.d]}</th>`).join("")}</tr></thead>
        <tbody>
          ${line("Target (appts)", "apptsTarget", 0, "target-row")}
          ${statusLine("Appts on the day", "appts", (w) => (w.appts >= w.apptsTarget ? "good" : w.appts >= w.apptsTarget - T().amberBand ? "warning" : "critical"), "appts")}
          ${line("Target (total)", "totalTarget", 0, "target-row")}
          ${statusLine("Total on the day", "total", (w) => (w.total >= w.totalTarget ? "good" : "warning"), "plain")}
          ${line("Klinik forms", "klinik", 0)}
          ${line("GP sessions", "gp", 1)}
          ${line("Locum sessions", "locum", 1)}
          ${line("ANP sessions", "anp", 1)}
        </tbody>
      </table>`;

    renderCharts(ym);
  }

  // ---------- charts (hand-built SVG bar charts) ----------
  const STATUS_COLOR = { good: "var(--good)", warning: "var(--warning)", critical: "var(--critical)" };

  // whole-number axis: a 1/2/5 step (2.5 once steps reach tens) and a top that covers the data
  function axis(max) {
    if (max <= 0) return { top: 4, step: 1 };
    const raw = max / 4;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const steps = p >= 10 ? [1, 2, 2.5, 5, 10] : [1, 2, 5, 10];
    const step = Math.max(1, steps.find((s) => raw <= s * p) * p);
    return { top: Math.ceil(max / step) * step, step };
  }

  function barPath(x, y, w, h, r) {
    if (h <= 0) return "";
    r = Math.min(r, h, w / 2);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  }

  function barChart(opts) {
    const W = opts.W || 560, H = opts.H || 250, m = { l: 38, r: 8, t: 12, b: 26 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const rows = opts.rows;
    const today = todayISO();
    const totals = rows.map((r) => opts.series.reduce((a, s) => a + (opts.value(r, s.key) || 0), 0));
    const hasData = rows.some((r) => opts.series.some((s) => isNum(opts.value(r, s.key))));
    if (!hasData) {
      return `<div class="card chart-card"><h3>${opts.title}</h3><div class="chart-sub">${opts.sub}</div><div class="empty-chart">No figures entered yet – the chart fills in as you type</div></div>`;
    }
    const targets = rows.map((r) => (opts.target && !r.closed ? opts.target(r) : null));
    const { top, step } = axis(Math.max(...totals, ...targets.filter(isNum)));
    const y = (v) => m.t + ih - (v / top) * ih;
    const band = iw / rows.length;
    const bw = Math.min(30, band * 0.7);
    const ticks = [];
    for (let t = 0; t <= top; t += step) ticks.push(t);

    let svgOut = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.title)} – values in the table below">`;
    svgOut += `<g class="axis">${ticks.map((t) => `<line class="gridline" x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}"/><text x="${m.l - 6}" y="${y(t) + 4}" text-anchor="end">${t}</text>`).join("")}</g>`;

    const everyOther = band < 20;
    rows.forEach((r, i) => {
      const cx = m.l + band * i + band / 2;
      const x0 = cx - bw / 2;
      const future = r.iso > today;
      const picked = r.iso === opts.highlight;
      if (picked) svgOut += `<rect class="picked-band" x="${m.l + band * i + 1}" y="${m.t}" width="${band - 2}" height="${ih}" rx="4"/>`;
      let cum = 0;
      const segs = opts.series.map((s) => ({ s, v: opts.value(r, s.key) })).filter((o) => isNum(o.v) && o.v > 0);
      svgOut += `<g${future ? ' opacity="0.6"' : ""}>`;
      segs.forEach((o, si) => {
        const topY = y(cum + o.v), bottom = y(cum);
        const gap = si > 0 ? 2 : 0; // 2px surface gap between stacked segments
        const h = bottom - topY - gap;
        const color = opts.color ? opts.color(r) : o.s.color;
        svgOut += si === segs.length - 1
          ? `<path d="${barPath(x0, topY, bw, h, 4)}" fill="${color}"/>`
          : `<rect x="${x0}" y="${topY}" width="${bw}" height="${Math.max(0, h)}" fill="${color}"/>`;
        cum += o.v;
      });
      svgOut += "</g>";
      if (r.closed) {
        svgOut += `<text class="closed-label" transform="translate(${cx + 3},${y(0) - 6}) rotate(-90)">Closed</text>`;
      }
      if (isNum(targets[i])) {
        svgOut += `<line class="target-tick" x1="${cx - band * 0.42}" x2="${cx + band * 0.42}" y1="${y(targets[i])}" y2="${y(targets[i])}"/>`;
      }
      if (!everyOther || i % 2 === 0 || picked) {
        svgOut += `<text class="${picked ? "picked-label" : "day-label"}" x="${cx}" y="${H - 7}" text-anchor="middle" font-weight="${picked || dow(r.iso) === 1 ? 700 : 400}">${parse(r.iso).getUTCDate()}</text>`;
      }
      svgOut += `<rect class="hit" data-i="${i}" x="${m.l + band * i}" y="${m.t}" width="${band}" height="${ih}"/>`;
      svgOut += `<rect class="hover-band" data-band="${i}" x="${m.l + band * i}" y="${m.t}" width="${band}" height="${ih}"/>`;
    });
    svgOut += `<line class="baseline" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/></svg>`;

    const table = `<table class="sr-only"><caption>${esc(opts.title)}</caption><thead><tr><th>Date</th>${opts.series.map((s) => `<th>${esc(s.label || opts.title)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) =>
      `<tr><td>${esc(fmtShort(r.iso))}</td>${r.closed ? `<td colspan="${opts.series.length}">Closed</td>` : opts.series.map((s) => `<td>${show(isNum(opts.value(r, s.key)) ? opts.value(r, s.key) : null)}${opts.statusText ? " " + opts.statusText(r) : ""}</td>`).join("")}</tr>`).join("")}</tbody></table>`;

    return `<div class="card chart-card${opts.big ? " chart-big" : ""}" data-chart="${esc(opts.id)}">
      <h3>${opts.title}</h3><div class="chart-sub">${opts.sub}</div>
      <div class="chart">${svgOut}${table}</div>
      <div class="chart-legend">${opts.legend || ""}<span><span class="sw faded"></span>Upcoming days</span></div>
    </div>`;
  }

  function renderCharts(ym, host, view) {
    host = host || $("#charts");
    view = view || {};
    const rows = monthRows(ym).map((r) => ({ iso: r.iso, e: r.e, closed: !!r.e.closed }));
    const statusLegend = (three) => `
      <span class="st-ink-good">${ICON.good}On target</span>
      <span class="st-ink-warning">${ICON.warning}${three ? "Just below" : "Below target"}</span>
      ${three ? `<span class="st-ink-critical">${ICON.critical}Well below</span>` : ""}
      <span><span class="tick"></span>Target</span>`;
    const tipHead = (r) => `<b>${esc(fmtShort(r.iso))}</b>${r.iso > todayISO() ? " · upcoming" : ""}${r.closed ? `<div>${esc(r.e.closed)}</div>` : ""}`;
    const tipRow = (label, v) => `<div class="tt-row"><span>${label}</span><b>${show(isNum(v) ? v : null)}</b></div>`;

    const charts = [
      {
        id: "appts", title: "Appts available on the day", sub: `${monthName(ym)} · bold dates are Mondays`,
        rows, series: [{ key: "appts", label: "Appts" }], value: (r) => (r.closed ? null : r.e.appts),
        target: (r) => apptsTarget(r.iso), color: (r) => STATUS_COLOR[apptsStatus(r.e.appts, r.iso)],
        statusText: (r) => { const st = apptsStatus(r.e.appts, r.iso); return st ? STATUS_TEXT.appts[st] : ""; },
        tooltip: (r) => tipHead(r) + (r.closed ? "" : tipRow("Appts", r.e.appts) + tipRow("Target", apptsTarget(r.iso)) + (apptsStatus(r.e.appts, r.iso) ? `<div>${STATUS_TEXT.appts[apptsStatus(r.e.appts, r.iso)]}</div>` : "")),
        legend: statusLegend(true),
      },
      {
        id: "total", title: "Total on the day", sub: "Appts on the day + EA total",
        rows, series: [{ key: "total", label: "Total" }], value: (r) => (r.closed ? null : totalOnDay(r.e)),
        target: (r) => totalTarget(r.iso), color: (r) => STATUS_COLOR[totalStatus(totalOnDay(r.e), r.iso)],
        statusText: (r) => { const st = totalStatus(totalOnDay(r.e), r.iso); return st ? STATUS_TEXT.plain[st] : ""; },
        tooltip: (r) => tipHead(r) + (r.closed ? "" : tipRow("Appts", r.e.appts) + tipRow("EA total", eaTotal(r.e)) + tipRow("Total", totalOnDay(r.e)) + tipRow("Target", totalTarget(r.iso))),
        legend: statusLegend(false),
      },
      {
        id: "sessions", title: "Sessions: GP, locum and ANP", sub: "Stacked per day",
        rows, series: [
          { key: "gp", label: "GP", color: "var(--series-1)" },
          { key: "locum", label: "Locum", color: "var(--series-2)" },
          { key: "anp", label: "ANP", color: "var(--series-3)" },
        ], value: (r, k) => (r.closed ? null : r.e[k]),
        tooltip: (r) => tipHead(r) + (r.closed ? "" : tipRow("GP", r.e.gp) + tipRow("Locum", r.e.locum) + tipRow("ANP", r.e.anp)),
        legend: `<span><span class="sw" style="background:var(--series-1)"></span>GP</span><span><span class="sw" style="background:var(--series-2)"></span>Locum</span><span><span class="sw" style="background:var(--series-3)"></span>ANP</span>`,
      },
      {
        id: "klinik", title: "Klinik forms submitted", sub: "End of day",
        rows, series: [{ key: "klinik", label: "Klinik forms", color: "var(--series-1)" }], value: (r) => (r.closed ? null : r.e.klinik),
        tooltip: (r) => tipHead(r) + (r.closed ? "" : tipRow("Klinik forms", r.e.klinik)),
      },
    ];

    // the two target charts lead; on the Daily summary they run wider and taller with the day picked out
    charts.forEach((c, i) => Object.assign(c, { highlight: view.highlight, big: i < 2 }, i < 2 ? { W: view.W || 600, H: view.H || 280 } : { W: view.W || 600, H: 240 }));
    if (view.highlight) charts.slice(0, 2).forEach((c) => (c.sub += ` · ${fmtShort(view.highlight)} picked out`));
    host.innerHTML = charts.map(barChart).join("");
    charts.forEach((c) => {
      const card = host.querySelector(`[data-chart="${c.id}"]`);
      if (!card) return;
      $$(".hit", card).forEach((hit) => {
        const row = c.rows[+hit.dataset.i];
        const bandEl = card.querySelector(`[data-band="${hit.dataset.i}"]`);
        hit.addEventListener("mouseenter", (ev) => { bandEl.classList.add("on"); showTip(c.tooltip(row), ev); });
        hit.addEventListener("mousemove", moveTip);
        hit.addEventListener("mouseleave", () => { bandEl.classList.remove("on"); hideTip(); });
      });
    });
  }

  // ---------- Targets ----------
  function renderTargets() {
    const view = document.getElementById("view");
    view.innerHTML = `
      <div class="page-head">
        <div>
          <h1>Targets</h1>
          <p class="muted">Used by the colours, summaries, the daily summary and the Teams snapshot. Change a number here and every page updates.</p>
        </div>
      </div>
      <div class="two-col">
        <div class="card card-pad">
          ${TARGET_FIELDS.map(([k, label, h]) => `
            <div class="form-row">
              <label for="t-${k}">${esc(label)}${h ? `<span class="hint">${esc(h)}</span>` : ""}</label>
              <input class="field num" id="t-${k}" data-target="${k}" type="text" inputmode="numeric" value="${esc(T()[k])}" aria-describedby="err-${k}">
              <div class="err" id="err-${k}" hidden>Enter a whole number, 0 or more – not saved.</div>
            </div>`).join("")}
        </div>
        <div class="card card-pad">
          <h2 style="margin-bottom:6px">Worked out from the targets</h2>
          <div id="derived"></div>
          <div class="callout">${ICON.info}<span>These targets are for ${esc(SITE.name)} only. Changing one recolours every month here, including past ones – the same as editing the workbook's Targets tab.</span></div>
          <div style="margin-top:14px">
            <button class="btn" id="reset-targets">Restore the default targets</button>
          </div>
        </div>
      </div>`;

    const derived = () => {
      const t = T();
      $("#derived").innerHTML = [
        ["SDA total per day", sdaTarget()],
        ["EA total per day (SDA + EA + Resp hub)", sdaTarget() + t.eaPerDay + t.respHub],
        ["EA total on Tuesdays", sdaTarget() + t.eaTue + t.respHub],
        ["Appts turn amber from (Mon / other days)", `${t.apptsMon - t.amberBand} / ${t.apptsOther - t.amberBand}`],
      ].map(([l, v]) => `<div class="form-row derived"><span>${l}</span><output>${v}</output></div>`).join("");
    };
    derived();

    // what the targets were when someone started changing one, to carry the change to upcoming days
    let before = null;
    view.onchange = (ev) => {
      const k = ev.target.dataset.target;
      if (!k) return;
      if (ev.target.getAttribute("aria-invalid") === "true") {
        // left on something that isn't a number: put the saved target back
        ev.target.value = T()[k]; ev.target.removeAttribute("aria-invalid"); $("#err-" + k).hidden = true;
      }
      if (!before) return;
      const label = (TARGET_FIELDS.find(([key]) => key === k) || [])[1];
      const moved = carryTargets(before, state.targets);
      before = null;
      if (moved) {
        commit();
        offerUndo(`${label}: ${moved} upcoming day${moved === 1 ? "" : "s"} on the old figure now use the new one, Live count included`);
      }
    };
    view.oninput = (ev) => {
      const k = ev.target.dataset.target;
      if (!k) return;
      const v = ev.target.value.trim();
      const err = $("#err-" + k);
      if (!/^\d+$/.test(v)) { ev.target.setAttribute("aria-invalid", "true"); err.hidden = false; return; }
      ev.target.removeAttribute("aria-invalid"); err.hidden = true;
      if (!before) { before = clone(state.targets); checkpoint(); }
      state.targets[k] = Number(v);
      commit();
      derived();
    };
    $("#reset-targets").onclick = async () => {
      if (!(await confirmDialog("Restore the default targets?", `<p>Every target for ${esc(SITE.name)} goes back to its default. You can undo straight after.</p>`, "Restore targets"))) return;
      checkpoint();
      const old = clone(state.targets);
      state.targets = clone(DEFAULT_TARGETS);
      const moved = carryTargets(old, state.targets);
      commit();
      renderTargets();
      offerUndo(moved ? `Targets restored, and ${moved} upcoming day${moved === 1 ? "" : "s"} updated to match` : "Targets restored");
    };
  }

  // A day's SDA, EA and Resp hub figures start as copies of the targets. When a target changes,
  // days from today on that still hold the old figure take the new one, so the Months sheet and
  // the Live count follow. Past days keep their history, and a day set to something else is left alone.
  function carryTargets(old, now) {
    const plan = (t, iso) => ({ sda: t.sdaF2F + t.sda48, ea: dow(iso) === 2 ? t.eaTue : t.eaPerDay, resp: t.respHub });
    let moved = 0;
    Object.keys(state.days).filter((iso) => iso >= todayISO()).forEach((iso) => {
      const e = state.days[iso];
      if (!e || e.closed) return;
      const was = plan(old, iso), next = plan(now, iso);
      let changed = false;
      ["sda", "ea", "resp"].forEach((f) => {
        if (was[f] !== next[f] && e[f] === was[f]) { e[f] = next[f]; changed = true; }
      });
      if (changed) moved++;
    });
    return moved;
  }

  // ---------- Data ----------
  function toCSV(isos) {
    const head = ["Date", "Day", "Appts on the day", "SDA", "EA", "Resp hub", "EA total", "Total on the day", "GP sessions", "Locum sessions", "ANP sessions", "Next routine date", "Klinik forms", "Note", "Routine F2F", "Last appt used", "Klinik at last appt"];
    const q = (v) => (v === null || v === undefined ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);
    const lines = isos.map((iso) => {
      const e = state.days[iso] || {};
      if (e.closed) return [iso, DAY[dow(iso)], "", "", "", "", "", "", "", "", "", "", "", e.closed].map(q).join(",");
      return [iso, DAY[dow(iso)], e.appts, e.sda, e.ea, e.resp, eaTotal(e), totalOnDay(e), e.gp, e.locum, e.anp, e.routine, e.klinik, e.estimated ? "Estimated" : "", e.routineF2f, e.lastAt, e.klinikLast].map(q).join(",");
    });
    return [head.join(",")].concat(lines).join("\r\n");
  }

  const describe = (s) => {
    const ms = [...new Set(Object.keys(s.days).map((d) => d.slice(0, 7)))].sort();
    return `${Object.keys(s.days).length} days across ${ms.length} month${ms.length === 1 ? "" : "s"}${ms.length ? ` (${monthName(ms[0])} – ${monthName(ms[ms.length - 1])})` : ""}`;
  };
  const monthHasFigures = (ym) => weekdaysOfMonth(ym).some((iso) => { const e = state.days[iso]; return e && (e.closed || INT_FIELDS.some((f) => isNum(e[f])) || e.routine); });

  // Puts a report's daily numbers into this site. The export covers appts only, so SDA, EA and the
  // rest stay as they are. Real figures replace rota estimates; closed days are left closed.
  async function importAppointmentBook(file) {
    let book;
    try {
      book = window.readAppointmentBook(await file.arrayBuffer());
    } catch (e) {
      await openDialog({ title: "That file couldn't be imported", html: `<p>${esc(file.name)}: ${esc(e.message)} Nothing was changed.</p>`, actions: [{ label: "OK", value: "", kind: "btn-primary" }] });
      return;
    }
    // Reports get imported at the start and end of each day, so what a figure means depends on its date:
    // days already gone keep what they have, the report's own day sets its starting figure once and
    // after that updates what's left, and days still to come always take the newest numbers.
    const runDay = book.runDate || todayISO();
    const changes = [], skipped = [];
    let keptPast = 0, runNote = null;
    book.days.forEach(({ iso, onDay, routine }) => {
      const e = state.days[iso] || {};
      if (e.closed) { skipped.push(iso); return; }
      const placeholder = !!e.estimated;
      if (iso < runDay) {
        const setAppts = onDay !== null && (!isNum(e.appts) || placeholder);
        const setRoutine = routine !== null && (!isNum(e.routineF2f) || placeholder);
        if (setAppts || setRoutine) changes.push({ iso, kind: "fill", onDay: setAppts ? onDay : null, routine: setRoutine ? routine : null });
        else if ((onDay !== null && onDay !== e.appts) || (routine !== null && routine !== e.routineF2f)) keptPast++;
        return;
      }
      const rec = state.live[iso];
      const usedRoutine = rec && rec.routineF2f;
      const rou = routine !== null && (routine !== e.routineF2f || !!usedRoutine);
      if (iso === runDay && rec && rec.imported) {
        const c = liveCount(iso, "appts");
        const setLeft = onDay !== null && !!c && onDay !== c.left;
        if (setLeft || rou) changes.push({ iso, kind: "left", onDay: setLeft ? onDay : null, routine: rou ? routine : null });
        if (setLeft) runNote = `<li>${esc(fmtShort(iso))}: Live count set to <b>${onDay}</b> left of ${c.start}. The starting figure stays as it is.</li>`;
        return;
      }
      if (iso === runDay) {
        changes.push({ iso, kind: "start", onDay, routine, was: e.appts, moved: isNum(e.appts) && !placeholder && onDay !== null && onDay !== e.appts });
        if (onDay !== null) runNote = `<li>${esc(fmtShort(iso))}: starting figure <b>${onDay}</b>, and its Live count starts again from there.</li>`;
        return;
      }
      const appts = onDay !== null && onDay !== e.appts;
      if (appts || rou || placeholder) changes.push({ iso, kind: "plan", onDay, routine, was: e.appts, moved: appts && isNum(e.appts) && !placeholder });
    });
    const first =book.days[0].iso, last = book.days[book.days.length - 1].iso;
    const period = `${esc(fmt(first, { day: "numeric", month: "short", year: "numeric" }))} – ${esc(fmt(last, { day: "numeric", month: "short", year: "numeric" }))}`;
    // the next routine date belongs on the day the report was run (the last weekday, if run at a weekend)
    let routineDay = null;
    if (book.nextRoutine && book.runDate) {
      const day = WEEKDAYS.includes(dow(book.runDate)) ? book.runDate : stepWeekday(book.runDate, -1);
      const e = state.days[day] || {};
      if (!e.closed && e.routine !== book.nextRoutine) routineDay = day;
    }
    if (!changes.length && !routineDay) {
      await openDialog({ title: "Nothing to update", html: `<p>${esc(SITE.name)} already has these figures for ${period}.</p>`, actions: [{ label: "OK", value: "", kind: "btn-primary" }] });
      return;
    }
    const moved = changes.filter((c) => c.moved);
    const samples = moved.slice(0, 6).map((c) => `<li>${esc(fmtShort(c.iso))}: ${c.was} → ${c.onDay}</li>`).join("");
    const ok = await confirmDialog(`Import into ${SITE.name}?`,
      `<div class="callout">${ICON.warning}<span>The report doesn't say which site it's from. Check this is <b>${esc(SITE.name)}</b>'s report.</span></div>
       <ul>
         <li>${esc(book.report || file.name)}${book.lastRun ? `, run ${esc(book.lastRun)}` : ""}</li>
         <li>${book.days.length} days, ${period}</li>
         ${changes.length ? `<li>${changes.length} day${changes.length === 1 ? "" : "s"} will change${sync.mode === "shared" ? ", for everyone at this site" : ""}${skipped.length ? ` · ${skipped.length} closed day${skipped.length === 1 ? "" : "s"} left alone` : ""}</li>` : ""}
         ${runNote || ""}
         ${keptPast ? `<li>${keptPast} past day${keptPast === 1 ? "" : "s"} already ${keptPast === 1 ? "has" : "have"} a different figure, kept as ${keptPast === 1 ? "it is" : "they are"}. The Months page can change past days.</li>` : ""}
         ${routineDay ? `<li>Next routine date on ${esc(fmtShort(routineDay))}: <b>${esc(fmtShort(book.nextRoutine))}</b>, the first date with routine appointments${state.days[routineDay] && state.days[routineDay].routine ? ` (replaces ${esc(fmtShort(state.days[routineDay].routine))})` : ""}</li>` : ""}
         ${book.freeSlots && !book.nextRoutine ? "<li>No date in this report has routine appointments, so Next routine date isn't set. Enter it on the Months page.</li>" : ""}
       </ul>
       ${moved.length ? `<p>Appts on the day already entered that will be replaced (${moved.length}):</p><ul>${samples}${moved.length > 6 ? `<li>and ${moved.length - 6} more</li>` : ""}</ul>` : ""}
       <p>SDA, EA, Resp hub and sessions aren't in the report, so they stay as they are. You can undo straight after.</p>`,
      "Import figures");
    if (!ok) return;
    checkpoint();
    changes.forEach(({ iso, kind, onDay, routine }) => {
      const e = state.days[iso] || (state.days[iso] = {});
      const liveRec = () => {
        if (!state.live[iso] || typeof state.live[iso] !== "object") state.live[iso] = {};
        return state.live[iso];
      };
      if (kind === "left") {
        if (onDay !== null) {
          const rec = liveRec();
          rec.appts = e.appts - onDay;
          rec.at = new Date().toISOString();
        }
      } else if (onDay !== null) e.appts = onDay;
      if (kind === "start") {
        const rec = liveRec();
        delete rec.appts;
        rec.imported = String(book.lastRun || iso).slice(0, 40);
      }
      if (routine !== null) {
        e.routineF2f = routine;
        if (state.live[iso]) delete state.live[iso].routineF2f;
      }
      delete e.estimated;
      weekdaysOfMonth(iso.slice(0, 7)).forEach((d) => { if (!state.days[d]) state.days[d] = {}; });
    });
    if (routineDay) {
      weekdaysOfMonth(routineDay.slice(0, 7)).forEach((d) => { if (!state.days[d]) state.days[d] = {}; });
      state.days[routineDay].routine = book.nextRoutine;
      if (!state.live[routineDay] || typeof state.live[routineDay] !== "object") state.live[routineDay] = {};
      state.live[routineDay].routineAuto = true; // a copy from the report: today follows the live slots instead
    }
    commit();
    route();
    offerUndo(changes.length ? `Report imported: ${changes.length} day${changes.length === 1 ? "" : "s"} updated` : "Next routine date updated");
  }

  function renderData() {
    const view = document.getElementById("view");
    const ms = months();
    const last = ms[ms.length - 1];
    const add = nextMonth(last);
    const canRemove = last > todayISO().slice(0, 7) && !monthHasFigures(last);
    const lastText = lastChangedText();
    const shared = sync.mode === "shared";
    let oldCopy = null;
    try { oldCopy = localStorage.getItem(OLD_COPY_KEY); } catch (e) { /* storage blocked */ }
    view.innerHTML = `
      <div class="page-head">
        <div>
          <h1>Data</h1>
          <p class="muted">${esc(describe(state))}${lastText && hasStored() ? ` · last change ${esc(lastText)}` : " · nothing entered yet"}${VERSION ? ` · version ${esc(VERSION)}` : ""}</p>
        </div>
      </div>
      ${sourceLine()}
      <div class="card card-pad data-actions">
        <div class="data-row">
          <div><h2>Import appointment book</h2><p>Reads the Appointment book report (.xls or .csv) into ${esc(SITE.name)}, at the start and end of the day. The first report of a day sets its starting figure, and later ones update what's left. The file isn't uploaded or kept, only the daily numbers. You'll see what changes first.</p></div>
          <div class="controls"><label class="btn btn-primary">Choose report…<input type="file" id="import-book" accept=".xls,.csv,application/vnd.ms-excel,text/csv" hidden></label></div>
        </div>
        <div class="data-row">
          <div><h2>Add a month</h2><p>Adds a blank sheet for every weekday in ${esc(monthName(add))}. Mark bank holidays as Closed on the month page.${canRemove ? ` ${esc(monthName(last))} has no figures yet, so it can be removed.` : ""}</p></div>
          <div class="controls">
            ${canRemove ? `<button class="btn" id="remove-month">Remove ${esc(monthName(last))}</button>` : ""}
            <button class="btn" id="add-month">Add ${esc(monthName(add))}</button>
          </div>
        </div>
        <div class="data-row">
          <div><h2>Export backup</h2><p>${shared ? `Everything for ${esc(SITE.name)} – figures, targets, notes and today's counts – as one file, to keep somewhere safe.` : `Everything for ${esc(SITE.name)} – figures, targets and notes – as one file. Import it here later, or on another computer to carry on there.`}</p></div>
          <div class="controls"><button class="btn btn-primary" id="export-json">Export backup (.json)</button></div>
        </div>
        <div class="data-row">
          <div><h2>Import backup</h2><p>${shared ? `Replaces ${esc(SITE.name)}'s shared figures, for everyone, with a backup file.` : `Replaces ${esc(SITE.name)}'s figures in this browser with a backup file.`} Other sites aren't touched. You can undo straight after.</p></div>
          <div class="controls"><label class="btn">Choose backup file…<input type="file" id="import-json" accept=".json,application/json" hidden></label></div>
        </div>
        <div class="data-row">
          <div><h2>Export to spreadsheet</h2><p>Every day at ${esc(SITE.name)} across all months as a CSV that opens in Excel, including the worked-out columns.</p></div>
          <div class="controls"><button class="btn" id="export-csv">Export all (.csv)</button></div>
        </div>
        ${oldCopy ? `<div class="data-row">
          <div><h2>This browser's old figures</h2><p>What this browser held before it moved to the shared figures. Download it to compare, or import it above to replace the shared figures.</p></div>
          <div class="controls"><button class="btn" id="old-copy">Download old figures (.json)</button></div>
        </div>` : ""}
        ${IN_APP ? `<div class="data-row">
          <div><h2>Sign out</h2><p>Ends your sign-in in this app. A copy of the figures stays saved on this computer.</p></div>
          <div class="controls"><button class="btn" id="app-sign-out">Sign out</button></div>
        </div>` : location.protocol === "https:" ? `${window.TRACKER_CONFIG.appDownload ? `<div class="data-row">
          <div><h2>Windows app</h2><p>The same tracker and figures as a program for your computer, so it doesn't need a browser. Windows may warn you the first time, because the app isn't code-signed.</p></div>
          <div class="controls"><a class="btn" href="download/AppointmentsTrackerSetup.exe" download>Download installer</a></div>
        </div>` : ""}
        <div class="data-row">
          <div><h2>Sign out</h2><p>Ends your sign-in on this browser. A copy of the figures stays saved here.</p></div>
          <form class="controls" method="post" action="/__logout"><button class="btn">Sign out</button></form>
        </div>` : ""}
      </div>`;

    $("#import-book").onchange = (ev) => {
      const file = ev.target.files[0];
      ev.target.value = "";
      if (file) importAppointmentBook(file);
    };
    if ($("#app-sign-out")) $("#app-sign-out").onclick = () => {
      try { localStorage.removeItem(TOKEN_KEY); } catch (e) { /* storage blocked */ }
      location.reload();
    };
    $("#add-month").onclick = () => {
      checkpoint();
      weekdaysOfMonth(add).forEach((iso) => { if (!state.days[iso]) state.days[iso] = {}; });
      commit();
      location.hash = "#/month/" + add;
      offerUndo(`${monthName(add)} added`);
    };
    if ($("#remove-month")) $("#remove-month").onclick = () => {
      checkpoint();
      weekdaysOfMonth(last).forEach((iso) => delete state.days[iso]);
      delete state.notes[last];
      commit();
      renderData();
      offerUndo(`${monthName(last)} removed`);
    };
    if ($("#old-copy")) $("#old-copy").onclick = () => download(`appointments-tracker-${SITE.id}-old-browser-copy.json`, new Blob([oldCopy], { type: "application/json" }));
    $("#export-json").onclick = () => download(`appointments-tracker-${SITE.id}-backup-${todayISO()}.json`, new Blob([JSON.stringify(state, null, 1)], { type: "application/json" }));
    $("#export-csv").onclick = () => download(`appointments-${SITE.id}-${todayISO()}.csv`, new Blob([toCSV(Object.keys(state.days).sort())], { type: "text/csv" }));
    $("#import-json").onchange = async (ev) => {
      const file = ev.target.files[0];
      ev.target.value = "";
      if (!file) return;
      let s;
      try {
        s = JSON.parse(await file.text());
        if (!s || typeof s.days !== "object" || typeof s.targets !== "object") throw new Error("not a backup");
      } catch (e) {
        await openDialog({ title: "That file isn't a backup", html: `<p>${esc(file.name)} wasn't exported from this site, so nothing was changed. Choose a file made with Export backup.</p>`, actions: [{ label: "OK", value: "", kind: "btn-primary" }] });
        return;
      }
      const otherSite = typeof s.practice === "string" && s.practice !== SITE.name ? s.practice : null;
      const ok = await confirmDialog(shared ? `Replace ${SITE.name}'s figures for everyone?` : `Replace ${SITE.name}'s figures on this computer?`,
        `${otherSite ? `<div class="callout">${ICON.warning}<span>This backup is from <b>${esc(otherSite)}</b>, not ${esc(SITE.name)}.</span></div>` : ""}
         <ul><li>Now: ${esc(describe(state))}${lastText && hasStored() ? `, last changed ${esc(lastText)}` : ""}</li><li>${esc(file.name)}: ${esc(describe(withDefaults(s)))}</li></ul><p>You can undo straight after.</p>`,
        "Replace figures", true);
      if (!ok) return;
      checkpoint();
      state = withDefaults(s);
      commit();
      renderData();
      offerUndo("Backup imported");
    };
  }

  // ---------- Live count pop-out ----------
  // A small window that stays on top of other programs, for the triage doctor: just the numbers,
  // no buttons (the admin team count on the main page). The app opens a second window of its own;
  // the website uses the browser's picture-in-picture window (Edge and Chrome).
  let pipWindow = null;
  const canPopOut = () => IN_APP || "documentPictureInPicture" in window;

  // compact on purpose: a grid of small tiles, so it can sit in a corner of the screen
  function popoutHtml(iso, admin) {
    const e = state.days[iso];
    const head = `<div class="po-head"><b>${esc(SITE.mark)} · Live${admin ? " (admin)" : ""}</b><span>${esc(fmtShort(iso))}</span></div>`;
    if (!e || e.closed) return `${head}<p class="po-empty">${e ? `Closed – ${esc(e.closed)}` : "No counts today"}</p>`;
    const totals = { all: [0, 0], ea: [0, 0] };
    const tile = (label, left, of, cls, f) => `<div class="po-tile${left === 0 && of !== 0 ? " is-empty" : ""}${cls ? " " + cls : ""}">
        <span>${esc(label)}</span><b>${left === null ? "–" : left}${of !== null ? `<small>/${of}</small>` : ""}</b>
        ${admin && f ? `<div class="po-steps">
          <button type="button" data-po="${f}" data-step="-1" ${left === null || left === 0 ? "disabled" : ""} aria-label="${esc(label)}: one fewer">−1</button>
          <button type="button" data-po="${f}" data-step="1" ${left === null || left >= of ? "disabled" : ""} aria-label="${esc(label)}: one more">+1</button>
        </div>` : ""}</div>`;
    // GP appts on the day matter most, so that tile is highlighted
    const tiles = LIVE_FIELDS.map(([f, label]) => {
      const c = liveCount(iso, f);
      if (c) { totals.all[0] += c.left; totals.all[1] += c.start; if (f !== "appts") { totals.ea[0] += c.left; totals.ea[1] += c.start; } }
      return tile(f === "appts" ? "GP appts" : label, c ? c.left : null, c ? c.start : null, f === "appts" ? "po-hl" : "", f);
    });
    const routine = routineCount(iso), all = routineTotal(iso);
    return `${head}
      <div class="po-grid">
        ${tile("Total left", totals.all[0], totals.all[1])}
        ${tile("EA total left", totals.ea[0], totals.ea[1])}
        ${tiles.join("")}
        ${tile(`Routine ${routineSpan()}`, routine ? routine.left : null, routine ? routine.start : null, "", "routineF2f")}
        ${tile("All routine", all.has ? all.total : null, null)}
      </div>
      ${popoutWarning() ? `<p class="po-clock is-stale">${popoutWarning()}</p>` : `<p class="po-clock">${esc(dayClock())}</p>`}`;
  }

  // the pop-out may be all someone can see, so it has to say when its figures might be old
  function popoutWarning() {
    let mode = syncPaused() ? "paused" : sync.mode;
    if (IS_POPOUT) try { mode = localStorage.getItem(SYNC_MODE_KEY); } catch (e) { /* no warning, then */ }
    return mode === "signedout" ? "Signed out · not updating" : mode === "offline" ? "Not connected · may be old" : mode === "paused" ? "Paused · close the box in the tracker" : "";
  }

  let pipAdmin = false;

  // a press in the admin pop-out does what the same press on the page does
  function popoutStep(f, step) {
    const iso = todayISO();
    const c = f === "routineF2f" ? routineCount(iso) : liveCount(iso, f);
    if (!c) return;
    const left = Math.max(0, c.left + step);
    if (f === "routineF2f") setRoutineLeft(iso, left); else setLiveLeft(iso, f, left);
    paintPopout();
  }

  function paintPopout() {
    if (IS_POPOUT) { const el = document.getElementById("po"); if (el) el.innerHTML = popoutHtml(todayISO(), POPOUT_ADMIN); return; }
    if (pipWindow && !pipWindow.closed) { const el = pipWindow.document.getElementById("po"); if (el) el.innerHTML = popoutHtml(todayISO(), pipAdmin); }
  }

  async function openPopout(admin) {
    if (IN_APP) {
      try { await window.__TAURI_INTERNALS__.invoke("open_live_popout", { admin }); } catch (e) { toast("Couldn't open the pop-out"); }
      return;
    }
    // the browser allows one pop-out at a time: switching kind swaps it
    if (pipWindow && !pipWindow.closed) {
      if (pipAdmin === admin) { pipWindow.focus(); return; }
      pipWindow.close();
    }
    pipAdmin = admin;
    try {
      pipWindow = await window.documentPictureInPicture.requestWindow(admin ? { width: 236, height: HAS_VOICE ? 384 : 304 } : { width: 220, height: HAS_VOICE ? 312 : 232 });
    } catch (e) { toast("This browser wouldn't open the pop-out. Edge or Chrome can."); return; }
    const doc = pipWindow.document;
    document.querySelectorAll('link[rel="stylesheet"]').forEach((l) => {
      const link = doc.createElement("link");
      link.rel = "stylesheet"; link.href = l.href;
      doc.head.appendChild(link);
    });
    doc.title = `Live count – ${SITE.name}`;
    doc.body.className = "popout";
    doc.body.innerHTML = `<div id="po" class="po"></div>${HAS_VOICE ? `<button class="po-speak" type="button">${ICON.mic}Speak</button><div class="po-choices"></div><p class="po-said" role="status"></p>` : ""}`;
    if (HAS_VOICE) doc.querySelector(".po-speak").onclick = () => {
      if (voice.on && !voiceProblem) invoke("voice_listen");
      else window.trackerVoiceShow("Turn Voice on first, on Daily summary", "bad");
    };
    doc.body.onclick = (ev) => { const b = ev.target.closest("[data-po]"); if (b && pipAdmin) popoutStep(b.dataset.po, Number(b.dataset.step)); };
    const opened = pipWindow;
    pipWindow.addEventListener("pagehide", () => { if (pipWindow === opened) pipWindow = null; });
    // browsers put tabs that have been hidden for a while to sleep, but not while they hold one of these
    if (navigator.locks) navigator.locks.request(`popout-${Math.random()}`, () => new Promise((done) => opened.addEventListener("pagehide", done))).catch(() => {});
    paintPopout();
    syncTick(true);
  }

  // The app's pop-out windows show what the main window saves. The admin one sends its presses to
  // the main window to make, so the main window stays the only one that talks to the shared figures.
  function startPopout() {
    document.body.classList.add("popout");
    document.title = `Live count${POPOUT_ADMIN ? " (admin)" : ""} – ${SITE.name}`;
    const view = document.getElementById("view");
    view.innerHTML = `<div id="po" class="po"></div><button class="po-speak" type="button">${ICON.mic}<span role="status">Speak</span></button>`;
    const speak = $(".po-speak", view);
    speak.onclick = () => window.__TAURI_INTERNALS__.invoke("voice_listen").catch(() => { // the only reason is that it's off
      $("span", speak).textContent = "Turn Voice on first";
      setTimeout(() => { $("span", speak).textContent = "Speak"; }, 4000);
    });
    if (POPOUT_ADMIN) document.getElementById("po").onclick = (ev) => {
      const b = ev.target.closest("[data-po]");
      if (!b) return;
      try { localStorage.setItem(POPOUT_CMD_KEY, JSON.stringify({ site: SITE.id, f: b.dataset.po, step: Number(b.dataset.step), n: Math.random() })); } catch (e) { /* storage blocked */ }
    };
    window.addEventListener("storage", (ev) => {
      if (ev.key === CHOSEN_SITE_KEY) { location.reload(); return; }
      if (ev.key === SYNC_MODE_KEY) { paintPopout(); return; }
      if (ev.key !== STORE_KEY || !ev.newValue) return;
      try { state = withDefaults(JSON.parse(ev.newValue)); } catch (e) { return; }
      paintPopout();
    });
    setInterval(paintPopout, 30000);
    paintPopout();
  }

  // ---------- voice ----------
  // src-tauri/src/voice.rs does the listening and talking in the Windows app, and voice-web.js on the
  // website; voice.js turns the words into a command; this carries it out on today's Live count.
  const VOICE_KEY = "appts-tracker-voice";
  const HOTKEYS = [["ctrl-shift-space", "Ctrl + Shift + Space"], ["ctrl-alt-space", "Ctrl + Alt + Space"], ["ctrl-f9", "Ctrl + F9"], ["pause", "Pause / Break"]];
  const callVoice = (...args) => (IN_APP ? window.__TAURI_INTERNALS__ : window.TrackerWebVoice).invoke(...args);
  const invoke = (cmd, args) => callVoice(cmd, args);
  const voice = Object.assign({ on: false, handsFree: false, hotkey: "ctrl-shift-space", sounds: true, speaker: "recorded", rate: 3 }, (() => {
    try { return JSON.parse(localStorage.getItem(VOICE_KEY) || "{}"); } catch (e) { return {}; }
  })());
  const SPEEDS = [[0, "Normal"], [3, "Fast"], [5, "Faster"], [7, "Fastest"]];
  let voiceProblem = "";
  let voiceUndo = null; // what the last command changed: [{ iso, f, step }]
  let voiceQueue = Promise.resolve();
  const hotkeyName = () => (HOTKEYS.find(([k]) => k === voice.hotkey) || HOTKEYS[0])[1];

  // the answers to what it asked, for clicking instead of saying
  function paintChoices(el, text) {
    const asked = text && stillAsking();
    let box = el.matches(".po-choices") ? el : $(".voice-choices", el);
    if (!box) { box = document.createElement("div"); box.className = "voice-choices"; el.appendChild(box); }
    const html = asked ? asked.choices.map(([label, say]) => `<button type="button" class="btn" data-say="${esc(say)}">${esc(label)}</button>`).join("") : "";
    if (box.innerHTML !== html) box.innerHTML = html;
    box.onclick = (ev) => {
      const b = ev.target.closest("[data-say]");
      if (!b || !stillAsking()) return;
      invoke("voice_cancel");
      window.trackerVoiceEvent({ type: "heard", words: b.dataset.say, handsFree: false });
    };
  }

  // where the website shows what voice is doing; the app has a small window of its own for this
  window.trackerVoiceShow = (text, tone) => {
    let bar = document.getElementById("web-voice-bar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "web-voice-bar";
      bar.innerHTML = `${ICON.mic}<span role="status"></span>`;
      document.body.appendChild(bar);
    }
    bar.hidden = !text;
    bar.className = `voice-bar is-web${tone ? ` is-${tone}` : ""}${text.length > 60 ? " is-long" : ""}`;
    $("span", bar).textContent = text;
    paintChoices(bar, text);
    const said = pipWindow && !pipWindow.closed && pipWindow.document.querySelector(".po-said");
    if (said) paintChoices(pipWindow.document.querySelector(".po-choices"), text);
    if (said) { said.textContent = text; said.className = `po-said${tone ? ` is-${tone}` : ""}`; }
  };

  function paintVoiceButton() {
    const b = $("#voice-btn");
    if (!b) return;
    $("span", b).textContent = !voice.on ? "Voice" : voiceProblem ? "Voice: problem" : voice.handsFree ? "Voice: hands-free" : "Voice: on";
    b.classList.toggle("is-on", voice.on && !voiceProblem);
    $("#speak-btn").hidden = !voice.on || !!voiceProblem;
  }

  // The speech model: one 57 MB file, fetched once per computer in parts and checked before it's used.
  // tools/build.mjs puts its details in data/version.js.
  const VOICE_MODEL = window.TRACKER_VOICE_MODEL || null;
  async function fetchVoiceModel(progress) {
    if (!VOICE_MODEL) throw new Error("This copy of the app doesn't include voice.");
    if (await invoke("voice_model_ready", { model: VOICE_MODEL.name, size: VOICE_MODEL.size })) return;
    const bytes = new Uint8Array(VOICE_MODEL.size);
    let at = 0;
    try {
      for (let part = 1; part <= VOICE_MODEL.parts; part++) {
        const res = await fetch(`${API}/download/voice-${VOICE_MODEL.name}-${part}.bin`, { headers: apiAuth(), cache: "no-store" });
        if (res.status === 401) throw new Error("Sign in first, so the voice files can be downloaded.");
        if (!res.ok) throw new Error();
        for (const reader = res.body.getReader(); ;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes.set(value, at);
          at += value.length;
          progress(Math.floor(at / VOICE_MODEL.size * 100));
        }
      }
    } catch (e) { throw new Error(/^Sign in/.test(e.message) ? e.message : "The voice files couldn't be downloaded. Check the connection, then turn Voice off and on."); }
    if (at !== VOICE_MODEL.size || await sha256(bytes) !== VOICE_MODEL.sha256) throw new Error("The voice files didn't download properly. Turn Voice off and on to try again.");
    await invokeRaw("voice_model_save", bytes, { model: VOICE_MODEL.name });
  }
  const invokeRaw = (cmd, bytes, headers) => callVoice(cmd, bytes, { headers });

  // turns listening on or off to match the settings; anything wrong ends up in voiceProblem
  async function applyVoice(progress) {
    voiceProblem = "";
    try { localStorage.setItem(VOICE_KEY, JSON.stringify(voice)); } catch (e) { /* storage blocked: it works until the app closes */ }
    try {
      if (voice.on) {
        await fetchVoiceModel(progress || (() => {}));
        await invoke("voice_start", { model: VOICE_MODEL.name, handsFree: voice.handsFree, hotkey: voice.hotkey, sounds: voice.sounds, speaker: voice.speaker, rate: voice.rate });
      } else await invoke("voice_stop");
    } catch (e) { voiceProblem = String((e && e.message) || e); }
    paintVoiceButton();
  }

  // Shown and spoken wording differ: letters are spaced out so they're read as letters. Spoken wording
  // has to match tools/voice/replies.py, or the natural voice hands that reply over to a Windows one.
  // With `ask`, it listens for the answer as soon as it's finished speaking.
  function voiceReply(show, say, tone, ask) {
    invoke("voice_reply", { show, say: voice.sounds ? say || show : null, tone: tone || "", ask: !!ask }).catch(() => { /* turned off meanwhile */ });
  }

  // the newest figures first, but never keep someone waiting long for an answer
  async function freshFigures() {
    if (sync.mode === "off") return;
    const until = Date.now() + 1200;
    while (sync.busy && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    await Promise.race([syncTick(true), new Promise((r) => setTimeout(r, Math.max(0, until - Date.now())))]);
  }

  // for each: the name shown, then the words said for a count and when there isn't one
  const VOICE_NAMES = {
    appts: ["GP appts", (n) => `GP appointment${n === 1 ? "" : "s"} left`, "GP appointments"],
    sda: ["SDA", () => "S D A left", "S D A"], ea: ["EA", () => "E A left", "E A"], resp: ["Resp hub", () => "respiratory hub left", "respiratory hub"],
    routineF2f: ["Routine", (n) => `routine appointment${n === 1 ? "" : "s"} left, ${routineSpan()} ahead`, "routine appointments"],
    eaTotal: ["EA total", () => "E A left in total", "the E A total"], total: ["Total", (n) => `${n ? "" : "appointments "}left in total`, "the total"],
    allRoutine: ["All routine", (n) => `routine appointment${n === 1 ? "" : "s"} left over the next ${routineSpan()}`, "all routine"],
  };

  function voiceCount(iso, f) {
    if (f === "routineF2f") return routineCount(iso);
    if (f === "allRoutine") { const r = routineTotal(iso); return r.has ? { left: r.total, start: null } : null; }
    if (f === "eaTotal" || f === "total") {
      const counts = LIVE_FIELDS.filter(([k]) => f === "total" || k !== "appts").map(([k]) => liveCount(iso, k)).filter(Boolean);
      return counts.length ? { left: counts.reduce((n, c) => n + c.left, 0), start: counts.reduce((n, c) => n + c.start, 0) } : null;
    }
    return liveCount(iso, f);
  }
  const leftText = (f, c) => [`${VOICE_NAMES[f][0]}: ${c.left} left${c.start === null ? "" : ` of ${c.start}`}`, `${c.left || "No"} ${VOICE_NAMES[f][1](c.left)}.`];

  // what it has just asked back, and how long an answer still counts as one
  let voiceAsked = null;
  const askBack = (question, choices, show, say) => { voiceAsked = { ...question, choices, show, say: say || show, until: Date.now() + 45000 }; return [show, say || show, "", true]; };
  // didn't catch the answer: ask the same thing once more, then leave it
  function askAgain(asked, why) {
    if (!asked || asked.again) return false;
    voiceAsked = { ...asked, again: true, until: Date.now() + 45000 };
    voiceReply(`${why} ${asked.show}`, asked.say, "", true);
    return true;
  }
  const stillAsking = () => (voiceAsked && Date.now() < voiceAsked.until ? voiceAsked : null);
  // "fifteen" and "fifty" are easily mixed up: gives the other one of the pair, or 0
  const soundsLike = (n) => (n > 12 && n < 20 ? (n - 10) * 10 : n > 20 && n < 100 && n % 10 === 0 ? n / 10 + 10 : 0);
  // turns the answer into a command, or null if it isn't an answer to that question
  function voiceAnswer(asked, words) {
    if (asked.kind === "either") {
      const picked = window.TrackerVoice.either(words, asked.left);
      if (picked) return picked.way === "set" ? { kind: "set", what: asked.what, left: picked.n } : { kind: "change", what: asked.what, step: -picked.n };
      return /^\W*(no|nope|neither|nothing|none)\b[\w\s]{0,12}\W*$/i.test(words) ? { kind: "read", what: asked.what } : null; // left as it was
    }
    const said = window.TrackerVoice.answer(words);
    if (!said) return null;
    if (asked.kind === "ask") return said === "yes" || said === "no" ? null : { kind: "read", what: said };
    if (asked.kind === "which") return ["appts", "ea", "sda", "resp", "routineF2f"].includes(said) ? { kind: "change", what: said, step: asked.step } : null;
    return said === "yes" ? asked.yes : said === "no" ? asked.no : null;
  }

  // carries out one command, adding any change to `made`; returns what to show, what to say and how it went
  function doVoice(cmd, made) {
    const iso = todayISO();
    if (cmd.kind === "help") return ["Try: “appointment count”, “current appointments minus three”, “what's the current amount on the day”, “undo”", "Try: appointment count. Or, current appointments minus three. Or, what's the current amount on the day."];
    const e = state.days[iso];
    if (e && e.closed) return [`Closed today – ${e.closed}`, "The practice is closed today.", "bad"];
    if (cmd.kind === "ask") return askBack({ kind: "ask" }, [["On the day", "on the day"], ["All", "all"]], "On the day, or all?");
    if (cmd.kind === "which") return askBack({ kind: "which", step: cmd.step }, [["On the day", "on the day"], ["EA", "EA"], ["SDA", "SDA"], ["Hub", "resp hub"], ["Routine", "routine"]], `${cmd.step < 0 ? "−" : "+"}${Math.abs(cmd.step)} · On the day, EA, SDA, resp hub or routine?`, "Which one?");
    if (cmd.kind === "undo") {
      const back = (voiceUndo || []).filter((u) => u.iso === iso && voiceCount(iso, u.f));
      if (!back.length) return ["Nothing to undo", "There's no voice change to undo.", "bad"];
      voiceUndo = null;
      back.forEach((u) => setVoiceLeft(iso, u.f, Math.max(0, voiceCount(iso, u.f).left - u.step))); // takes back only its own step, so other people's presses stay
      const now = [...new Set(back.map((u) => u.f))].map((f) => leftText(f, voiceCount(iso, f)));
      return [`Undone · ${now.map(([show]) => show).join(" · ")}`, `Undone. ${now.map(([, say]) => say).join(" ")}`, "good"];
    }
    if (cmd.what === "routineDate") {
      const d = routineDateFor(iso);
      return d ? [`Next routine date: ${fmtShort(d)}`, `The next routine date is ${fmt(d, { weekday: "long", day: "numeric", month: "long" })}.`] : ["No next routine date yet", "There's no next routine date yet.", "bad"];
    }
    if (cmd.what === "day") {
      const parts = LIVE_FIELDS.map(([f]) => [f, liveCount(iso, f)]).filter(([, c]) => c);
      if (!parts.length) return ["No figures for today yet", "There are no figures for today yet.", "bad"];
      const total = voiceCount(iso, "total").left;
      return [`${parts.map(([f, c]) => `${VOICE_NAMES[f][0]} ${c.left}`).join(" · ")} · Total ${total}`,
        `${parts.map(([f, c]) => `${VOICE_NAMES[f][2]}, ${c.left}`).join(". ")}. ${total || "No"} ${VOICE_NAMES.total[1](total)}.`];
    }
    const name = VOICE_NAMES[cmd.what];
    const c = voiceCount(iso, cmd.what);
    if (!c) return [`No ${name[0]} figure for today yet`, `There's no figure for ${name[2]} yet.`, "bad"];
    if (cmd.kind === "read") {
      const [show, say] = leftText(cmd.what, c);
      if (cmd.what !== "total") return [show, say];
      return [`${show} (${LIVE_FIELDS.map(([f]) => [f, liveCount(iso, f)]).filter(([, n]) => n).map(([f, n]) => `${VOICE_NAMES[f][0]} ${n.left}`).join(" · ")})`, say];
    }
    // asks yes or no; "no" leaves the count alone unless there's something else it may have been
    const checkFirst = (f, n, no, choices) => askBack({ kind: "number", yes: { kind: "set", what: f, left: n, sure: true }, no: no || { kind: "read", what: f } },
      choices || [["Yes", "yes"], ["No", "no"]], `Set ${VOICE_NAMES[f][0]} to ${n}?`, `${VOICE_NAMES[f][2]}, ${n}. Is that right?`);
    if (cmd.kind === "either") {
      const n = cmd.left;
      if (n === c.left) return leftText(cmd.what, c);
      if (n < c.left) return askBack({ kind: "either", what: cmd.what, left: n }, [[`Set to ${n}`, "set"], [`Take ${n} off`, "take off"]], `${name[0]}: set to ${n}, or take ${n} off?`, `${name[2]}, ${n}. Set to that, or take off?`);
      cmd = { kind: "set", what: cmd.what, left: n, stated: true, check: true };
    }
    if (cmd.kind === "set" && !cmd.sure && cmd.left !== c.left) {
      const n = cmd.left, tens = n >= 20 && n < 100 && n % 10 === 0;
      const far = n > Math.max(c.left, c.start) + 10; // more than there can be, so surely misheard
      const asHeard = far ? null : { kind: "set", what: cmd.what, left: n, sure: true };
      // "fifteen" and "fifty" sound alike, and "nine EA" can be heard as "90 EA"
      const other = [soundsLike(n), cmd.stated && cmd.what === "ea" && tens ? n / 10 : 0].filter(Boolean).sort((a, b) => Math.abs(a - c.left) - Math.abs(b - c.left))[0];
      if (other && Math.abs(other - c.left) < Math.abs(n - c.left)) return checkFirst(cmd.what, other, asHeard, asHeard && [[String(other), "yes"], [String(n), "no"]]);
      // "seven EA appointments" can be heard as "78 appointments"
      const ea = cmd.stated && cmd.what === "appts" && n > 20 && n < 100 && n % 10 === 8 && voiceCount(iso, "ea"), tensOf = Math.floor(n / 10);
      if (ea && (far || (Math.abs(ea.left - tensOf) <= 3 && Math.abs(n - c.left) > 5))) return checkFirst("ea", tensOf, asHeard, asHeard && [[`EA ${tensOf}`, "yes"], [`GP ${n}`, "no"]]);
      if ((cmd.check || (cmd.stated && far)) && !(cmd.what === "routineF2f" && n > c.start)) return checkFirst(cmd.what, n);
    }

    // a change that doesn't fit is more likely misheard than meant, so it's refused rather than trimmed
    const step = cmd.kind === "set" ? cmd.left - c.left : cmd.step;
    const left = c.left + step;
    if (!step) return leftText(cmd.what, c);
    if (left < 0) return [`Not changed · ${leftText(cmd.what, c)[0]}`, `Not changed. ${leftText(cmd.what, c)[1]}`, "bad"];
    if (cmd.what === "routineF2f" && left > c.start) return [`Not changed · ${leftText(cmd.what, c)[0]}`, "Not changed. That would be more than there were to start with.", "bad"];
    setVoiceLeft(iso, cmd.what, left);
    made.push({ iso, f: cmd.what, step });
    const [show, say] = leftText(cmd.what, voiceCount(iso, cmd.what));
    if (cmd.kind === "set") return [`Set · ${show}`, say, "good"];
    if (Math.abs(step) > 20) return [`${step < 0 ? "−" : "+"}${Math.abs(step)} · ${show}`, say, "good"]; // bigger steps weren't recorded
    return [`${step < 0 ? "−" : "+"}${Math.abs(step)} · ${show}`, `${Math.abs(step)} ${step < 0 ? "taken off" : "added"}. ${say}`, "good"];
  }

  function setVoiceLeft(iso, f, left) {
    if (f === "routineF2f") setRoutineLeft(iso, left); else setLiveLeft(iso, f, left);
    paintPopout();
  }

  async function voiceHeard({ words, handsFree }) {
    const asked = stillAsking();
    const reply = asked && voiceAnswer(asked, words);
    voiceAsked = null;
    const cmds = reply ? [reply, ...(asked.rest || [])] : window.TrackerVoice.parse(words);
    // hands-free hears the whole room, so without "Tracker" first it only answers questions about a count
    if (handsFree && !reply && !window.TrackerVoice.wake(words) && !(cmds.length === 1 && window.TrackerVoice.question(words, cmds[0]))) { voiceAsked = asked; return; }
    if (!cmds.length && askAgain(asked, `Heard “${words.length > 30 ? `${words.slice(0, 30)}…` : words}”.`)) return;
    if (!cmds.length) {
      voiceReply(`Heard “${words.length > 70 ? `${words.slice(0, 70)}…` : words}” – nothing changed`, "Sorry, I didn't catch that.", "bad");
      return;
    }
    await freshFigures();
    const made = [];
    const done = [];
    while (cmds.length) {
      done.push(doVoice(cmds.shift(), made));
      if (done.at(-1)[3]) { voiceAsked.rest = cmds; break; } // one question at a time: the rest waits for the answer
    }
    const before = reply && asked.made ? asked.made : []; // so "undo" covers everything said together
    if (made.length) voiceUndo = [...before, ...made];
    if (done.at(-1)[3]) voiceAsked.made = [...before, ...made];
    let show = done.map((d) => d[0]).join(" · "), say = done.map((d) => d[1]).join(" ");
    const tone = done.some((d) => d[2] === "bad") ? "bad" : done.some((d) => d[2] === "good") ? "good" : "";
    if (sync.mode === "offline" || sync.mode === "signedout") {
      show += " · not connected";
      say += " This computer isn't connected, so that may be out of date.";
    }
    voiceReply(`${SITE.mark} · ${show}`, say, tone, done.some((d) => d[3]));
  }

  window.trackerVoiceEvent = (event) => {
    if (event.type === "heard") voiceQueue = voiceQueue.then(() => voiceHeard(event)).catch(() => voiceReply("Something went wrong – check the count", "Something went wrong. Check the count.", "bad"));
    else if (event.type === "unclear") {
      const asked = stillAsking();
      voiceAsked = null;
      if (!askAgain(asked, "Didn't hear that.")) voiceReply("Didn't hear anything", "Sorry, I didn't catch that.", "bad");
    }
    else if (event.type === "trouble") { if (IN_APP) { voiceProblem = event.message; paintVoiceButton(); } voiceReply(event.message, "The microphone isn't available.", "bad"); toast(event.message, { duration: 8000 }); }
  };

  function openVoiceSettings() {
    const sw = (id, on, label, hint) => `<div class="voice-row"><button class="switch" id="${id}" type="button" role="switch" aria-checked="${on}" aria-describedby="${id}-hint"><span class="switch-track" aria-hidden="true"></span>${label}</button><p class="muted small" id="${id}-hint">${hint}</p></div>`;
    openDialog({
      title: "Voice",
      keepSyncing: true,
      html: `<p>${IN_APP ? "Ask for a count or change one without leaving EMIS. Replies appear in the corner of the screen, on top of everything else." : "Click <b>Speak</b>, wait for the beep, then talk. To use it over EMIS, open a pop-out: it stays on top and has its own Speak button."}</p>
        <div id="voice-problem" role="alert"></div>
        ${sw("voice-on", voice.on, "Voice", `Everything is worked out on this computer. Nothing said is recorded, or sent anywhere. The first time, it downloads ${IN_APP ? 57 : 65} MB.`)}
        ${IN_APP ? `<div class="voice-row"><label class="field-label" for="voice-hotkey">Shortcut</label>
          <select class="field" id="voice-hotkey">${HOTKEYS.map(([k, n]) => `<option value="${k}"${k === voice.hotkey ? " selected" : ""}>${n}</option>`).join("")}</select>
          <p class="muted small">Press it in any program, or click a <b>Speak</b> button here or on a pop-out. Wait for the beep, then talk. Press again when you've finished, or just stop talking.</p></div>
        ${sw("voice-free", voice.handsFree, "Hands-free", "Ask “how many EA are left?” with no shortcut or button. To change a count, say “Tracker” first, as in “Tracker, take two EA off”. The microphone stays open while this is on.")}` : ""}
        ${sw("voice-sounds", voice.sounds, "Speak replies", "Off shows replies on screen only, with no beep.")}
        <div class="voice-row voice-pair">
          <span><label class="field-label" for="voice-speaker">Voice for replies</label><select class="field" id="voice-speaker"><option>Loading…</option></select></span>
          <span><label class="field-label" for="voice-rate">Speed</label><select class="field" id="voice-rate">${SPEEDS.map(([r, n]) => `<option value="${r}"${r === voice.rate ? " selected" : ""}>${n}</option>`).join("")}</select></span>
        </div>
        <h3>What to say</h3>
        <p>Say it how you normally would. These all work:</p>
        <ul class="voice-says">
          <li><b>“How many EA appointments are left?”</b>, <b>“How many SDAs do we have left?”</b>, <b>“What's left on the day?”</b></li>
          <li><b>“Take away two appointments”</b> changes the urgent on-the-day ones</li>
          <li><b>“Take two EA appointments away”</b>, <b>“We've used one resp hub”</b>, <b>“Add one back to SDA”</b></li>
          <li><b>“Take one off EA and two off SDA”</b>, <b>“EA minus one”</b></li>
          <li><b>“How many appointments?”</b> asks back “On the day, or all?”, and all includes EA, SDA and resp hub. <b>“Urgent appointments”</b> or <b>“All appointments”</b> gets you straight there</li>
          <li><b>“EA number”</b>, <b>“How many EA?”</b>, <b>“Any SDA free?”</b></li>
          <li><b>“Take two off”</b> asks which one</li>
          <li><b>“Set EA to five”</b>, <b>“On the day set to 50”</b>, <b>“9 EA appointments left”</b></li>
          <li><b>“When's the next routine?”</b>, <b>“EA total”</b>, <b>“All routine”</b></li>
          <li><b>“Undo that”</b> takes back the last thing changed by voice</li>
        </ul>`,
      actions: [{ label: "Done", value: "ok", kind: "btn-primary" }],
      onOpen: (dlg) => {
        const controls = [$("#voice-on", dlg), $("#voice-free", dlg), $("#voice-sounds", dlg), $("#voice-hotkey", dlg), $("#voice-speaker", dlg), $("#voice-rate", dlg)].filter(Boolean);
        const update = async () => {
          controls.forEach((c) => { c.disabled = true; });
          await applyVoice((done) => { $("#voice-problem", dlg).innerHTML = `<div class="callout">${ICON.info}<span>Getting voice ready: ${done}%</span></div>`; });
          controls.forEach((c) => { c.disabled = false; });
          $("#voice-problem", dlg).innerHTML = voiceProblem ? `<div class="callout">${ICON.warning}<span>${esc(voiceProblem)}</span></div>` : "";
        };
        if (voiceProblem) $("#voice-problem", dlg).innerHTML = `<div class="callout">${ICON.warning}<span>${esc(voiceProblem)}</span></div>`;
        [["#voice-on", "on"], ["#voice-free", "handsFree"], ["#voice-sounds", "sounds"]].forEach(([id, key]) => {
          const b = $(id, dlg);
          if (b) b.onclick = async () => { voice[key] = !voice[key]; b.setAttribute("aria-checked", String(voice[key])); await update(); b.focus(); };
        });
        // changing either one reads a sample out, so it can be judged by ear
        const sample = async () => { await update(); if (voice.on && voice.sounds && !voiceProblem) voiceReply("This is how replies sound", "11 GP appointments left."); };
        const speaker = $("#voice-speaker", dlg);
        invoke("voice_speakers").catch(() => []).then((list) => {
          const chosen = list.some(([id]) => id === voice.speaker) ? voice.speaker : list.length ? list[0][0] : "";
          speaker.innerHTML = list.length
            ? list.map(([id, name]) => `<option value="${esc(id)}"${id === chosen ? " selected" : ""}>${esc(name.replace(/^Microsoft /, "").replace(/ - English \((.*)\)$/, " ($1)"))}</option>`).join("")
            : "<option>No voices installed</option>";
          speaker.onchange = () => { voice.speaker = speaker.value; sample(); };
        });
        $("#voice-rate", dlg).onchange = (ev) => { voice.rate = Number(ev.target.value); sample(); };
        if (IN_APP) $("#voice-hotkey", dlg).onchange = (ev) => { voice.hotkey = ev.target.value; update(); };
      },
    });
  }

  function startVoiceBar() {
    document.body.classList.add("popout", "voice-window");
    document.title = "Tracker voice";
    document.getElementById("view").innerHTML = `<div class="voice-bar" id="voice-bar">${ICON.mic}<span role="status"></span></div>`;
    window.trackerVoiceBar = (text, tone) => {
      const bar = $("#voice-bar");
      bar.className = `voice-bar${tone ? ` is-${tone}` : ""}${text.length > 60 ? " is-long" : ""}`;
      $("span", bar).textContent = text;
    };
  }

  // ---------- start ----------
  document.title = `${SITE.name} – Appointments Tracker`;
  document.getElementById("site-mark").textContent = SITE.mark;
  const siteSelect = document.getElementById("site-select");
  siteSelect.innerHTML = SITES.map((s) => `<option value="${esc(s.id)}"${s === SITE ? " selected" : ""}>${esc(s.name)}</option>`).join("");
  siteSelect.onchange = () => switchSite(siteSelect.value);
  window.addEventListener("hashchange", route);
  window.addEventListener("scroll", hideHint, true);
  // Daily summary gets left open all day: move on to the new day if it's still open tomorrow
  // Redraw when the date changes or the working day ends, so "today", "due by 18:30" and the routine
  // dates never sit stale on a page left open. Waits if someone's typing.
  let clockState = `${todayISO()}|${dayOver(todayISO())}`;
  if (!IS_POPOUT && !IS_VOICE_BAR) setInterval(() => { // those windows aren't pages, and repaint themselves
    const now = `${todayISO()}|${dayOver(todayISO())}`;
    if (now === clockState) { paintDayClock(); return; }
    clockState = now;
    if (liveFollowing) liveFollowing = todayISO();
    sync.dirty = true;
    flushRedraw();
  }, 60000);
  if (IS_VOICE_BAR) {
    startVoiceBar();
  } else if (IS_POPOUT) {
    startPopout();
  } else {
    startSync();
    route();
    checkForUpdate();
    setInterval(checkForUpdate, 60 * 60 * 1000);
    setInterval(paintPopout, 30000);
    if (HAS_VOICE && voice.on) applyVoice((done) => { $("#voice-btn span") && ($("#voice-btn span").textContent = `Voice: getting ready ${done}%`); }).then(() => { if (voiceProblem) toast(`Voice isn't working: ${voiceProblem}`, { duration: 8000 }); });
    if (IN_APP) {
      noteUpdated();
      // presses from the app's admin pop-out window
      window.addEventListener("storage", (ev) => {
        if (ev.key !== POPOUT_CMD_KEY || !ev.newValue) return;
        try {
          const cmd = JSON.parse(ev.newValue);
          if (cmd.site !== SITE.id || (cmd.step !== 1 && cmd.step !== -1)) return;
          // if the app is open twice, only one of them acts on each press
          navigator.locks.request(`popout-cmd-${cmd.n}`, { ifAvailable: true }, (lock) => { if (lock) { popoutStep(cmd.f, cmd.step); return pause(5000); } });
        } catch (e) { /* not a command */ }
      });
    }
  }
})();
