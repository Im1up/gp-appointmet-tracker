// The shared figures. functions/_middleware.js has already checked the sign-in by the time
// a request gets here. GET returns what changed since a given rev; with &wait it first waits up to
// half a minute for there to be something. POST applies a batch of
// changes, then returns what changed (including from other people).

// made from data/sites.js by tools/build.mjs. A request naming no site is for the one marked `original`:
// that's what a page left open from before there were several sites sends.
import { SITE_IDS, ORIGINAL } from "../../data/site-ids.mjs";
const SITES = new Set(SITE_IDS);
const siteFrom = (v) => (v === null || v === undefined ? ORIGINAL : SITES.has(v) ? v : null);
const MAX_OPS = 5000;
const BATCH_KEEP_MS = 2 * 864e5;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const NUMERIC = new Set(["appts", "sda", "ea", "resp", "gp", "locum", "anp", "klinik", "routineF2f", "klinikLast"]);
const LIVE = new Set(["appts", "sda", "ea", "resp", "routineF2f"]);
const TARGETS = new Set(["sdaF2F", "sda48", "eaPerDay", "eaTue", "respHub", "apptsMon", "apptsOther", "amberBand", "totalMon", "totalOther", "routineDays"]);

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
const isCount = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const shortText = (v, max) => typeof v === "string" && v.length <= max;
const isEmptyObject = (v) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0;

// only figures the app really uses can be stored, in the shape it expects
export function validKeyValue(key, v) {
  if (typeof key !== "string" || key.length > 80) return false;
  const [section, id, field, ...rest] = key.split("/");
  if (rest.length) return false;
  const removal = v === null;
  switch (section) {
    case "days":
      if (!ISO.test(id || "")) return false;
      if (field === undefined) return removal || isEmptyObject(v);
      if (removal) return true;
      if (NUMERIC.has(field)) return isCount(v);
      if (field === "routine") return typeof v === "string" && ISO.test(v);
      if (field === "lastAt") return typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
      if (field === "closed") return shortText(v, 200);
      if (field === "estimated") return typeof v === "boolean";
      return false;
    case "live":
      if (!ISO.test(id || "")) return false;
      if (field === undefined) return removal || isEmptyObject(v);
      if (removal) return true;
      if (LIVE.has(field)) return Number.isInteger(v);
      if (field === "routineAuto" || field === "lastAuto") return typeof v === "boolean";
      return (field === "at" || field === "imported") && shortText(v, 40);
    case "notes":
      return /^\d{4}-\d{2}$/.test(id || "") && field === undefined && (removal || shortText(v, 5000));
    case "targets":
      return TARGETS.has(id) && field === undefined && (removal || isCount(v));
    case "meta":
      return id === "lastChanged" && field === undefined && (removal || shortText(v, 40));
    default:
      return false;
  }
}

export function validOp(op) {
  if (!op || typeof op !== "object") return false;
  if ("add" in op) {
    const parts = String(op.k).split("/");
    return Number.isInteger(op.add) && parts[0] === "live" && LIVE.has(parts[2]) && validKeyValue(op.k, op.add);
  }
  return "v" in op && validKeyValue(op.k, op.v);
}

async function changesSince(db, site, since) {
  const [counter, rows] = await db.batch([
    db.prepare("SELECT rev FROM counter WHERE id = 1"),
    db.prepare("SELECT key, value FROM figures WHERE site = ?1 AND rev > ?2").bind(site, since),
  ]);
  return { rev: counter.results[0].rev, rows: rows.results.map((r) => [r.key, r.value]) };
}

// Keeps the request open until something changes for this site, so other computers hear within a
// couple of seconds without asking all the time. Each look costs one small query; the free plan allows
// 50 in a request, and nothing is spent on the waiting itself.
const WAIT_MS = 28000, LOOK_MS = 2000;
async function waitForChange(db, site, since, gone) {
  const look = db.prepare("SELECT 1 FROM figures WHERE site = ?1 AND rev > ?2 LIMIT 1").bind(site, since);
  for (const until = Date.now() + WAIT_MS; Date.now() < until && !gone.aborted;) {
    await new Promise((r) => setTimeout(r, LOOK_MS));
    if (await look.first()) return;
  }
}

const REV = "(SELECT rev FROM counter WHERE id = 1)";

export async function onRequest({ request, env }) {
  const db = env.DB;
  if (!db) return json({ error: "Shared storage isn't connected" }, 503);

  if (request.method === "GET") {
    const params = new URL(request.url).searchParams;
    const site = siteFrom(params.get("site"));
    if (!site) return json({ error: "Unknown site" }, 400);
    const asked = Number(params.get("since"));
    const since = Number.isSafeInteger(asked) && asked > 0 ? asked : 0;
    const now = await changesSince(db, site, since);
    if (!params.has("wait") || now.rows.length || now.rev < since) return json(now);
    await waitForChange(db, site, since, request.signal);
    return json(await changesSince(db, site, since));
  }
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  // a form on another site can't send JSON, so this also blocks cross-site posts
  if (!(request.headers.get("Content-Type") || "").startsWith("application/json")) return json({ error: "Send JSON" }, 415);
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "Not valid JSON" }, 400); }

  const { id, ops } = body || {};
  const site = siteFrom(body && body.site);
  if (!site) return json({ error: "Unknown site" }, 400);
  const since = Number.isSafeInteger(body && body.since) && body.since > 0 ? body.since : 0;
  if (typeof id !== "string" || !/^[\w-]{8,64}$/.test(id)) return json({ error: "Bad batch id" }, 400);
  if (!Array.isArray(ops) || !ops.length || ops.length > MAX_OPS || !ops.every(validOp)) return json({ error: "Those figures can't be stored" }, 400);

  const sets = ops.filter((o) => !("add" in o)).map((o) => [o.k, JSON.stringify(o.v)]);
  const adds = ops.filter((o) => "add" in o).map((o) => [o.k, o.add]);
  const statements = [
    db.prepare("INSERT INTO batches (id, at) VALUES (?1, ?2)").bind(id, Date.now()),
    db.prepare("UPDATE counter SET rev = rev + 1 WHERE id = 1"),
  ];
  // now and then is enough, as it reads the whole table
  if (Math.random() < 0.02) statements.push(db.prepare("DELETE FROM batches WHERE at < ?1").bind(Date.now() - BATCH_KEEP_MS));
  if (sets.length) statements.push(db.prepare(
    `INSERT INTO figures (site, key, value, rev)
     SELECT ?2, json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), ${REV} FROM json_each(?1) AS j WHERE true
     ON CONFLICT (site, key) DO UPDATE SET value = excluded.value, rev = excluded.rev`).bind(JSON.stringify(sets), site));
  // counts add up rather than overwrite, so two people pressing − 1 together both count
  if (adds.length) statements.push(db.prepare(
    `INSERT INTO figures (site, key, value, rev)
     SELECT ?2, json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), ${REV} FROM json_each(?1) AS j WHERE true
     ON CONFLICT (site, key) DO UPDATE SET value = CAST(CAST(figures.value AS INTEGER) + CAST(excluded.value AS INTEGER) AS TEXT), rev = excluded.rev`).bind(JSON.stringify(adds), site));

  let duplicate = false;
  try {
    await db.batch(statements); // all or nothing
  } catch (e) {
    if (!/UNIQUE.*batches/i.test(String(e && (e.message || e)) + String(e && e.cause && e.cause.message))) throw e;
    duplicate = true; // already applied
  }
  return json({ duplicate, ...(await changesSince(db, site, since)) });
}
