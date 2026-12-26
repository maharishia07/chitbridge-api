#!/usr/bin/env node
/**
 * till.js — THE COUNTER (TILL-SPEC-2026-09-07).
 *
 * OWNS      the counter's local server on the shop PC: the copy of the shop, the page at 127.0.0.1:7071, the bill queue and its replay,
 *           the adopted engine files and their releases (engineVersion).
 * CALLED BY the connector kit's start (the shop PC); the page till.html calls its /api/* routes.
 * FLOW      start → read connector.json → pair / fetch the snapshot → serve till.html → bill locally → queue → send as chits
 * CARD      09-counter/till-server
 *
 * Athi, 2026-09-07: *"someone runs a store without a computer… why can't we develop a desktop application — you download it, we still
 * run everything in the cloud, but the minimum sits on the desktop so the billing works faster."*
 *
 * ── WHAT IT IS ────────────────────────────────────────────────────────────────────────────────────────────────
 * The connector kit with a screen. It runs on the shop PC beside the same connector.json, holds a COPY of the shop (items, prices,
 * offers, tax slabs, customers), serves one page at http://127.0.0.1:7071, and bills against that copy — so a sale costs nothing on
 * the network and works with the line down. Every bill is queued and sent afterwards as an ordinary chit, which is what makes the
 * shop's suppliers, books and reconciliation work without a second system.
 *
 * ── THE FOUR RULES IT KEEPS ───────────────────────────────────────────────────────────────────────────────────
 *  1 · A BILL IS NEVER LOST. It is written to disk before anything else happens, and the queue is a file, not memory.
 *  2 · A BILL IS NEVER SENT TWICE. Its number rides as `client_ref`; the server answers a repeat with the first chit.
 *  3 · A NUMBER IS NEVER REUSED. series.json is written before the bill is, and the financial year is part of the number.
 *  4 · IT NEVER BLOCKS A SALE. No network, no snapshot, no printer — the sale still records, and catches up later.
 *
 * ── WHAT IT IS NOT ────────────────────────────────────────────────────────────────────────────────────────────
 * Not stock control, not returns (version 2), not accounts. A till feature that puts nothing on the rail belongs to the shop's ERP.
 *
 * Run:  node till.js --config connector.json [--port 7071]
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
/**
 * ⭐⭐ A STAGED UPDATE IS APPLIED AT THE START, NEVER WHILE A SHOP IS BILLING (2026-09-08).
 * The refresh downloads a newer till.js or core.js as <name>.new and stops there. This is the only place they are swapped in, before
 * a single line of the program has run, and the process restarts itself so no half-old, half-new pair can ever be loaded together.
 * ⚠️ A file that does not PARSE is never swapped in — a shop would be left with a counter that cannot start, which is worse than a
 * counter that is a week old. The version being replaced is kept as <name>.bak.
 * ⚠️ CB_TILL_UPDATED marks the child, so a swap can happen once per start and never loop.
 */
/**
 * ⭐⭐ WHAT THE KIT REFRESHES WHILE IT RUNS, AND SWAPS IN AT THE NEXT START — ONE LIST, read by both (2026-09-28).
 * rollup.js, orders.js and orderhub.js are ENGINES this program requires at start-up (the day's summaries, the floor's
 * order rules). They were copied in once, at install, and NEVER refreshed: kitUpdate was only ever asked for the three
 * files below, so a shop PC folded its day with the rules it was installed with while the server moved on. They are
 * adopted from chitbridge-engines now; the kit takes the same release the server serves (routes/integrations.js KIT_NAMES).
 * ⚠️ An older till.js on a shop PC knows only the first three: it updates ITSELF first, restarts, and this list then
 * brings the engines on the following start. Two restarts, nothing lost, never a half-old pair.
 */
const STAGED = ['till.js', 'core.js', 'printer.js', 'rollup.js', 'orders.js', 'orderhub.js', 'signin.js', 'money.js'];
(function applyStagedUpdate() {
  if (process.env.CB_TILL_UPDATED) return;
  const here = __dirname, names = STAGED.filter((n) => fs.existsSync(path.join(here, n + '.new')));
  if (!names.length) return;
  const vm = require('vm');
  for (const n of names) {
    try { new vm.Script(fs.readFileSync(path.join(here, n + '.new'), 'utf8'), { filename: n }); }
    catch (e) {
      console.log('the newer ' + n + ' does not run (' + e.message + ') — the counter kept the version it has');
      for (const x of names) { try { fs.unlinkSync(path.join(here, x + '.new')); } catch (_) {} }
      return;
    }
  }
  for (const n of names) {
    try { fs.copyFileSync(path.join(here, n), path.join(here, n + '.bak')); } catch (_) {}
    fs.renameSync(path.join(here, n + '.new'), path.join(here, n));
  }
  console.log('the counter program was updated (' + names.join(', ') + ') — starting the new one');
  const r = require('child_process').spawnSync(process.execPath, [path.join(here, 'till.js')].concat(process.argv.slice(2)),
    { stdio: 'inherit', env: Object.assign({}, process.env, { CB_TILL_UPDATED: '1' }) });
  process.exit(typeof r.status === 'number' ? r.status : 0);
})();

const core = require('./core');
const printer = require('./printer');
/**
 * ⭐⭐ ONE ROLLUP RULE FOR THE COUNTER AND THE SERVER ([TILL-122]). Byte-equal to lib/rollup.js, held so by
 * scripts/vendor-till.cjs — Athi: *"this can be kept in local and also in server."* Requiring it means the
 * day's figures are computed with the line down, which is when a shop closes its till.
 */
const rollup = require('./rollup');   /* the slip, on paper — raw ESC/POS through the Windows spooler */
/**
 * ⭐⭐⭐ THE FLOOR'S SHARED MEMORY ([TILL-178b]). Required, not fetched — a shop PC that has never reached the
 * internet must still be able to hold the floor's orders. The rules are byte-equal to lib/orderhub.js and
 * lib/orders.js; this program only puts a socket in front of them. [[feedback-ui-replaceable-logic-in-engines]]
 */
const orderhub = require('./orderhub');
const CBSignin = require('./signin');   /* the ONE sign-in body (mode:'login'); staged with the kit — see STAGED */

const argv = process.argv.slice(2);
const flag = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true) : d; };
const log = (m) => console.log('[' + new Date().toISOString().slice(11, 19) + '] ' + m);

const cfgFile = path.resolve(flag('config', 'connector.json'));
/**
 * ⚠️⚠️⚠️ KEYLESS, BECAUSE A COUNTER WITH NO KEY MUST STILL OPEN ([TILL-121]). This threw until
 * 2026-09-19: an unpaired PC could not start the counter at all, so the sign-in screen the counter serves was
 * unreachable and the only way to get a key was to already have one. A program that cannot start cannot tell
 * anybody why — the same argument counter.cmd makes about opening the page before the key is checked.
 */
const cfg = core.loadConfig(cfgFile, { keyless: true });
/**
 * ⚠️ `keepDays` IS THE PURGE FLOOR ([TILL-123]). Athi: *"do the purge with a floor of 90 days."* It is
 * configuration rather than a constant because a shop's own rule may be longer — never shorter in practice,
 * since lib/rollup refuses a floor of zero or less and falls back to 90.
 */
const tillCfg = Object.assign({ port: 7071, id: 'C1', name: 'Counter 1', refreshMinutes: 15, drainSeconds: 20, keepDays: 90 }, cfg.till || {});
const PORT = Number(flag('port', tillCfg.port)) || 7071;
/**
 * ── ⭐⭐⭐ ONE FOLDER PER SHOP ([TILL-120]) ──────────────────────────────────────────────────────────────
 *
 * Athi: *"for each shop there can be a folder in the name of entity id or bridge id, in that way we can
 * distinguish, this cannot be mixed?"*
 *
 * ⚠️⚠️ THEY COULD BE MIXED. This was ONE `till-data/` beside connector.json, for whatever key was in it.
 * Re-point the kit at a second shop and that shop opened the FIRST one's snapshot, bill series and day's
 * bills — and its unsent queue, which would then have been posted under the new shop's key. The browser half
 * has been namespaced by key since [ISO-01]; the desktop half, which is the one holding the money, was not.
 *
 * ⭐ THE NAME COMES OFF THE KEY, NOT OFF THE NETWORK. A minted key is a JWT and routes/keys.js:88 puts
 * `bridge_id` in its payload, so the folder can be named at boot, offline, before a single call — which is
 * the only timing that works on a counter that may not see the internet for a day.
 * ⚠️ READING IS NOT TRUSTING. The payload is read as a LABEL to pick a folder by. Nothing is authorised on
 * the strength of it; the server verifies the signature on every call, as it always did.
 */
/**
 * ⭐ ONE READER FOR WHAT THE KEY SAYS ABOUT ITSELF. The folder name and the shop the page displays come from
 * the same parse, so they can never disagree — and both work with the line down.
 * ⚠️ READING IS NOT TRUSTING: this is a LABEL. Nothing is authorised on it; the server checks the signature
 * on every call, as it always did.
 */
function keyShop(key) {
  if (!key) return null;
  try {
    const mid = String(key).split('.')[1];
    const pay = JSON.parse(Buffer.from(mid.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return { bridge_id: pay.bridge_id || null, entity_id: pay.identity_id || null,
             name: pay.display_name || null, scopes: Array.isArray(pay.scopes) ? pay.scopes : [],
             expires_at: pay.exp ? new Date(pay.exp * 1000).toISOString() : null };
  } catch (_) { return null; }
}
function shopFolder(key) {
  if (!key) return '_unpaired';   /* a counter with no key still boots, and still has somewhere to write */
  {
    const pay = keyShop(key), id = pay && (pay.bridge_id || pay.entity_id);
    /* ⚠️ A FOLDER NAME IS NOT FREE TEXT. Whatever the payload says, only these characters reach the disk. */
    const safe = String(id || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64);
    if (safe) return safe;
  }   /* not a JWT, or not ours — fall through to the hash, which still separates shops */
  /* ⚠️ STILL SEPARATE, JUST NOT READABLE. djb2 of the key, same shape the page uses — a name, never a secret. */
  let h = 5381;
  for (let i = 0; i < String(key).length; i++) h = (((h * 33) ^ String(key).charCodeAt(i)) >>> 0);
  return 'key-' + h.toString(36);
}
/**
 * ⭐⭐⭐ WHICH SERVER, AS PART OF THE ADDRESS ([TILL-120]). Athi: *"each should sit separately in the system
 * irrespective of the sandbox environment — you may be doing in the test, i would have created shop in live."*
 * ⚠️⚠️ THE SHOP ID ALONE IS NOT ENOUGH: the same shop tried on test and then created on live carries the
 * same name, and a test bill in the live day's takings — or a live bill posted into a sandbox that discards it
 * — is silent either way. Two servers are two worlds. The host is the one thing that always tells them apart.
 */
function serverFolder(api) {
  let h = String(api || 'no-server');
  try { h = new URL(h).host; } catch (_) { /* not a URL — use it as written, sanitised below */ }
  const safe = h.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return safe || 'no-server';
}
const SHOP_DIR = path.join(serverFolder(cfg.api), shopFolder(cfg.key)), DIR = path.join(path.dirname(cfgFile), 'till-data', SHOP_DIR);
/**
 * ⭐ EVERY ENGINE THE COUNTER PAGE LOADS, in its order (till.html <script src="/engine/…">). The program fetches each from
 * GET /api/till/engine/:name and serves it at /engine/<name>.js; tests/till-vendor.test.js holds the three lists equal.
 * ⚠️ It was four of thirteen until 2026-09-17 — on a shop PC money, the bill-number rules, pricing and the QR were absent.
 */
/* ⭐ 'variant' joined on 2026-09-19: one product, many combinations, and what makes two of them the same
   thing to sell. A shop PC bills combinations with the line down, so it keeps the rule locally too.
   ⚠️ THE ORDER MATCHES THE PAGE'S SCRIPT TAGS, and the guard checks that — load order is load-bearing here. */
/** idem3: the page's Idempotency-Key for a money write, as the extra header cb.call sends (none when the page sent none) */
const idemHeader = (given) => (typeof given === 'string' && given ? { 'Idempotency-Key': given.slice(0, 200) } : undefined);
const ENGINE_NAMES = ['qr', 'money', 'docnumber', 'locale', 'pricing', 'offers', 'tax', 'search', 'variant', 'gs1', 'lots', 'nums', 'units', 'profilemap', 'jurisdiction', 'govcontext', 'rollup', 'verdict', 'orders', 'orderhub', 'dayopen', 'signin', 'qty', 'scalecode', 'rewards', 'screen'];
const ENGINE_RE = new RegExp('^/engine/(' + ENGINE_NAMES.join('|') + ')\\.js$');
/**
 * ── ⭐⭐ WHICH RELEASE OF EACH ENGINE THIS PC BILLS WITH (2026-09-28, the loader step) ──────────────────────────
 * Every adopted engine opens with "ADOPTED from chitbridge-engines vX.Y.Z · <name> · sha256 …". The version is read
 * off the file this program actually SERVES — the shop's fetched copy, else the kit's own — so what is reported is
 * what the page runs, not what a list says it should. Cached by file time: /api/state is read every 15 s.
 * ⚠️ false = none on this PC; 'unversioned' = a file with no release line (qr is third-party, copied not adopted).
 */
const ENGINE_V_CACHE = new Map();
function engineVersion(n) {
  const kit = path.join(__dirname, n + '.js'), file = fs.existsSync(F.engine(n)) ? F.engine(n) : (fs.existsSync(kit) ? kit : null);
  if (!file) return false;
  try {
    const t = fs.statSync(file).mtimeMs, hit = ENGINE_V_CACHE.get(file);
    if (hit && hit.t === t) return hit.v;
    /* ⚠️ a BUNDLE's first line names every part ("ADOPTED BUNDLE … tax v1.64.1 — DO NOT EDIT"); with 13 parts (7 country packs) it outgrew
       the 320 bytes read before, and the tax engine reported 'unversioned' (17 Oct). Read the head, and for a bundle take THIS engine's part. */
    const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(2048);
    const got = fs.readSync(fd, buf, 0, 2048, 0); fs.closeSync(fd);
    const head = buf.slice(0, got).toString('utf8'), line = head.split('\n')[0];
    const part = /ADOPTED BUNDLE/.test(line) && line.match(new RegExp('(?:^|[\\s+·])' + n + ' v(\\d+\\.\\d+\\.\\d+)'));
    const m = part || head.match(/ADOPTED from chitbridge-engines v(\d+\.\d+\.\d+)/), v = m ? m[1] : 'unversioned';
    ENGINE_V_CACHE.set(file, { t: t, v: v });
    return v;
  } catch (_) { return false; }
}
function engineVersions() { return Object.fromEntries(ENGINE_NAMES.map((n) => [n, engineVersion(n)])); }
/** the same, as the snapshot call carries it to the server: eng=money:1.0.0,signin:1.6.0,… */
function engineQuery() {
  const v = engineVersions(), s = Object.keys(v).filter((n) => v[n]).map((n) => n + ':' + v[n]).join(',');
  return s ? 'eng=' + encodeURIComponent(s) : '';
}
const F = {
  snapshot: path.join(DIR, 'snapshot.json'),
  series: path.join(DIR, 'series.json'),
  queue: path.join(DIR, 'queue.jsonl'),
  bills: (day) => path.join(DIR, 'bills-' + day + '.jsonl'),
  docs: (day) => path.join(DIR, 'docs-' + day + '.jsonl'),      /* receipts and despatch notes — the other two doors of a shop */
  engine: (n) => path.join(DIR, 'engine-' + n + '.js'),
  /** ⚠️ THE FLOOR, ON DISK ([TILL-178b]). A shop PC restarted at 8pm must not lose six open tables. */
  floor: path.join(DIR, 'floor.json'),
  /**
   * ⭐⭐⭐ THE SUMMARY FOLDER ([TILL-122]). Athi: *"we have to have other folder called summary, so we keep
   * one chit for every day as a summary chit."* 365 day files a year, 52 or 53 week files, 12 month files — and
   * the daily BILLS can eventually go, because the summary is folded from them and proven equal
   * (tests/rollup.test.js). This folder is the shop's long record; bills-*.jsonl is its working detail.
   */
  summary: (period, key) => path.join(DIR, 'summary', period + '-' + key + '.json'),
  summaryDir: () => path.join(DIR, 'summary'),
};
const NEW_SHOP_DIR = !fs.existsSync(DIR);
for (const d of [DIR]) if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
/* ⭐ summary/ is created up front, so an empty one reads as "nothing summarised yet" rather than as a fault */
if (!fs.existsSync(path.join(DIR, 'summary'))) fs.mkdirSync(path.join(DIR, 'summary'), { recursive: true });
/**
 * ⚠️⚠️ THE UPGRADE MUST NOT STRAND A DAY'S TAKINGS ([TILL-120]). An install that has been billing has its
 * queue — sales taken and NOT YET SENT — in the old flat `till-data/`. Ship the per-shop folder without moving
 * them and those sales are still on the disk, still unsent, and now in a folder nothing reads: money that
 * silently stops existing. So the first boot after the upgrade MOVES the flat layout into this shop's folder.
 *
 * ⚠️ ONCE, AND ONLY INTO AN EMPTY FOLDER. If this shop's folder already exists it has its own history and the
 * flat files are some OTHER shop's — the exact mixing this change exists to stop. Then they are left alone and
 * said out loud, because a folder of another shop's bills is a thing a person must decide about, not a thing a
 * program should quietly delete. [[feedback-question-is-not-an-instruction]]
 */
const flatDir = path.join(path.dirname(cfgFile), 'till-data');
try {
  /* ⚠️ isFile() IS LOAD-BEARING: till-data/ now holds one DIRECTORY per server, and those are not strays. */
  const strays = fs.existsSync(flatDir)
    ? fs.readdirSync(flatDir).filter((n) => fs.statSync(path.join(flatDir, n)).isFile())
    : [];
  if (strays.length && NEW_SHOP_DIR) {
    for (const n of strays) fs.renameSync(path.join(flatDir, n), path.join(DIR, n));
    log('moved ' + strays.length + ' file(s) from till-data/ into till-data/' + SHOP_DIR + '/ — one folder per shop from now on');
  } else if (strays.length) {
    log('NOTE: till-data/ still holds ' + strays.length + ' loose file(s) from an earlier install, and this shop (' + SHOP_DIR
      + ') already has its own folder. They have been LEFT ALONE — they may belong to a different shop. Nothing reads them.');
  }
} catch (e) { log('could not tidy the old till-data folder: ' + e.message + ' — billing is unaffected'); }

/* what the last refresh found about the kit itself — the page tells the person at the counter, in their words */
const UPDATE = { version: null, page_at: null, program_ready: false };

/**
 * ⚠️ AN UNPAIRED COUNTER SAYS SO ON THE CONSOLE TOO. The page will say it, but whoever is setting the PC up
 * is looking at this window — and a boot that looks entirely normal, then sells nothing, is the confusing one.
 */
if (!cfg.key) log('not connected to a shop yet — open http://127.0.0.1:' + PORT + ' and sign in to connect this counter');
const cb = new core.CB({ api: cfg.api, key: cfg.key, log });
cb.name = tillCfg.name || 'Till';

/* ── files, kept simple and crash-safe ─────────────────────────────────────────────────────────────────────── */
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return d; } };
/** write through a temp file: a power cut mid-write leaves the OLD file, never half a new one */
function writeJSON(f, obj) { const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(obj, null, 2)); fs.renameSync(t, f); }
const appendLine = (f, obj) => fs.appendFileSync(f, JSON.stringify(obj) + '\n');
const readLines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean); } catch (_) { return []; } };
/** the queue file as lines: the exact text of each line beside what it parses to (null for a torn line, which is kept, never dropped) */
function readQueueEntries() {
  let text = '';
  try { text = fs.readFileSync(F.queue, 'utf8'); }
  catch (e) { if (e.code !== 'ENOENT') log('queue: the queue file cannot be read (' + e.message + ')'); return []; }
  return text.split('\n').filter(Boolean).map((lineText) => ({ raw: lineText, row: parseQueueLine(lineText) }));
}
/** the row a queue line holds, or null for a torn line — which stays in the file (said once per line) and is never sent */
const TORN_SAID = new Set();
function parseQueueLine(lineText) {
  try { return JSON.parse(lineText); }
  catch (e) {
    if (!TORN_SAID.has(lineText)) { TORN_SAID.add(lineText); log('queue: a line that is not readable was kept, not sent: ' + lineText.slice(0, 60)); }
    return null;
  }
}
/**
 * ⭐ T4-02 (Fable risk 4): the send pass reads the queue, awaits the network once per row, and used to write back ONLY the
 * rows that failed — so a bill rung during those awaits (it is appended to this file at once) was erased with them.
 * Now the pass names what it SENT, and this takes exactly those lines out of a FRESH read, through a temp file and a rename.
 * Read, filter and write happen in one synchronous run, and every appender in this program is synchronous, so no line can
 * slip between them. A line this pass did not send is never touched. Returns how many lines are still queued.
 */
function removeSentFromQueue(sentRaw) {
  const toRemove = sentRaw.slice();
  const kept = readQueueEntries().filter((e) => { const at = toRemove.indexOf(e.raw); if (at < 0) return true; toRemove.splice(at, 1); return false; });
  const tmp = F.queue + '.tmp';
  fs.writeFileSync(tmp, kept.map((e) => e.raw).join('\n') + (kept.length ? '\n' : ''));
  fs.renameSync(tmp, F.queue);
  return kept.filter((e) => e.row).length;
}
/**
 * ── THE SHOP'S DAY (CTR-303) ── never the UTC day: in Sydney that turns at 10:00 or 11:00, so a report left the morning out.
 * The zone is read the way the page reads it (shopTz): the shop's own, else its pack's single zone, else this PC's.
 */
function shopZone() {
  const shop = (snapshot && snapshot.shop) || {};
  return shop.timezone || (shop.country ? packZone(shop.country) : undefined);
}
/** the pack's zone when the country has one only, read from the tax engine this PC cached — a browser file, so it is given a window */
const PACK_ZONES = new Map();
function packZone(country) {
  if (!PACK_ZONES.has(country)) {
    /* no tax engine cached yet: this PC's zone, and asked again next time */
    if (!fs.existsSync(F.engine('tax'))) return undefined;
    PACK_ZONES.set(country, readPackZone(country));
  }
  return PACK_ZONES.get(country);
}
function readPackZone(country) {
  try {
    const page = {}; page.window = page;
    require('vm').runInNewContext(fs.readFileSync(F.engine('tax'), 'utf8'), page);
    const pack = page.CBRegulation.packFor(country);
    return pack && pack.timeZones && pack.timeZones.length === 1 ? pack.timeZones[0] : undefined;
  } catch (e) { log('the pack zone of ' + country + ' could not be read, so this PC\'s zone is used: ' + e.message); return undefined; }
}
/** the shop's day of a moment, '' for no moment. ⚠️ core.js is fetched apart from this file, so an older one is lived with: this PC's own day */
function shopDay(at) {
  const zoned = core.dayInZone && (core.dayInZone(at, shopZone()) || core.dayInZone(at));
  if (zoned) return zoned;
  const local = new Date(at), pad = (n) => String(n).padStart(2, '0');
  return isNaN(local) ? '' : local.getFullYear() + '-' + pad(local.getMonth() + 1) + '-' + pad(local.getDate());
}
const today = () => shopDay(Date.now());
const dayShifted = (day, by) => new Date(Date.parse(day + 'T00:00:00Z') + by * 86400000).toISOString().slice(0, 10);
/**
 * The rows of one shop day. A file written before CTR-303 is named by the UTC day, one day either side at most: the three are
 * read and each row is placed by its own time. No file is renamed or rewritten. `file` is F.bills or F.docs.
 */
function rowsOfDay(file, day) {
  return [-1, 0, 1].flatMap((by) => {
    const name = dayShifted(day, by);
    return readLines(file(name)).filter((row) => (shopDay(row.at) || name) === day);
  });
}
/** a row is filed under the shop day of its own time */
function appendRow(file, row) { appendLine(file(shopDay(row.at) || today()), row); }
/** every row of these files under its shop day → Map(day → rows) */
function rowsByDay(file, names) {
  const out = new Map();
  names.forEach((name) => readLines(file(name)).forEach((row) => {
    const day = shopDay(row.at) || name;
    if (!out.has(day)) out.set(day, []);
    out.get(day).push(row);
  }));
  return out;
}
/** the day summaries, of this day and its neighbours, that already hold a bill of `rows` */
function summariesHolding(day, rows) {
  const near = [-1, 0, 1].map((by) => readSummary('day', dayShifted(day, by))).filter(Boolean);
  return near.filter((sum) => rows.some((row) => (sum.bill_nos || []).includes(row.no)));
}
/** the rows of a day that no written day summary holds yet: a number summed under the old UTC day is never summed again */
function unsummed(day, rows) {
  const held = new Set(summariesHolding(day, rows).flatMap((sum) => sum.bill_nos));
  return rows.filter((row) => !(row.no && held.has(row.no)));
}

/**
 * ⭐ THE NUMBER. India's GST wants a series that is continuous within a financial year and unique to the shop; a till that is offline
 * cannot ask anyone, so the series is LOCAL and the counter's id is part of it: C1/26-27/0041. Two tills never collide, and a number is
 * written to disk BEFORE the bill it belongs to, so a crash costs a gap of one rather than a duplicate.
 */
/**
 * ⭐ W1-TILL: THE YEAR LABEL IS THE DOC-NUMBER ENGINE'S, for the SHOP'S country (the snapshot's stated country, never India by default):
 * CBDoc.periodKey → India '26-27' (April–March), an unstated or unstudied country the calendar year. The engine is the copy this PC
 * cached beside the snapshot (engine-docnumber.js, ENGINE_NAMES); before the first sync there is neither, and the one rule every
 * jurisdiction agrees on — the calendar year — labels the series until the shop is known.
 */
/** the shop's own year for the roll-up: the snapshot's fy_start_month (the country pack's, N4); unstated = the calendar year, as fyOf() labels the series */
function shopYear() { return { fyStart: (snapshot && snapshot.shop && snapshot.shop.fy_start_month) || 1 }; }
function fyOf(d) {
  const country = (snapshot && snapshot.shop && snapshot.shop.country) || null;
  try {
    const docnumber = require(F.engine('docnumber'));
    if (docnumber && typeof docnumber.periodKey === 'function') return docnumber.periodKey({ country, at: d });
  } catch (e) { log('the year label fell back to the calendar year — the number engine is not cached yet: ' + e.message); }
  return String(d.getFullYear());
}
function nextNumberOf(kind){
  /* ⚠️ ONE SERIES PER KIND. A goods receipt in the middle of the sales run puts a hole in the very thing a gapless series proves. */
  /* ⭐ CN and EXP (2026-09-28): a credit note and a counter expense each keep their OWN run — never the sales series */
  /* ⭐ R (BOOKS v2, 2026-09-29): money received from a customer — its own run, tag first, never shaped like a sale number */
  const tag = (kind === 'GRN' || kind === 'DC' || kind === 'CN' || kind === 'EXP' || kind === 'R') ? kind : '';
  const file = tag ? path.join(DIR, 'series-' + tag + '.json') : F.series, fy = fyOf(new Date());
  const s = readJSON(file, { prefix: tillCfg.id, fy, next: 1 });
  if (s.fy !== fy) { s.fy = fy; s.next = 1; }
  s.prefix = tillCfg.id || s.prefix;
  const n = s.next; s.next = n + 1;
  writeJSON(file, s);
  return (tag ? tag + '/' : '') + s.prefix + '/' + fy + '/' + String(n).padStart(4, '0');
}
function nextNumber() {
  const fy = fyOf(new Date());
  const s = readJSON(F.series, null) || { prefix: tillCfg.id || 'C1', fy: fy, next: 1 };
  if (s.fy !== fy) { s.fy = fy; s.next = 1; }              /* a new year starts at 1, as the law expects */
  const n = s.next;
  s.next = n + 1;
  writeJSON(F.series, s);
  return (s.prefix || 'C1') + '/' + fy + '/' + String(n).padStart(4, '0');
}

/* ── the copy of the shop ──────────────────────────────────────────────────────────────────────────────────── */
let snapshot = readJSON(F.snapshot, null);
/* numbers handed out by /api/number and not yet recorded — /api/record accepts only these (lost on restart = a gap) */
const ISSUED = {};
let online = false;
/* ⚠️ said ONCE per spell of failure — a wrong key would otherwise fill the log every drain */
let QUEUE_SAID = false;
/**
 * ⭐⭐ THE LAST REASON THE QUEUE COULD NOT GO ([TILL-132]) — kept, not just logged, so GET /api/state can hand
 * it to the screen. A count on its own reads as patience; a count with a reason reads as a thing to do.
 */
let QUEUE_WHY = null;
/**
 * ── ⭐⭐ THE COUNTER'S OWN HEALTH, WRITTEN DOWN WHEN IT CHANGES (2026-09-28, M16 / TILL-145 as reassessed) ─────
 *
 * The watch list lives in the page, so a shop PC with its page shut was watched by nobody — and that is mostly
 * harmless (with no screen there is nobody to tell). What WAS missing is a durable record: a shop that finds a
 * stuck counter in the morning could not see WHEN it went wrong. So the program appends one line to health.jsonl
 * in the shop's own folder each time its state CHANGES — online/offline, bills waiting or not, why the queue is
 * stuck — never on every tick, and says it in its log. /api/state reports the current line and the recent ones.
 * ⚠️ Bounded: the file is trimmed to its last 500 lines once it passes 1000.
 */
let HEALTH = null;
function healthNote() {
  const queued = readLines(F.queue).length;
  const now = { online: !!online, paired: !!cfg.key, queued: queued, waiting: queued > 0,
                why: QUEUE_WHY ? QUEUE_WHY.say : null, fatal: !!(QUEUE_WHY && QUEUE_WHY.fatal) };
  const sig = [now.online, now.paired, now.waiting, now.why, now.fatal].join('|');
  if (HEALTH && HEALTH.sig === sig) { HEALTH.queued = queued; return; }
  const line = Object.assign({ at: new Date().toISOString() }, now);
  HEALTH = Object.assign({ sig: sig }, line);
  try {
    const file = path.join(DIR, 'health.jsonl');
    appendLine(file, line);
    const all = readLines(file);
    if (all.length > 1000) fs.writeFileSync(file, all.slice(-500).map((x) => JSON.stringify(x)).join('\n') + '\n');
  } catch (_) { /* the record is a courtesy — it must never stop a sale */ }
  log('health: ' + (now.online ? 'online' : 'OFFLINE') + ' · ' + (queued ? queued + ' waiting' : 'nothing waiting')
    + (now.why ? ' · ' + now.why : ''));
}

/**
 * ── ⭐⭐⭐ WHY A CALL DID NOT WORK, AND WHETHER THE LINE IS THE REASON ([TILL-117]) ──────────────
 *
 * A counter said *"offline (… 403 This key is not scoped…)"* and a person went looking at their network. The
 * server had answered in a fifth of a second to say the key was the wrong kind.
 *
 * ⚠️ THE TEST IS WHETHER AN ANSWER CAME BACK. `e.status` means the server replied — so the line is UP, and
 * the counter must not mark itself offline, because that is what makes the pill, the page and the queue all
 * behave as though there were no network.
 * ⚠⚠ AND A 401/403 NEVER FIXES ITSELF. Retrying a wrong key for ever is the silent version of this bug, so
 * it is named with the thing to do, not merely reported.
 */
function whyNot(e) {
  const msg = (e && e.message) || 'it did not work', st = e && e.status;
  if (st === 401 || st === 403) {
    /**
     * ⚠️⚠️⚠️ A 401 IS NOT ONE THING, AND GUESSING COSTS A DAY ([TILL-131]). This used to answer "wrong
     * scope, mint a till key" to every refusal — including COUNTER_CLOSED, where the scope is perfectly
     * correct and minting another key fixes nothing. Ten bills sat unsent behind that advice.
     * ⭐ THE SERVER ALREADY SAID THE TRUE THING. core.js attaches the parsed body; use its words.
     */
    const code = (e && e.body && e.body.code) || null;
    const said = (e && e.body && e.body.message) || null;
    if (code === 'COUNTER_CLOSED') {
      return { online: true, fatal: true,
        say: said || 'this counter was closed in ChitBridge. Open it again from ChitBridge › Counters, '
           + 'then sign this counter in — nothing is lost, the bills wait in this shop\'s folder.' };
    }
    /* ⚠️ enrolment, and anything else the server chose to name, is relayed rather than re-guessed */
    if (said && !/not scoped/i.test(said)) return { online: true, fatal: true, say: said };
    return { online: true, fatal: true,
      say: 'this key is not allowed to read the shop (' + st + '). Mint a key with scope "till" in ChitBridge › '
         + 'Settings › Integrations › Keys, put it in the config, and start the counter again. '
         + 'The connector\'s own key will not do — they are different scopes.' };
  }
  if (st >= 400 && st < 500) return { online: true, fatal: false, say: 'ChitBridge refused it — ' + msg };
  if (st >= 500) return { online: true, fatal: false, say: 'ChitBridge is having trouble — ' + msg + '. Billing continues from the copy on disk.' };
  if (e && e.timeout) return { online: false, fatal: false, say: 'no answer in time — ' + msg + '. Billing continues from the copy on disk.' };
  /* ⚠️ nothing came back at all: this is the only case that is really offline */
  return { online: false, fatal: false, say: 'offline (' + msg + ') — billing continues from the copy on disk' };
}

async function refresh() {
  try {
    /* ⭐ only what changed since we last looked (2026-09-08) — a 10,000-item shop must not travel every fifteen minutes */
    const since = (snapshot && snapshot.at) ? '?since=' + encodeURIComponent(snapshot.at) : '';
    /* ⭐ and which engine releases this PC bills with — the server keeps it on this counter's key (keys.claimTill) */
    const eng = engineQuery();
    const snap = await cb.call('GET', '/api/till/snapshot' + since + (eng ? (since ? '&' : '?') + eng : ''));
    if (snap && snap.shop) {
      if (snap.delta && snapshot && Array.isArray(snapshot.items)) {
        const byId = new Map(snapshot.items.map((i) => [i.item_id, i]));
        for (const id of (snap.removed || [])) byId.delete(id);      /* off the shelf, off the counter */
        for (const i of (snap.items || [])) byId.set(i.item_id, i);
        const touched = (snap.items || []).length + (snap.removed || []).length;
        snap.items = [...byId.values()];
        if (touched) log('the shop changed: ' + (snap.items || []).length + ' items now (' + touched + ' touched)');
      }
      const changed = !snapshot || snapshot.version !== snap.version;
      snapshot = snap; writeJSON(F.snapshot, snap);
      online = true;
      if (changed && !snap.delta) log('the shop was re-read: ' + (snap.items || []).length + ' items, ' + (snap.offers || []).length + ' offer(s), version ' + snap.version);
    }
    /* the engines, cached beside the snapshot — the till prices with the same code the server does.
       ⚠️ CB.call parses JSON and hands back { raw } when the body is not JSON, which is exactly what a .js file is. */
    /* ⚠️ EVERY engine the page loads (ENGINE_NAMES) — it was four of thirteen until 2026-09-17 */
    for (const [name, file] of ENGINE_NAMES.map((n) => [n, F.engine(n)])) {
      try { const r = await cb.call('GET', '/api/till/engine/' + name); const js = (r && typeof r.raw === 'string') ? r.raw : '';
        if (js.length > 500) fs.writeFileSync(file, js); }
      catch (_) { /* keep the copy we have — an engine we already hold is what makes the counter work offline */ }
    }
    /* ⭐ and the kit itself: the page is written now (nothing is running it), the program waits for the next start */
    try {
      /* live: files only SERVED, written at once — the page and the sign-in window it mounts (a byte copy of the web's); cb-words.js and strings-hi/ar.js are the web-mastered string door and packs (tillLocale 1128: the page asks with onerror, so a kit without them speaks English) */
      const up = await core.kitUpdate({ cb, dir: __dirname, log, live: ['till.html', 'signin-more-ways.js', 'signin-session.js', 'signin-ui.js', 'their-bill.js', 'counter-bill.js', 'tax-slab-ui.js', 'till-dayrep.js', 'till-slip.js', 'cb-words.js', 'strings-hi.js', 'strings-ar.js'], staged: STAGED });
      if (up) {
        UPDATE.version = up.version;
        if (up.updated.length) { UPDATE.page_at = new Date().toISOString(); log('the counter screen was updated — reload the page in the browser (F5) when you are between customers'); }
        if (up.staged.length) { UPDATE.program_ready = true; log('a newer counter program is ready — it starts being used the next time this PC starts the counter'); }
      }
    } catch (_) { /* an update is never worth a sale */ }
    return true;
  } catch (e) {
    /* ⚠️ THE SERVER ANSWERING IS NOT AN OUTAGE — see whyNot(). A 403 arriving proves the line is up. */
    const w = whyNot(e);
    online = w.online;
    log(w.say);
    return false;
  }
}

/* ── the queue: every bill leaves exactly once ─────────────────────────────────────────────────────────────── */
/**
 * ── ⚠️⚠️ THE FLAG THAT WEDGED THE QUEUE ────────────────────────────────────────────────────────────────────────
 *
 * `draining` was cleared after the loop, and `cb.call` had no deadline. A stalled connection left the await
 * pending for ever, so the loop never ended, so the flag was never cleared — and this agent never sent another
 * bill until it was restarted. Silently: nothing threw, nothing was logged, it was simply still waiting.
 *
 * ⭐ Two changes, and both are needed. The deadline in core.js means the ordinary stall now ends in a throw the
 * catch below already handles. The `finally` and the watchdog mean that whatever a deadline cannot cover — a
 * bug in here, an await that resolves never for some other reason — costs one cycle rather than the day's takings.
 */
/** the body of the points post: what the bill earned, taken from the bill as it stands */
function pointsBody(bill) {
  return {
    ref: bill.no, holder: bill.reward.holder, spend: bill.reward.spend || 0,
    net: bill.total, gross: (bill.total || 0) + (bill.saved || 0),
    count: (bill.lines || []).length,
    lines: (bill.lines || []).map((l) => ({ item_id: l.item_id, qty: l.qty, net: l.net, category: l.category })),
  };
}
/** the log line for what the server answered (nothing when it added and spent nothing) */
function logPointsAnswer(rewardAnswer) {
  if (!(rewardAnswer && (rewardAnswer.added || rewardAnswer.spent))) return;
  log('  points ' + (rewardAnswer.added ? '+' + rewardAnswer.added : '') + (rewardAnswer.spent ? ' −' + rewardAnswer.spent : '') + ' → ' + rewardAnswer.points + ' held');
}
/**
 * ⭐⭐ THE POINTS RIDE THE SAME QUEUE AS THE BILL THEY CAME FROM (2026-09-10). A counter that was offline
 * when it sold has already told the customer what they earned; this is what makes that true afterwards.
 * ⚠️ ONE QUEUE, NOT TWO — the bill and its points cannot end up on different sides of an outage, and the
 * server's unique index on (entity, ref, why, holder) means posting again after a successful counter post
 * is a no-op rather than a second award.
 * ⚠️ AND IT NEVER HOLDS THE BILL BACK. The sale is recorded before this is called; if the points post fails, that is a line
 * in the log, not a bill sent round again — sending it again would be safe but pointless, and the shop
 * would learn nothing from a queue that never empties.
 * (Lifted out of drain() whole, so the send loop stays short; nothing about it changed.)
 */
async function postPointsFor(bill) {
  if (!(bill.reward && bill.reward.holder)) return;
  try {
    const rewardAnswer = await cb.call('POST', '/api/till/reward', pointsBody(bill), undefined, { 'Idempotency-Key': 'till-reward:' + bill.no + ':agent' }); /* idem3: the points write takes one key per bill */
    logPointsAnswer(rewardAnswer);
  } catch (e3) { log('  the points for ' + bill.no + ' are not recorded yet (' + e3.message + ')'); }
}
/**
 * ⭐⭐ A REFUSAL OF THE CONTENT IS PARKED, NOT RETRIED FOR EVER (till-park, batch 1129). A 4xx that says "this entry is wrong" (400, 422, a 409 that is not
 * a duplicate) cannot come right by trying again, and the old drain kept every 4xx and sent it round on each tick: the screen said only "ChitBridge refused
 * it". Now the entry is PARKED once — stamped on its own line in queue.jsonl with the server's own words — and waits for the owner (Retry / Discard in the
 * 🩺 panel, POST /api/queue/retry · /api/queue/discard). ⚠️ NOTHING IS DROPPED: a parked entry stays in the file, counts as outstanding for the day close
 * and is kept by the purge; Discard writes the row to discarded.jsonl first.
 * ⚠️ NOT PARKED: 401 / 403 (the key — whyNot, the re-sign-in path), 408 · 425 · 429 and 5xx (transient — the ladder), and the codes whose cause can change
 * by itself (the shelf gets the price; the bill the movement belongs to arrives).
 */
const RETRY_CODES = new Set(['NO_PRICE', 'ITEM_NOT_FOUND', 'BILL_NOT_RECORDED']);
const DUPLICATE_CODES = new Set(['DUPLICATE', 'CHIT_DUPLICATE', 'ALREADY_RECEIVED']);
/** a 409 that says the shop HAS this entry already: it counts as sent (the server's own answer to a replay is 200 duplicate:true; this covers a 409 spelling of it) */
function receivedAlready(e) {
  const b = (e && e.body) || {};
  return !!e && e.status === 409 && (b.duplicate === true || DUPLICATE_CODES.has(String(b.code || '')));
}
/** does the shop's answer park the entry? only a refusal of the content, and never a duplicate */
function refusalParks(e) {
  const st = e && e.status, code = String((e && e.body && e.body.code) || '');
  return (st === 400 || st === 409 || st === 422) && !receivedAlready(e) && !RETRY_CODES.has(code);
}
/** the server's own words: the problem detail's title and detail (or the older message) */
function refusalWords(e) {
  const body = (e && e.body) || {};
  const said = titleAndDetail(String(body.title || body.error || '').trim(), String(body.detail || body.message || '').trim());
  return said || (e && e.message) || 'ChitBridge refused it';
}
/** both words when the detail does not already say the title, else the detail, else the title */
function titleAndDetail(title, detail) {
  return title && detail && detail.indexOf(title) < 0 ? title + ' — ' + detail : detail || title;
}
/** swap one queue line for another (same temp file and rename as removeSentFromQueue); false when the line is no longer there */
function replaceQueueLine(rawLine, row) {
  const entries = readQueueEntries();
  const at = entries.findIndex((x) => x.raw === rawLine);
  if (at < 0) return false;
  entries[at] = { raw: row ? JSON.stringify(row) : null, row: row };
  const kept = entries.filter((x) => x.raw !== null);
  const tmp = F.queue + '.tmp';
  fs.writeFileSync(tmp, kept.map((x) => x.raw).join('\n') + (kept.length ? '\n' : ''));
  fs.renameSync(tmp, F.queue);
  return true;
}
/** park the entry once, with the words; a re-read of the file finds it by its text */
function parkEntry(entry, e) {
  const parked = Object.assign({}, entry.row, { _parked: { at: new Date().toISOString(), status: e.status,
    code: (e.body && e.body.code) || null, why: refusalWords(e) } });
  return replaceQueueLine(entry.raw, parked) ? parked : null;
}
/** the parked entries, for /api/state and the 🩺 panel */
function parkedList() {
  return readLines(F.queue).filter((r) => r && r._parked).map((r) => ({
    no: r.no, kind: r.summary ? 'summary' : r.doc ? 'document' : r.shift ? 'shift' : r.chitBody ? (r.kind || 'note') : 'bill',
    at: r.at || null, status: r._parked.status, code: r._parked.code, why: r._parked.why, parked_at: r._parked.at }));
}
/** the owner's two answers: Retry (take the stamp off so the next send tries it) · Discard (kept in discarded.jsonl, then out of the queue) */
function parkedAnswer(no, action) {
  const entry = readQueueEntries().find((x) => x.row && x.row._parked && String(x.row.no) === String(no));
  if (!entry) return false;
  if (action === 'retry') { const row = Object.assign({}, entry.row); delete row._parked; return replaceQueueLine(entry.raw, row); }
  try { appendLine(path.join(DIR, 'discarded.jsonl'), Object.assign({ discarded_at: new Date().toISOString() }, entry.row)); } catch (e) { log('queue: entry ' + no + ' was not discarded, the copy in discarded.jsonl could not be written (' + e.message + ')'); return false; }
  return replaceQueueLine(entry.raw, null);
}
/** POST /api/send: try the queue now and say how many went, so the page can report what happened instead of guessing */
async function sendNowRoute(req, res) {
  const before = readLines(F.queue).length; await drain(); const after = readLines(F.queue).length;
  return json(res, 200, { ok: true, before: before, sent: before - after, queued: after, online: online });
}
const QUEUE_ROUTES = new Map([['/api/send', sendNowRoute], ['/api/queue/retry', queueAnswerRoute], ['/api/queue/discard', queueAnswerRoute]]);
/** the owner's answer to a parked entry: POST /api/queue/retry · /api/queue/discard (the page asks the owner first; see parkedDrop); an unreadable body names no entry, so the answer is 404 */
async function queueAnswerRoute(req, res, url) {
  let bodyText = ''; for await (const chunk of req) bodyText += chunk;
  let named = {}; try { named = JSON.parse(bodyText || '{}'); } catch (e) { log('queue answer: the body was not readable (' + e.message + '), so it names no entry'); }
  const retrying = url.pathname.endsWith('retry'), done = parkedAnswer(named && named.no, retrying ? 'retry' : 'discard');
  if (done && retrying) { try { await drain(); } catch (e) { log('queue: ' + e.message); } }
  return json(res, done ? 200 : 404, { ok: done, parked: parkedList() });
}
/** the shop's answer to one entry, when it is final: 'received' (the shop already has it, counted as sent) · 'parked' (it refused the content: parked once with its words, kept) · null (not final: whyNot decides) */
function settleRefusal(entry, bill, e) {
  if (receivedAlready(e)) { log('entry ' + bill.no + ' → already received'); return 'received'; }
  if (!refusalParks(e)) return null;
  if (parkEntry(entry, e)) log('entry ' + bill.no + ' was refused and is parked for you: ' + refusalWords(e));
  return 'parked';
}
/** why this send failed, remembered for the SCREEN and logged once for whoever is reading the window; answers whether the line is still up */
function noteWhyNot(e) {
  const w = whyNot(e);
  QUEUE_WHY = { say: w.say, fatal: !!w.fatal, online: !!w.online, code: (e && e.body && e.body.code) || null, at: new Date().toISOString() };
  if (w.fatal && !QUEUE_SAID) { QUEUE_SAID = true; log('the queue cannot be sent: ' + w.say); }
  return w.online;
}
let draining = false, drainAt = 0;
async function drain() {
  if (draining) {
    /* ⚠️ it cannot still be running: every call inside has a 2-minute deadline. A flag outliving that is stuck. */
    if (drainAt && (Date.now() - drainAt) > 300000) { log('queue: the previous send never finished — starting again'); }
    else return;
  }
  draining = true; drainAt = Date.now();
  try {
    const entries = readQueueEntries().filter((e) => e.row && !e.row._parked);   /* a parked entry waits for the owner, never retried here */
    /* ⭐ M16: the health note is taken on BOTH ways out of a drain — never inside the finally, which must stay
       a single line that clears the busy flag and nothing else (tests/snapshot-wire.test.js) */
    if (!entries.length) { try { healthNote(); } catch (_) {} return; }
    const failed = [];   /* the entries this pass could not send — they stay in the file exactly as they are */
    for (const entry of entries) {
      const bill = entry.row;
      try {
        /**
         * ⭐ THREE KINDS RIDE ONE QUEUE (2026-09-08): a bill, a receipt or despatch note, and the MOVEMENT rows that belong to an
         * order. Each row says which it is — nothing here guesses, because a wrong guess would post a goods receipt as a sale.
         * ⚠️ A movement goes to b144's deliver-lines, which writes into EVERY party's copy. That is the shared half of the claim;
         * the chit above is our own record of it. Either half may wait for the line without the other.
         */
        /**
         * ⭐⭐ A FOURTH KIND ON THE ONE QUEUE ([TILL-122]): the day, week and month summaries. Same send, same
         * retry, same backoff as a bill — and on success the LOCAL copy is stamped, which is what turns
         * "summarised" into "summarised and safely at ChitBridge" for whoever reads the folder.
         * ⚠️ THE STAMP IS WRITTEN ONLY AFTER THE SERVER ANSWERED. A record that claims to have arrived when it
         * has not is the exact failure this rollup exists to make visible. [[feedback-check-after-the-wire]]
         */
        if (bill.summary) {
          const rs = await cb.call('POST', '/api/chits/send', rollup.chitOf(bill.summary));
          const cur = readSummary(bill.summary.period, bill.summary.key) || bill.summary;
          cur.synced_at = new Date().toISOString();
          cur.chit_ref = (rs && (rs.chit_id || (rs.chit && rs.chit.chit_id))) || cur.chit_ref || null;
          writeSummary(cur);
          log('summary ' + bill.no + ' → ' + (rs && rs.duplicate ? 'already recorded' : 'recorded'));
          online = true;
          continue;
        }
        /**
         * ⭐⭐ A FIFTH KIND (2026-09-28): a credit note or an expense the PAGE built (chitOfCN / chitOfExpense in
         * till.html — one builder for both hosts, never a second copy here). Sent exactly as built; client_ref is
         * its number, so a second send after a timeout is answered with the chit it already made.
         */
        if (bill.chitBody) {
          const rc = await cb.call('POST', '/api/chits/send', bill.chitBody);
          log((({ expense: 'expense ', payment: 'payment received ' })[bill.kind] || 'credit note ') + bill.no + ' → ' + (rc && rc.duplicate ? 'already recorded' : 'recorded'));
          online = true;
          continue;
        }
        if (bill.doc) {
          const r0 = await cb.call('POST', '/api/chits/send', chitOfDoc(bill.doc));
          log((bill.doc.kind === 'receipt' ? 'receipt ' : 'despatch ') + bill.no + ' → ' + (r0 && r0.duplicate ? 'already recorded' : 'recorded'));
          const moves = movesOfDoc(bill.doc);
          if (moves) {
            try { await cb.call('POST', '/api/chits/' + moves.chit_id + '/deliver-lines', { rows: moves.rows });
                  log('  and ' + moves.rows.length + ' line(s) recorded against the order'); }
            catch (e2) { log('  the order could not be updated yet (' + e2.message + ') — the document is safe, this retries'); throw e2; }
          }
          online = true;
          continue;
        }
        const r = await cb.call('POST', '/api/chits/send', chitOf(bill));
        const id = r && (r.chit_id || (r.chit && r.chit.chit_id));
        log('bill ' + bill.no + ' → ' + (r && r.duplicate ? 'already recorded' : 'recorded') + (id ? ' (' + String(id).slice(0, 8) + ')' : ''));
        await postPointsFor(bill);
        online = true;
        QUEUE_SAID = false; QUEUE_WHY = null;   /* ⭐ it worked — say it again if it stops working */
      } catch (e) {
        /**
         * ⚠️⚠️ A REFUSED BILL IS NOT A DEAD LINE. Marking the counter offline on a 403 told the shopkeeper
         * their internet was down while their bills piled up behind a credential nobody had mentioned.
         * ⚠⚠ AND A WRONG KEY NEVER COMES RIGHT BY WAITING, so it is said out loud once rather than retried in
         * silence for ever. The bill is still kept — nothing is ever dropped.
         */
        const settled = settleRefusal(entry, bill, e);   /* ⭐ till-park: already there → sent; refused content → parked once, kept, not retried */
        if (settled) { online = true; if (settled === 'parked') failed.push(entry); continue; }
        online = noteWhyNot(e);
        failed.push(entry);                                 /* keep it; the next tick tries again */
      }
    }
    /* ⭐ T4-02: take out ONLY what this pass sent, from a fresh read — a bill rung during the sends is in the file now */
    const left = removeSentFromQueue(entries.filter((e) => failed.indexOf(e) < 0).map((e) => e.raw));
    /* ⚠️ AN EMPTY QUEUE HAS NO REASON TO BE STUCK (2026-09-28). Only a sale's success cleared QUEUE_WHY; a credit
       note, expense, document or summary 'continue'd past it, so the last outage's reason outlived its recovery. */
    if (!left) { QUEUE_WHY = null; QUEUE_SAID = false; }
    try { healthNote(); } catch (_) {}
  } catch (e) { log('queue: ' + e.message); }
  /* ⚠️ FINALLY, NOT AFTER. The old placement was reachable only if nothing above threw past its own catch —
     which is exactly the condition that cannot be relied on when the thing that fails is the network. */
  finally { draining = false; }
}

/** the bill, as the chit every other part of ChitBridge already understands */
function chitOf(bill) {
  /* a shift travels as its own chit — the same queue, a different shape */
  if (bill.shift) {
    const sh = bill.shift;
    return {
      recipients: [{ self: true, name: 'self' }], purpose: 'general',
      subject: 'Shift — ' + sh.by.name + ' — ' + shopDay(sh.to),
      manual_subject: 'Shift — ' + sh.by.name + ' — ' + shopDay(sh.to),
      client_ref: bill.no,
      business_json: { shift: sh, till: { id: tillCfg.id, name: tillCfg.name, host: os.hostname(), by: sh.by } },
      line_items: [],
    };
  }
  /* ⭐ THE TWO-SIDED COUNTER BILL (2026-10-01) — the page's billRecipients(): a customer who is a business on the rail
     (customer.entity_id, stamped by the page from the snapshot) is sent their copy; anyone else, self only */
  const to = bill.customer && bill.customer.entity_id && /^[0-9a-f-]{36}$/i.test(String(bill.customer.entity_id)) ? bill.customer : null;
  return {
    recipients: [{ self: true, name: 'self' }].concat(to ? [{ name: to.name || 'Customer', entity_id: String(to.entity_id), role: 'to', self: false }] : []),
    purpose: 'order',
    subject: 'Counter sale ' + bill.no,
    manual_subject: 'Counter sale ' + bill.no,
    client_ref: bill.no,
    business_json: {
      customer: bill.customer && bill.customer.name ? bill.customer : { name: 'Walk-in' },
      till: { id: tillCfg.id, name: tillCfg.name, host: os.hostname(), by: bill.by || null, build: bill.till_build },   /* CTR-246: the build that finished the bill (undefined = none, dropped by JSON) */
      bill_no: bill.no, billed_at: bill.at,
      catalogue_version: bill.catalogue_version || null,
      payment: { mode: (bill.payments || []).map((p) => p.how).join('+') || 'cash', paid: bill.paid, change: bill.change, parts: bill.payments || [] },
      slip: bill.kind || 'cash',
      /* ⭐ BOOKS v2 — a credit bill's terms and any owner override (the page's chitOf carries the same two) */
      terms: bill.terms || null,
      credit_override: bill.credit_override || null,
      /* ⭐⭐⭐ THE INVOICE (2026-10-02) — CBTax.determine()'s result, computed once by the page's billMoney() and arriving on
         this bill; carried UNCHANGED, never recomputed here. One shape for both hosts (tests/tax-truth.test.cjs). */
      invoice: bill.invoice || undefined,
      delivery: bill.delivery || undefined,
    },
    line_items: (bill.lines || []).map((l) => Object.assign({
      particulars: l.name, quantity: l.qty, unit: l.unit || 'piece', price: l.price, total: l.net,
    }, l.item_id ? { item_id: l.item_id } : {}, l.hsn ? { hsn: l.hsn } : {}, l.gst_rate != null ? { gst_rate: l.gst_rate } : {},
       l.off ? { offer: { off: l.save, label: l.off_label || 'Offer' } } : {})),
  };
}

/**
 * ⭐ THE SAME TWO SHAPES THE PAGE BUILDS. A receipt and a despatch note are OUR OWN chits (a till key may address nobody else), with
 * the other party named inside business_json; what actually moved travels on the ORDER, through deliver-lines, into both copies.
 * ⚠️ client_ref is the document number, so a replay after a dropped line returns the first chit instead of recording the lorry twice.
 */
function chitOfDoc(d) {
  const receipt = d.kind === 'receipt';
  const who = receipt ? ((d.vendor && d.vendor.name) || 'Not named') : ((d.against && d.against.party) || 'Customer');
  const subject = (receipt ? 'Goods received from ' : 'Despatched to ') + who + ' — ' + d.no;
  return {
    recipients: [{ self: true, name: 'self' }],
    purpose: receipt ? 'receipt' : 'delivery_note',
    subject, manual_subject: subject,
    client_ref: d.no,
    business_json: {
      doc: d.kind, doc_no: d.no, doc_at: d.at,
      till: { id: d.till, name: tillCfg.name, by: d.by || null },
      /* F11: the supplier the door picked, by id — the books' supplier for their bill (F10) */
      party: (receipt && d.vendor && d.vendor.party_id) ? { name: who, party_id: d.vendor.party_id } : { name: who },
      against: d.against || null,
      their_bill: d.their_bill || null,
      costs: d.costs || null, goods: d.goods, extras: d.extras, landed_total: d.landed_total,
      /* the input tax, as the page sends it (lib/tax-lines reads chits) */
      input_tax: d.input_tax || null,
      ref: d.ref || null, cartons: d.cartons || null, weight: d.weight || null,
      differences: (d.lines || []).filter((l) => (receipt ? l.difference : l.short > 0))
                                  .map((l) => ({ name: l.name, by: receipt ? l.difference : -l.short, reason: l.reason || null })),
    },
    line_items: (d.lines || []).map((l) => ({
      particulars: l.name, quantity: receipt ? l.counted : l.picked, unit: l.unit,
      price: receipt ? (l.rate == null ? null : l.rate) : null,
      total: receipt ? (l.value == null ? null : l.value) : null,
      /* F10: the GST rate on THEIR bill — tax-lines.invoiceFor's line key, so the books tax their bill with the one engine */
      gst_rate: (receipt && l.gst_rate != null && l.gst_rate !== '') ? Number(l.gst_rate) : undefined,
      item_data: { item_id: l.item_id || null, line_id: l.line_id || null, lot: l.lot || null, ordered: l.ordered,
                   difference: receipt ? l.difference : (l.short ? -l.short : 0), reason: l.reason || null,
                   landed: receipt ? l.landed : null, unit_cost: receipt ? l.unit_cost : null,
                   carton: receipt ? null : l.carton },
    })),
  };
}
/** what moved, against the order it was agreed on. Null when there was no order — a receipt at the door is still a receipt. */
function movesOfDoc(d) {
  if (!d.against || !d.against.chit_id) return null;
  const rows = (d.lines || [])
    .filter((l) => l.line_id && ((d.kind === 'receipt' ? l.counted : l.picked) > 0))
    .map((l) => ({ line_id: l.line_id, quantity: (d.kind === 'receipt' ? l.counted : l.picked), unit: l.unit,
                   reference: d.no, note: l.reason || null }));
  return rows.length ? { chit_id: d.against.chit_id, rows } : null;
}

/* ── the screen ────────────────────────────────────────────────────────────────────────────────────────────── */
/**
 * ⭐ A CALL WITH NO KEY — the only kind that can be made before there is one ([TILL-121]). core.CB always
 * sends X-Api-Key, which is right for every other call in this program and wrong for exactly these three.
 */
/* `extra` (2026-10-08): more headers to carry — X-Device-Id, so a device-bound person session (M05) passes the API's auth on the
   enrol that spends it, and so the pass-through of the sign-in window's calls hands the API what the page sent. */
async function noKey(method, p, body, bearer, extra) {
  const ac = new AbortController();
  const t = setTimeout(function () { ac.abort(); }, 20000);
  try {
    const h = Object.assign({ 'Content-Type': 'application/json' }, extra || {});
    if (bearer) h.Authorization = 'Bearer ' + bearer;
    const r = await fetch(String(cfg.api).replace(/\/$/, '') + p,
      { method: method, signal: ac.signal, headers: h, body: body ? JSON.stringify(body) : undefined });
    const txt = await r.text();
    let out = null; try { out = JSON.parse(txt); } catch (_) { out = { message: txt.slice(0, 200) }; }
    /* ⚠️ the refusal's BODY travels with the error — /api/signin/finish reads COUNTER_HELD off it, the pass-through relays it */
    if (!r.ok) throw Object.assign(new Error((out && out.message) || ('HTTP ' + r.status)), { status: r.status, body: out });
    return out;
  } finally { clearTimeout(t); }
}
/**
 * ⚠️⚠️ SAY WHICH WALL IT HIT. 'fetch failed' on a sign-in screen reads as "wrong password" to the person
 * typing, who then tries it three more times — when the real answer is that this PC has no internet and there
 * is nothing to retry. Same discipline as whyNot(). [[feedback-silence-is-the-bug]]
 */
function signinWhy(e) {
  const m = String((e && e.message) || e || '');
  if (e && e.name === 'AbortError') return 'ChitBridge did not answer in twenty seconds. The line may be very slow — try once more.';
  /* ⚠️ NO URL. Athi: *"no technical details are required — keep it in diagnosis, offer the solution."* The
     address of the server is not a thing a shopkeeper can act on; being offline is. */
  if (/ENOTFOUND|EAI_AGAIN|dns/i.test(m)) return 'This PC is not online. Check the internet, then try again.';
  if (/ECONNREFUSED|ECONNRESET|fetch failed|network/i.test(m)) return 'This PC could not reach the server. Check the internet, then try again.';
  if (e && e.status === 429) return 'Too many tries. Wait a minute, then ask for a new code.';
  if (e && e.status === 403) return m || 'That account is not allowed to connect a counter.';
  return m || 'Could not sign in.';
}

const PAGE = path.join(__dirname, 'till.html');
/* HX1: the site this counter's links open — connector.json `web` (kits since HX1), else learned once from the api's /health `web` */
let WEB_BASE = cfg.web ? String(cfg.web).replace(/\/+$/, '') : null;
if (!WEB_BASE && cfg.api) fetch(String(cfg.api).replace(/\/+$/, '') + '/health').then((r) => r.json()).then((j) => { if (j && j.web) WEB_BASE = String(j.web).replace(/\/+$/, ''); }).catch(() => {});
/**
 * ── ⭐⭐⭐ THE FLOOR'S MEMORY, ON THIS PC ([TILL-178b]) ──────────────────────────────────────────────────
 *
 * One set of orders for every device in the shop. It survives a restart because a counter rebooted at eight
 * o'clock with six tables open is not a recoverable situation for the people carrying the plates.
 *
 * ⚠️ IT IS NOT A CACHE OF SOMETHING IN THE CLOUD. Nothing up there knows about table 7 until the bill is rung,
 * which is the whole point: the cycle completes with the line down and the cloud learns afterwards, through the
 * same queue every sale has always used. [[feedback-never-migrate-offline-to-online]]
 */
let HUB = orderhub.create();
function floorLoad() {
  try {
    const d = JSON.parse(fs.readFileSync(F.floor, 'utf8'));
    if (d && Array.isArray(d.orders)) HUB = { orders: d.orders, seq: Number(d.seq) || 0 };
    const open = HUB.orders.filter((o) => o.state === 'open').length;
    if (open) log('the floor came back with ' + open + ' ' + (open === 1 ? 'table' : 'tables') + ' still open');
  } catch (_) { /* no floor yet is the ordinary first evening, not a fault */ }
}
/** ⚠️ settled orders are dropped on save — the BILL is the record, and the floor is only what is still working */
function floorSave() {
  try {
    HUB.orders = HUB.orders.filter((o) => o.state !== 'settled').concat(
      HUB.orders.filter((o) => o.state === 'settled').slice(-50));
    writeJSON(F.floor, { orders: HUB.orders, seq: HUB.seq, at: new Date().toISOString() });
  } catch (e) { log('the floor could not be written: ' + e.message); }
}

const send = (res, code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
const json = (res, code, obj) => send(res, code, 'application/json; charset=utf-8', JSON.stringify(obj));

/**
 * ⚠️⚠️⚠️ THIS COUNTED A REFUND AS A SALE, AND KEPT ITS MONEY IN THE DRAWER ([TILL-122]).
 *
 * It was `count: rows.length` — so a credit note counted as a sale made — and `by` only ever ADDED payments,
 * so the drawer figure was over by exactly the day's refunds. till.html was fixed for precisely this on
 * 2026-09-18 ("four figures on four screens, and three of them disagreed") and the program on the shop's PC
 * was not, so the desktop counter and the browser counter reported different takings for the same day.
 *
 * ⭐ NOW THERE IS ONE RULE, in lib/rollup.js, and the summary is folded with the same one.
 */
function todayTotals() {
  const t = rollup.totals(rowsOfDay(F.bills, today()));
  /* ⚠️ the page reads `returns` as an amount — same word, same meaning, both hosts */
  return { count: t.count, total: t.total, by: t.by, returns: t.refunds, gross: t.gross };
}

/**
 * ── ⭐⭐⭐ THE ROLLUP: DAY → WEEK → MONTH ([TILL-122]) ───────────────────────────────
 *
 * Athi: *"assuming we are summarising once per day, we have to set the status that summarised … each week
 * summarise day chit to week chit. summarise, summarise month chit, so we will have 365 chit per year, if we
 * want to check trend on weekly basis we have 52 chit, monthly trend we can look at 12 chit, that is all."*
 *
 * ⚠️⚠️ ONLY A CLOSED PERIOD IS EVER SUMMARISED. A summary of today would change after it was published, and
 * once the bills behind it are gone nobody could correct it. rollup.isClosed decides, against a clock passed
 * in, so the boundary is testable rather than whatever the machine believes at the time.
 *
 * ⚠️ AND IT IS FOLDED, NOT RE-READ. A week is built from its seven DAY summaries, which is the whole reason
 * the daily detail can eventually go — tests/rollup.test.js holds fold() equal to summarising the bills
 * directly, and that equality is the only thing that makes purging safe.
 */
function daysOnDisk() {
  try {
    return fs.readdirSync(DIR).map((n) => (/^bills-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(n) || [])[1]).filter(Boolean).sort();
  } catch (_) { return []; }
}
function readSummary(period, key) {
  try { return JSON.parse(fs.readFileSync(F.summary(period, key), 'utf8')); } catch (_) { return null; }
}
function writeSummary(sum) { writeJSON(F.summary(sum.period, sum.key), sum); return sum; }
/**
 * ⭐ WHICH PERIODS ARE ALREADY SUMMARISED ON DISK ([TILL-184]). daysOnDisk() reads the BILLS; a year is folded
 * from months long after those bills are gone, so it has to read the summary folder instead — which is exactly
 * what makes the record survive a purge.
 */
function summaryKeys(period) {
  try {
    const re = new RegExp('^' + period + '-(.+)\\.json$');
    /* ⚠️ F.summaryDir(), not a second path.join of the same folder — the two would drift the day the folder moves */
    return fs.readdirSync(F.summaryDir())
      .map((n) => (re.exec(n) || [])[1]).filter(Boolean).sort();
  } catch (_) { return []; }
}

/** GET /api/bills: every row of today with its totals, or of the last `days` shop days; newest first */
function billsAnswer(days) {
  const newest = (rows) => rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  if (days <= 1) return { day: today(), bills: newest(rowsOfDay(F.bills, today())), totals: todayTotals() };
  const since = dayShifted(today(), -days);   /* calendar days: a clock change makes one 23 or 25 hours long */
  const names = daysOnDisk().filter((name) => name >= dayShifted(since, -1));
  return { days, bills: newest([...rowsByDay(F.bills, names)].filter(([day]) => day >= since).flatMap(([, rows]) => rows)) };
}

/** every closed shop day that has bills not yet summed gets its summary, once */
function summariseDays(byDay, here, till, made) {
  for (const day of [...byDay.keys()].sort()) {
    if (!rollup.isClosed('day', day, here)) continue;        /* today is still being billed */
    if (readSummary('day', day)) continue;                   /* already done — and it is never redone */
    const rows = unsummed(day, byDay.get(day)), nos = rows.map((b) => b.no).filter(Boolean);
    if (!rows.length) continue;
    const sum = rollup.summary('day', day, rollup.totals(rows), {
      till, bills_from: nos[0] || null, bills_to: nos[nos.length - 1] || null });
    sum.bill_nos = nos; /* AJ-F-08: the bills this summary holds, so the live day counts each once (routes/till.js inFiling) */
    writeSummary(sum); queueSummary(sum); made.push('day ' + day);
  }
}

/**
 * ⚠️ ONE PASS, AND IT SAYS WHAT IT DID. Called on boot and on every refresh tick — so a shop that leaves the
 * counter on for a week still gets its days closed, and one that opens it once a month gets all of them.
 * ⚠️⚠️ IT NEVER DELETES A BILL. Purging the daily detail is a separate decision with its own floor; this
 * only ever WRITES. [[project-retention-lifecycle]]
 */
function rollUp(now) {
  const made = [];
  const till = { id: tillCfg.id, name: tillCfg.name, host: os.hostname() };
  const byDay = rowsByDay(F.bills, daysOnDisk()), here = shopDay(now);

  summariseDays(byDay, here, till, made);
  /* a day whose every bill already sits in a neighbour's summary has none of its own, and no week or month waits for it */
  const days = Array.from(new Set(summaryKeys('day').concat([...byDay.keys()].filter((d) => unsummed(d, byDay.get(d)).length)))).sort();

  /* ── weeks and months, FOLDED from what is already summarised ── */
  for (const period of ['week', 'month']) {
    const keys = Array.from(new Set(days.map((d) => rollup.keyOf(period, d))));
    for (const key of keys) {
      if (!rollup.isClosed(period, key, here)) continue;
      if (readSummary(period, key)) continue;
      const mine = rollup.daysIn(period, key, days);
      const parts = mine.map((d) => readSummary('day', d)).filter(Boolean);
      /**
       * ⚠️⚠️ A WEEK IS NOT WRITTEN UNTIL EVERY ONE OF ITS DAYS IS. A partial fold would be published as the
       * week's figure and then never corrected — and because a summary is written ONCE, the missing day would
       * be silently absent from the shop's permanent record. It simply waits for the next pass.
       */
      if (parts.length !== mine.length) continue;
      const sum = rollup.summary(period, key, rollup.fold(parts), { till, source: mine });
      writeSummary(sum); queueSummary(sum); made.push(period + ' ' + key);
    }
  }

  /**
   * ── ⭐⭐⭐ AND THE YEAR, FOLDED FROM MONTHS ([TILL-184]) ────────────────────────────────────────────────
   *
   * Athi: *"please confirm that MIS I asked for has been completed, in the sense, summing weekly, monthly,
   * yearly?"* — it was not. Day, week and month were built and proven; the year did not exist.
   *
   * ⚠️⚠️ IT FOLDS FROM MONTHS, NOT DAYS, and that is the only way it can work. A week and a month are both
   * built from days because a week straddles month boundaries and could not be built from months. A YEAR
   * cannot be built from days at all: by the time it closes, most of its days have been purged (FLOOR_DAYS),
   * which is the entire point of keeping summaries. Twelve months compose it exactly.
   *
   * ⚠️ AND IT IS THE SHOP'S OWN YEAR — the snapshot's fy_start_month (the country pack's, N4): India April–March,
   * Australia July–June. An unstated country is the calendar year, as fyOf() labels the series — never April by default.
   */
  {
    const monthsOnDisk = summaryKeys('month');
    const years = Array.from(new Set(monthsOnDisk.map((m) => rollup.keyOf('year', m + '-01', shopYear()))));
    for (const key of years) {
      if (!rollup.isClosed('year', key, here, shopYear())) continue;
      if (readSummary('year', key)) continue;
      const mine = monthsOnDisk.filter((m) => rollup.keyOf('year', m + '-01', shopYear()) === key).sort();
      /**
       * ⚠️⚠️⚠️ NOT "TWELVE OR IT WAITS", AND THE DIFFERENCE MATTERS. A week waits for all of its days because
       * those days are still arriving. A CLOSED year is not waiting for anything: no further month can ever be
       * filed under it, and the days behind any month that is missing have long since been purged. Insisting
       * on twelve would mean a shop's first financial year — which starts whenever it opened, not in April —
       * is never summarised at all, and its "Years" view stays empty for ever with nothing said.
       * ⭐ So it folds what exists and RECORDS WHICH MONTHS in `source`, which is what makes a short year
       * legible as a short year rather than as a wrong one.
       */
      const parts = mine.map((m) => readSummary('month', m)).filter(Boolean);
      if (!parts.length) continue;
      const sum = rollup.summary('year', key, rollup.fold(parts), { till, source: mine });
      writeSummary(sum); queueSummary(sum); made.push('year ' + key);
    }
  }
  /* ⭐ ONE DRAIN, once everything is written — see the note in queueSummary */
  if (made.length) { log('summarised: ' + made.join(', ')); drain().catch(() => {}); }
  return made;
}

/**
 * ⚠️ THE SAME QUEUE AS A BILL, deliberately. Athi: *"the same format as in the server."* A summary is a chit,
 * it waits out an outage exactly as a sale does, and it is retried by the same drain with the same backoff.
 * A second rail for summaries would be a second thing to go wrong on the day the line is bad.
 * [[feedback-stay-in-the-construct]]
 */
function queueSummary(sum) {
  /**
   * ⚠️⚠️ IT DOES NOT DRAIN HERE, AND THAT IS DELIBERATE. It used to, and drain() is guarded by a `draining`
   * flag while reading the queue ONCE at the top — so queueing eight summaries in a loop sent the first and
   * left seven waiting for the twenty-second tick. rollUp() drains once when it has written them all.
   */
  appendLine(F.queue, { no: rollup.refOf(sum), at: sum.summarised_at, summary: sum });
}

/**
 * ── ⚠️⚠️⚠️ THE PURGE — THE ONLY CODE IN THIS PROGRAM THAT DESTROYS A RECORD OF MONEY ([TILL-123]) ──
 *
 * Athi: *"after a certain days, we don't need to refer the daily chit data"* → *"do the purge with a floor of
 * 90 days."*
 *
 * ⭐ THE DECISION IS NOT MADE HERE. lib/rollup.planPurge() decides, from inputs this function gathers, and it
 * is a pure function with fifteen guarded cases behind it. This half only reads the folder and unlinks. That
 * split is deliberate: the rule that decides whether a sale may be deleted should be testable without a disk.
 *
 * ⚠️ A DAY GOES ONLY IF ALL FIVE HOLD: past the floor · summarised · that summary synced · nothing of that
 * day still queued · its week and month summarised and synced too. See planPurge for why each one is there.
 */
function queuedDays() {
  /**
   * ⚠️⚠️ WHICH DAYS STILL HAVE SOMETHING UNSENT. A bill is written to bills-<day>.jsonl AND to the queue;
   * it leaves the queue only when ChitBridge has it. So a day named here is a day ChitBridge has not fully
   * seen, and its detail must not be deleted whatever its age.
   * ⚠️ SUMMARY ROWS ARE SKIPPED ON PURPOSE — their `at` is when they were folded, not the day they describe,
   * so counting them would block the wrong day (and never the right one).
   */
  const out = new Set();
  for (const row of readLines(F.queue)) {
    if (row && row.summary) continue;
    const at = row && row.at ? shopDay(row.at) : null;
    if (at) out.add(at);
  }
  return out;
}

/** ⭐ the DRY RUN — what would go, and for everything else, why not. Deletes nothing. */
function purgePlan(now) {
  const byDay = rowsByDay(F.bills, daysOnDisk());
  /* a day with no summary of its own, all of whose bills sit in a neighbour's, is as safe as that summary (an unsent one first) */
  const summaryOf = (period, key) => {
    const own = readSummary(period, key);
    if (own || period !== 'day' || !byDay.has(key) || unsummed(key, byDay.get(key)).length) return own;
    const holders = summariesHolding(key, byDay.get(key));
    return holders.find((sum) => !sum.synced_at) || holders[0] || null;
  };
  return rollup.planPurge({
    days: [...byDay.keys()],
    summaryOf,
    queuedDays: queuedDays(),
    floorDays: tillCfg.keepDays,
    now: shopDay(now || Date.now()),
  });
}
/** the file names (bills or documents) old enough to go: every row in BOTH files of the name belongs to a day that is due */
function filesDue(plan) {
  const bills = rowsByDay(F.bills, daysOnDisk()), queued = queuedDays(), due = new Set(plan.due);
  const free = (day) => due.has(day) || (!bills.has(day) && day < plan.cutoff && !queued.has(day));
  return daysOnDisk().filter((name) => name < plan.cutoff
    && readLines(F.bills(name)).concat(readLines(F.docs(name))).every((row) => free(shopDay(row.at) || name)));
}

/**
 * ── ⭐⭐ shifts.jsonl IS BOUNDED, ON THE SAME FLOOR AS EVERYTHING ELSE ([TILL-174], BACKLOG TILL-134) ──────
 *
 * *"ALSO UNBOUNDED: `shifts.jsonl` appends forever and no purge touches it. A shift is a day-level fact —
 * fold it into the day summary and let it go with the day."*
 *
 * It is small — one line per hand-over — so this is not about disk. It is about the rule being whole: a
 * counter that bounds its bills and quietly keeps one file for ever has a rule with an exception in it, and
 * the exception is the thing that is still growing on the oldest machine in the shop.
 *
 * ⚠️⚠️ THE SAME FLOOR, THE SAME REASON. purgePlan() already refuses to drop a day that has not been
 * summarised AND sent; a shift line is trimmed only when the day it belongs to has passed that same test. A
 * shift is who handled the cash, so it is never dropped on a looser rule than the bills it covers.
 */
function purgeShifts(cutoff) {
  const f = path.join(DIR, 'shifts.jsonl');
  let rows = [];
  try { if (!fs.existsSync(f)) return { kept: 0, dropped: 0 }; rows = readLines(f); }
  catch (_) { return { kept: 0, dropped: 0 }; }
  /* ⚠️ a line we cannot read the date of is KEPT. Unparseable is not the same as old. */
  const keep = rows.filter((r) => {
    const d = shopDay((r && (r.to || r.from)) || '');
    return !d || d >= cutoff;
  });
  if (keep.length === rows.length) return { kept: keep.length, dropped: 0 };
  try {
    fs.writeFileSync(f, keep.map((r) => JSON.stringify(r)).join('\n') + (keep.length ? '\n' : ''));
  } catch (e) { log('could not trim shifts.jsonl: ' + e.message); return { kept: rows.length, dropped: 0 }; }
  return { kept: keep.length, dropped: rows.length - keep.length };
}

/**
 * ⚠️⚠️ AND THE SWEEP. It runs after rollUp() on the same tick, so a day can never be deleted in the same
 * pass that would have summarised it — the summary is written and SENT first, and only a later run, at least
 * ninety days afterwards, can remove the detail behind it.
 * ⚠️ EVERY DELETION IS NAMED IN THE LOG. This is the one place where being quiet would be indefensible.
 */
function purgeOld(now) {
  const plan = purgePlan(now);
  const gone = [];
  for (const d of filesDue(plan)) {
    try { fs.unlinkSync(F.bills(d)); gone.push(d); }
    catch (e) { log('could not remove the bills of ' + d + ': ' + e.message); }
    /* ⚠️ the day's DOCUMENTS go with it — same day, same floor, same proof; absent is not an error */
    try { if (fs.existsSync(F.docs(d))) fs.unlinkSync(F.docs(d)); }
    catch (e) { log('could not remove the documents of ' + d + ': ' + e.message); }
  }
  if (gone.length) {
    log('purged the detailed bills of ' + gone.length + ' day(s) older than ' + plan.floor + ' days ('
      + gone[0] + (gone.length > 1 ? ' … ' + gone[gone.length - 1] : '') + ') — their summaries are kept and were sent');
  }
  /* ⭐ the shift lines go with the days they describe — one floor, no exceptions ([TILL-174]) */
  const sh = purgeShifts(plan.cutoff);
  if (sh.dropped) log('trimmed ' + sh.dropped + ' shift line(s) older than ' + plan.floor + ' days; ' + sh.kept + ' kept');
  return { purged: gone, kept: plan.kept, floor: plan.floor, cutoff: plan.cutoff, shifts: sh };
}

/**
 * ⭐⭐ WHAT IS WAITING, BY KIND ([TILL-137]). One queue carries four different things and the count alone made
 * the health page contradict itself. Each row says which it is; nothing here guesses.
 */
function queueKinds() {
  const out = { bill: 0, document: 0, shift: 0, summary: 0 };
  let oldest = null;
  for (const r of readLines(F.queue)) {
    const k = r && r.summary ? 'summary' : r && r.doc ? 'document' : r && r.shift ? 'shift' : 'bill';
    out[k] = (out[k] || 0) + 1;
    if (r && r.at && (!oldest || String(r.at) < oldest)) oldest = String(r.at);
  }
  return { by: out, oldest: oldest };
}

/** ⭐ what is summarised and what has reached the server — the status Athi asked to be able to see */
function summaryState() {
  let files = [];
  try { files = fs.readdirSync(F.summaryDir()); } catch (_) { files = []; }
  /* ⚠️ THE PERIODS COME FROM THE ENGINE ([TILL-184]). This counted day, week and month from a hand-written
     list, so the year was invisible here from the moment it existed — a summary sitting unsent on disk that
     the status panel swore was not there. [[feedback-silence-is-the-bug]] */
  const out = { unsent: 0, last: null };
  rollup.PERIODS.forEach((p) => { out[p] = 0; });
  const re = new RegExp('^(' + rollup.PERIODS.join('|') + ')-(.+)\\.json$');
  for (const f of files) {
    const m = re.exec(f);
    if (!m) continue;
    out[m[1]]++;
    const sum = readSummary(m[1], m[2]);
    if (sum && !sum.synced_at) out.unsent++;
    if (m[1] === 'day' && (!out.last || m[2] > out.last)) out.last = m[2];
  }
  return out;
}

/**
 * ── ⚠️⚠️⚠️ ONLY THIS COUNTER'S OWN PAGE MAY WRITE TO IT (critic review C1, 2026-09-29) ──────────────────────────
 *
 * Listening on 127.0.0.1 keeps other MACHINES out, not other WEBSITES. Any page open in the shop PC's browser could
 * POST here — the program read the body as JSON whatever its type — and the review did it: a ₹9,999 bill landed in
 * the day's bills and the queue, and a forced sign-out took the key out of connector.json. And a site that points
 * its own name at 127.0.0.1 (DNS rebinding) is "same-origin" to itself and could read the answers too.
 * ⭐ TWO CHECKS, BEFORE ANY ROUTE:
 *   · the Host must be this program's own address — a rebinding site sends ITS name, and is refused;
 *   · a write (anything but GET/HEAD) must carry no Origin (a local tool — a test, curl) or this program's own.
 *     Every browser sends Origin on a POST, and a page cannot forge it.
 * The page's own calls are unaffected — same origin, same host. tests/till-origin.test.cjs drives both refusals.
 */
function ownHost(h) { const v = String(h || '').toLowerCase(); return v === '127.0.0.1:' + PORT || v === 'localhost:' + PORT; }
function ownOrigin(o) { return o === 'http://127.0.0.1:' + PORT || o === 'http://localhost:' + PORT; }
function foreignRequest(req) {
  if (!ownHost(req.headers.host)) return 'this is not the counter at ' + String(req.headers.host || '(no host)');
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin && !ownOrigin(req.headers.origin))
    return 'only this counter’s own page may change it';
  return null;
}

/* ⭐ the files the kit carries a byte copy of and serves at the web's own path: [file, what it is called when it is missing]. The sign-in window; FX-F10W2 the ONE comparison of their bill total (api lib/their-bill.js); CTR-161 the ask-once rate menu (web public/app/tax-slab-ui.js), so the page's onerror hook never fires offline */
const KIT_SERVED = {
  '/app/signin-more-ways.js': ['signin-more-ways.js', 'the provider sign-in'], '/app/signin-session.js': ['signin-session.js', 'the sign-in session'],
  '/app/signin-ui.js': ['signin-ui.js', 'the sign-in window'],
  '/app/their-bill.js': ['their-bill.js', 'the bill check'],
  '/app/tax-slab-ui.js': ['tax-slab-ui.js', 'the rate menu'], '/app/till-dayrep.js': ['till-dayrep.js', 'the day report'], '/app/till-slip.js': ['till-slip.js', 'the bill slip'], '/app/cb-words.js': ['cb-words.js', 'the string door'], '/app/strings-hi.js': ['strings-hi.js', 'the Hindi pack'], '/app/strings-ar.js': ['strings-ar.js', 'the Arabic pack']
};
function serveKitFile(res, served) {
  const file = path.join(__dirname, served[0]);
  if (!fs.existsSync(file)) return send(res, 503, 'text/plain', '// ' + served[1] + ' is not in this kit yet — update the kit while online');
  return send(res, 200, 'application/javascript; charset=utf-8', fs.readFileSync(file, 'utf8'));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const refused = foreignRequest(req);
  if (refused) { log('refused a request from outside this counter (' + req.method + ' ' + url.pathname + '): ' + refused); return json(res, 403, { message: refused }); }
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html'))
      return send(res, 200, 'text/html; charset=utf-8', fs.readFileSync(PAGE, 'utf8'));

    /* ⭐ HX1 · THE PAGE'S CONFIG, FROM THIS PC'S connector.json — the same /config.js the web serves from its deploy config: the api
       this counter talks to, and the site its "open ChitBridge" link opens (connector.json `web`, else what the api's /health says). */
    if (req.method === 'GET' && url.pathname === '/config.js')
      return send(res, 200, 'application/javascript; charset=utf-8',
        'window.CB_API = ' + JSON.stringify(String(cfg.api || '').replace(/\/+$/, '')) + ';\nwindow.CB_WEB = ' + JSON.stringify(WEB_BASE || null) + ';\n');

    /**
     * ⭐ THE ONE SIGN-IN WINDOW (2026-10-08, DECISIONS: CBSignin mounts on index · till · CB Accounts · CB CRM). The page loads it at
     * the same path the web serves it from; here it is the kit's byte copy of web public/app/signin-ui.js (scripts/vendor-till.cjs),
     * refreshed by the kit update like till.html (core.kitUpdate live:[]). Not an engine: nothing fetches it per shop.
     */
    if (req.method === 'GET' && KIT_SERVED[url.pathname]) return serveKitFile(res, KIT_SERVED[url.pathname]);

    if (req.method === 'GET' && ENGINE_RE.test(url.pathname)) {
      const n = url.pathname.split('/')[2].replace('.js', '');
      /**
       * ⚠️⚠️ AN UNPAIRED PC HAS NO ENGINES — it fetches them WITH its key, into its shop's folder — and the one
       * screen it must show is the sign-in, which runs on lib/signin.js (2026-09-28: one sign-in for both hosts;
       * the shop PC's own connect dialog, which needed no engine, was retired). So the kit CARRIES the engines
       * it needs before it has a shop, adopted like rollup/orders/orderhub, and serves its own copy until the
       * shop's fetched one exists. The shop's copy always wins once there is one.
       */
      const kitCopy = path.join(__dirname, n + '.js');
      const file = fs.existsSync(F.engine(n)) ? F.engine(n) : (ENGINE_NAMES.indexOf(n) >= 0 && fs.existsSync(kitCopy) ? kitCopy : null);
      if (!file) return send(res, 503, 'text/plain', '// the engine has not been fetched yet — press Refresh while online');
      return send(res, 200, 'application/javascript; charset=utf-8', fs.readFileSync(file, 'utf8'));
    }

    /**
     * ── ⭐⭐⭐ THE FLOOR ([TILL-178b]) ────────────────────────────────────────────────────────────────────
     *
     * Athi: *"how do we prove without internet the entire cycle works, as a local network?"*
     *
     * Four routes, and between them they are the whole answer. A waiter's phone, a kitchen screen and this PC
     * all speak to these and to nothing else; the cloud is not in the path, which is why pulling the cable out
     * changes nothing on the floor. What the cloud gets is the BILL, through the same queue every sale uses.
     *
     * ⚠️ NO KEY IS CHECKED HERE, DELIBERATELY. The shop's own wifi is the boundary, exactly as it is for the
     * printer and the cash drawer — and a floor that stops working because a key expired at 9pm is worse than
     * one a neighbour could theoretically reach. This is also why it stays OFF unless a shop turns it on.
     */
    if (url.pathname === '/floor/since' && req.method === 'GET') {
      return json(res, 200, orderhub.since(HUB, url.searchParams.get('seq')));
    }
    if (url.pathname === '/floor/queue' && req.method === 'GET') {
      return json(res, 200, { station: url.searchParams.get('station') || null,
                              lines: orderhub.queue(HUB, url.searchParams.get('station')) });
    }
    if (url.pathname === '/floor/do' && req.method === 'POST') {
      let raw = ''; for await (const c of req) raw += c;
      let msg = null; try { msg = JSON.parse(raw || '{}'); } catch (_) { return json(res, 400, { ok: false, why: 'that was not readable' }); }
      const out = orderhub.apply(HUB, msg);
      /* ⚠️ WRITTEN BEFORE THE ANSWER GOES BACK. A device told "yes" about a round this PC then forgot on a
         power cut is the one failure a kitchen can never reconcile. [[feedback-silence-is-the-bug]] */
      if (out.ok) floorSave();
      return json(res, out.ok ? 200 : 409, out);
    }
    /** ⭐ what a device asks before it trusts any of the above — and the counter's own health panel reads it too */
    if (url.pathname === '/floor' && req.method === 'GET') {
      return json(res, 200, { on: true, till: tillCfg.id, orders: HUB.orders.length, seq: HUB.seq,
                              open: HUB.orders.filter((o) => o.state === 'open').length,
                              /* ⭐ stated plainly, because this is the sentence the whole question turns on */
                              cloud: 'not in the path — the floor is served by this PC' });
    }

    /* ⭐ the open orders, straight through — a device holds no copy, because an order changes while you are working it */
    if (req.method === 'GET' && url.pathname === '/api/tasks') {
      const kind = url.searchParams.get('kind') === 'receive' ? 'receive' : 'despatch';
      try { return json(res, 200, await cb.call('GET', '/api/till/tasks?kind=' + kind)); }
      catch (e) { return json(res, 200, { tasks: [], offline: true, why: e.message }); }
    }

    /**
     * ⭐⭐ A RECEIPT OR A DESPATCH NOTE (2026-09-08). The number first, then the file, then the queue — the same order as a bill, so
     * a crash costs a gap and never a duplicate. The movement rows, when the document was against an order, are queued SEPARATELY:
     * they go to b144's deliver-lines, which writes into every party's copy, and either half may wait for the line without the other.
     */
    /**
     * ── ⭐⭐⭐ RETURNS AND EXPENSES ON THE SHOP PC (2026-09-28) ─────────────────────────────────────────────────
     *
     * The shop PC could not issue a credit note or record an expense at all — AgentHost had neither, so the page
     * hid Return and Expense on the primary deployment. Two routes, one job each:
     *   POST /api/number  { kind: 'CN' | 'EXP' }  → the next number in that kind's OWN series (written to disk first)
     *   POST /api/record  { doc, chitBody }       → the document into the day's file + its chit onto the queue
     * ⭐ THE PROGRAM OWNS THE NUMBER, THE PAGE OWNS THE CHIT. Numbering stays where every other number on this PC
     * is issued (crash = a gap, never a duplicate); the chit is built by the page's own chitOfCN/chitOfExpense, so
     * there is one builder for both hosts.
     * ⚠️ /api/record accepts only a number THIS program issued for that kind — a record cannot invent its own.
     */
    if (req.method === 'POST' && url.pathname === '/api/number') {
      let raw = ''; for await (const c of req) raw += c;
      const b = JSON.parse(raw || '{}');
      if (b.kind !== 'CN' && b.kind !== 'EXP' && b.kind !== 'R') return json(res, 400, { ok: false, message: 'only a credit note (CN), an expense (EXP) or a payment received (R) is numbered here' });
      const no = nextNumberOf(b.kind);
      ISSUED[no] = b.kind;
      return json(res, 200, { ok: true, no: no });
    }
    if (req.method === 'POST' && url.pathname === '/api/record') {
      let raw = ''; for await (const c of req) raw += c;
      const b = JSON.parse(raw || '{}');
      const doc = b.doc || {}, chitBody = b.chitBody || null;
      const want = doc.kind === 'credit_note' ? 'CN' : doc.kind === 'expense' ? 'EXP' : doc.kind === 'payment' ? 'R' : null;
      if (!want) return json(res, 400, { ok: false, message: 'only a credit note, an expense or a payment received is recorded here' });
      if (!doc.no || ISSUED[doc.no] !== want) return json(res, 400, { ok: false, message: 'that number was not issued by this counter for a ' + ({ CN: 'credit note', EXP: 'expense', R: 'payment received' })[want] });
      if (!chitBody || chitBody.client_ref !== doc.no) return json(res, 400, { ok: false, message: 'the record and its chit do not carry the same number' });
      delete ISSUED[doc.no];
      const rec = Object.assign({ at: new Date().toISOString(), till: tillCfg.id, catalogue_version: snapshot && snapshot.version }, doc);
      /* THE FILE, THEN THE QUEUE — the same order a bill keeps.
         ⚠️⚠️ A PAYMENT RECEIVED IS NOT A SALE: it goes to the day's DOCUMENTS file, never the bills file, which the day's
         totals read row by row as sales (BOOKS v2, 2026-09-29). */
      appendRow(want === 'R' ? F.docs : F.bills, rec);
      appendLine(F.queue, { no: rec.no, at: rec.at, kind: rec.kind, chitBody: chitBody });
      drain().catch(() => {});
      return json(res, 200, { ok: true, bill: rec, today: todayTotals() });
    }

    if (req.method === 'POST' && url.pathname === '/api/doc') {
      let raw = ''; for await (const c of req) raw += c;
      const d = JSON.parse(raw || '{}');
      if (!d || !Array.isArray(d.lines) || !d.lines.length) return json(res, 400, { error: 'a document needs at least one line' });
      const kind = d.kind === 'despatch' ? 'despatch' : 'receipt';
      const doc = Object.assign({ no: nextNumberOf(kind === 'receipt' ? 'GRN' : 'DC'), at: new Date().toISOString(),
                                  till: tillCfg.id, catalogue_version: snapshot && snapshot.version }, d, { kind });
      appendRow(F.docs, doc);
      appendLine(F.queue, { no: doc.no, at: doc.at, doc: doc });
      drain().catch(() => {});
      return json(res, 200, { ok: true, doc: doc });
    }

    /**
     * ⭐⭐ THE PRINTER (2026-09-08). Three things the browser cannot do: say what printers this PC has, send a bill straight to one
     * without a dialog, and cut the paper afterwards.
     * ⚠️ A USB thermal printer with no driver installed does not appear in the list, however well the cable is plugged in — so the
     * screen can tell the shopkeeper which of the two problems they actually have.
     */
    /**
     * ── ⭐⭐⭐ SIGNING IN, WHICH IS HOW A COUNTER GETS ITS KEY ([TILL-121]) ─────────────────
     *
     * Athi: *"we should be able to login to a shop using this desktop app?"* — and *"if we tie each app with
     * the user id then they should be able to login using the same user id / password combination / OTP?"*
     *
     * ⭐ THE SAME SIGN-IN AS THE WEB: /api/entities/register sends the OTP, /verify returns a session. The
     * session is then spent immediately on POST /api/till/enrol and never kept — what is kept is the key.
     * ⚠️⚠️ WHICH IS THE WHOLE POINT. A session expires and needs the network to renew; a counter that must
     * reach the server to open cannot bill on a morning the line is down, and billing with the line down is
     * what this application is FOR. Sign in once, hold a key for a year, never sign in again.
     *
     * ⚠️ THESE TWO ROUTES CARRY NO KEY, deliberately — they run before there is one. All they can do is ask
     * ChitBridge to send a code to an address, and hand a code back. Neither reads shop data.
     */
    /**
     * ── ⚠️⚠️⚠️ SIGNING OUT — THE DAY'S MONEY GOES FIRST ([TILL-127]) ────────────────────
     *
     * Athi: *"if they are signing out, then that also has to be synced — or the couldn't sync due to network
     * has to be informed, and close the shop."*
     *
     * ⚠️⚠️ A COUNTER SIGNED OUT WITH BILLS STILL WAITING IS THE WORST STATE THIS PROGRAM CAN REACH. The
     * queue can only be sent with the key that took the sales, so forgetting the key strands them. That is the
     * same shape as the re-pairing fault that once left five abandoned stores on one device — except deliberate.
     *
     * ⭐ SO IT DRAINS FIRST, AND REFUSES BY DEFAULT. Only an explicit `force` — which the page asks for in
     * words, with the number in front of the person — signs out over unsent work.
     *
     * ⭐⭐ AND NOTHING IS DELETED, WHICH IS WHAT MAKES EVEN A FORCED SIGN-OUT RECOVERABLE. The key is removed
     * from connector.json; the shop's folder stays exactly where it is. Because [TILL-120] names that folder
     * after the shop rather than the key, signing back in to the SAME shop re-opens the SAME folder and the
     * queue picks up where it left off. Say so, or a shopkeeper will think the sales are gone.
     */
    if (req.method === 'POST' && url.pathname === '/api/signout') {
      let raw = ''; for await (const c of req) raw += c;
      const b = JSON.parse(raw || '{}');
      if (!cfg.key) return json(res, 200, { ok: true, already: true, message: 'This counter was not signed in to a shop.' });
      const shop = keyShop(cfg.key);
      const name = (shop && (shop.name || shop.bridge_id)) || 'the shop';

      /* ⚠️ ONE LAST ATTEMPT, ALWAYS — even when forcing, because the best outcome is that there is nothing left */
      let left = readLines(F.queue).length;
      if (left) { try { await drain(); } catch (_) {} left = readLines(F.queue).length; }

      if (left && !b.force) {
        /**
         * ⚠️ IT SAYS WHAT IS WAITING AND WHY IT COULD NOT GO. `online` is set by the drain's own classifier
         * (whyNot), so "the line is down" and "the key is refused" are not reported as the same thing — they
         * need different actions from whoever is reading.
         */
        return json(res, 200, { ok: false, queued: left, online: online, shop: name,
          message: left + ' bill(s) from this counter have not reached the server yet'
            + (online ? ', and ChitBridge is refusing them' : ' because this PC is offline') + '.' });
      }

      /**
       * ⚠️⚠️ MERGE-PATCH, and DELETE the key rather than blanking it. A `key: ""` would read as a key to
       * every check that tests truthiness and as a config error to loadConfig. Everything else on this PC — the
       * Tally paths, the printer, the counter id — survives untouched. [[feedback-partial-writes-merge-patch]]
       */
      const cfgNow = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      delete cfgNow.key;
      writeJSON(cfgFile, cfgNow);
      log('signed out of ' + name + (left ? ' with ' + left + ' bill(s) still unsent — they stay in ' + SHOP_DIR : '')
        + ' — the folder is kept, so signing back in resumes it');
      json(res, 200, { ok: true, left: left, shop: name, folder: SHOP_DIR, restarting: true,
        message: left
          ? left + ' bill(s) are still waiting. They are kept in this shop\u2019s own folder — sign back in to '
            + name + ' on this PC and they will go.'
          : 'Everything reached the server. This counter is signed out of ' + name + '.' });
      /* ⚠️ restart for the same reason the sign-in does: DIR was chosen at boot from the key this no longer has */
      setTimeout(function () { log('restarting — this counter is no longer signed in to a shop'); process.exit(0); }, 400);
      return;
    }

    /**
     * ── ⭐⭐⭐ A PERSON SIGNING IN, FORWARDED ([TILL-183] → CBSignin, 2026-10-08) ─────────────────────────
     *
     * Athi: *"yes please, it has to work end to end."*
     *
     * The counter page mounts the ONE sign-in window (CBSignin, /app/signin-ui.js), which posts /api/signin/ask,
     * /verify and /pin. Served from the cloud those reach the API directly; served from this program the page's
     * origin is 127.0.0.1, which the API's CORS allowlist refuses — so these three are PASSED THROUGH, byte for
     * byte: the body as sent, the status as answered, Authorization and X-Device-Id carried, nothing decided here.
     * (The old /api/entities/register|verify forwarding went with the page's own sign-in form.)
     *
     * ⚠️ NOT THE SAME AS /api/signin/start|finish BELOW. Those pair this DEVICE and walk away with a KEY ([TILL-121]).
     * These carry a person's id to the shop and bring back who they are. Different acts, different routes.
     * ⚠️⚠️ NO KEY IS ATTACHED, deliberately: signing in is what happens BEFORE anybody has one, and sending
     * this counter's key with somebody's user id would tie the two together in a record neither asked for.
     * ⚠️ tests/till-origin.test.cjs: only the counter's own page may write to this program — same as every POST here.
     */
    if (req.method === 'POST' && (url.pathname === '/api/signin/ask' || url.pathname === '/api/signin/verify' || url.pathname === '/api/signin/pin')) {
      let raw = ''; for await (const c of req) raw += c;
      let body = null;
      try { body = JSON.parse(raw || '{}'); } catch (_) { return json(res, 400, { message: 'That was not readable.' }); }
      const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '') || null;
      const dev = String(req.headers['x-device-id'] || '').trim();
      try {
        return json(res, 200, await noKey('POST', url.pathname, body, bearer, dev ? { 'X-Device-Id': dev } : null));
      } catch (e) {
        /* ⚠️ THE SHOP'S OWN REFUSAL MUST SURVIVE THE TRIP, status and body alike — CHOOSE_IDENTITY (409), NO_ACCOUNT, a wrong
           code and a dead line are different answers, and the window (CBSignin) reads the code and the sentence the server chose. */
        const code = Number(e && e.status) || 0;
        return json(res, code || 502, (e && e.body && typeof e.body === 'object') ? e.body : { message: (e && e.message) || 'Could not reach ChitBridge.' });
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/signin/start') {
      let raw = ''; for await (const c of req) raw += c;
      const b = JSON.parse(raw || '{}');
      const who = String(b.email || b.user_id || '').trim();
      if (!who) return json(res, 400, { ok: false, message: 'Type the email address or User ID you use for ChitBridge.' });
      try {
        /* ⚠️ mode 'login' (2026-10-06, SW-0): without it the server REGISTERS an unknown e-mail as a new business — a typo
           at the shop PC created a shop. A sign-in never registers; an unknown address is refused in words. */
        /* M01: the body is built by CBSignin.ask() — the one place that adds mode:'login' — never by hand here. */
        const asked = CBSignin.ask(who);
        if (!asked.ok) return json(res, 200, { ok: false, message: asked.why });
        const out = await noKey('POST', '/api/entities/register', asked.body);
        /**
         * ⚠️ THE SERVER DECIDES WHETHER A CODE WAS SENT, not this program. `dev_otp` comes back only from a
         * test server — lib/dev-otp.js refuses to leak it anywhere else — and passing it through is what lets
         * a counter be set up end to end against test without a mailbox.
         */
        return json(res, 200, { ok: true, sent: true, dev_otp: (out && out.dev_otp) ? String(out.dev_otp) : null,
          message: 'ChitBridge has sent a 6-digit code to ' + who + '.' });
      } catch (e) { return json(res, 200, { ok: false, message: signinWhy(e) }); }
    }

    if (req.method === 'POST' && url.pathname === '/api/signin/finish') {
      let raw = ''; for await (const c of req) raw += c;
      const b = JSON.parse(raw || '{}');
      const who = String(b.email || b.user_id || '').trim();
      const otp = String(b.otp || '').replace(/[^0-9]/g, '');
      /**
       * ⭐ OR A SESSION THE PAGE ALREADY HOLDS (2026-09-28). A person from ANOTHER shop signing in at this counter
       * switches it to their shop (till.html usignOtherShop) — they have just proved who they are through the
       * forwarded /api/entities/verify, and asking for a second code for the same proof is asking twice. The
       * session is spent on /api/till/enrol exactly as below and kept nowhere; the server still decides whose
       * shop that key opens.
       */
      const given = typeof b.token === 'string' && b.token ? b.token : null;
      if (!given && otp.length !== 6) return json(res, 400, { ok: false, message: 'The code is six digits.' });
      try {
        let vbody = null;
        if (!given) { const v = CBSignin.verify(who, otp); if (!v.ok) return json(res, 200, { ok: false, message: v.why }); vbody = v.body; }
        const vr = given ? { token: given } : await noKey('POST', '/api/entities/verify', vbody);
        const token = vr && (vr.token || vr.access_token);
        if (!token) return json(res, 200, { ok: false, message: 'That code was not accepted. Ask for a new one.' });
        /* ⭐ the session is spent HERE and kept nowhere — one call, and the counter holds a key instead */
        /**
         * ⚠️⚠️ A HELD COUNTER IS A DECISION, NOT AN ERROR ([TILL-138]). The server refuses with 409
         * COUNTER_HELD and names the device that has it. Flattening that into "could not sign in" would send
         * somebody hunting for a fault when what they need is to choose whether to take it back.
         */
        let en;
        try {
          /* ⭐ a session the ONE sign-in window minted is bound to the page's device (M05): the enrol that spends it names the
             same device, or auth answers 401 DEVICE_MISMATCH. The page hands device_id with the token; nothing is decided here. */
          const dev = typeof b.device_id === 'string' ? b.device_id.trim() : '';
          en = await noKey('POST', '/api/till/enrol',
            { name: require('os').hostname(), counter: tillCfg.id || 'C1', takeover: !!b.takeover }, token,
            dev ? { 'X-Device-Id': dev } : null);
        } catch (e) {
          if (e && e.status === 409 && e.body && e.body.code === 'COUNTER_HELD') {
            return json(res, 200, { ok: false, held: true, counter: (e.body.counter && e.body.counter.id) || tillCfg.id,
              held_by: e.body.held_by || null, seen: e.body.seen || null, message: e.body.message });
          }
          throw e;
        }
        if (!en || !en.key) return json(res, 200, { ok: false, message: 'Signed in, but ChitBridge did not issue a counter key.' });
        /**
         * ⚠️⚠️ MERGE, NEVER REWRITE. connector.json is this PC's whole configuration — the Tally paths, the
         * printer, the counter id. Writing a fresh object here would take the shop online and quietly lose
         * everything else the kit was set up with. [[feedback-partial-writes-merge-patch]]
         */
        const cfgNow = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
        cfgNow.key = en.key;
        writeJSON(cfgFile, cfgNow);
        log('signed in to ' + ((en.shop && (en.shop.name || en.shop.bridge_id)) || 'the shop') + ' — counter key saved');
        /**
         * ⚠️⚠️ AND NOW IT MUST RESTART, WHICH IS NOT OPTIONAL. DIR was computed at boot from the OLD key
         * ([TILL-120]), so this process is still writing into the previous shop's folder — or into `_unpaired`.
         * Carrying on would put the new shop's first bills exactly where this change exists to stop them going.
         * The reply goes out FIRST so the page can say what happened; the exit follows a beat later, and
         * counter.cmd / the scheduled task bring it back up.
         */
        json(res, 200, { ok: true, shop: en.shop || null, restarting: true });
        setTimeout(function () { log('restarting to open this shop\u2019s own folder'); process.exit(0); }, 400);
        return;
      } catch (e) { return json(res, 200, { ok: false, message: signinWhy(e) }); }
    }

    if (req.method === 'GET' && url.pathname === '/api/printers')
      return printer.list((_e, out) => json(res, 200, Object.assign({ chosen: tillCfg.printer || null, mm: tillCfg.paper_mm || 80, drawer: !!tillCfg.drawer }, out)));

    if (req.method === 'POST' && url.pathname === '/api/printer') {
      let raw = ''; for await (const c of req) raw += c;
      const b = JSON.parse(raw || '{}');
      /* the choice belongs to THIS PC, so it lives in this PC's connector.json and nowhere else */
      tillCfg.printer = b.printer || null;
      tillCfg.paper_mm = Number(b.mm) === 58 ? 58 : 80;
      tillCfg.drawer = !!b.drawer;
      try { const cfgNow = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); cfgNow.till = Object.assign({}, cfgNow.till || {}, { printer: tillCfg.printer, paper_mm: tillCfg.paper_mm, drawer: tillCfg.drawer }); writeJSON(cfgFile, cfgNow); } catch (e) { log('could not save the printer choice: ' + e.message); }
      log(tillCfg.printer ? ('slips print to ' + tillCfg.printer + ' (' + tillCfg.paper_mm + ' mm)') : 'slips no longer print by themselves');
      return json(res, 200, { ok: true, chosen: tillCfg.printer, mm: tillCfg.paper_mm, drawer: tillCfg.drawer });
    }

    if (req.method === 'POST' && url.pathname === '/api/print') {
      let raw = ''; for await (const c of req) raw += c;
      const b = JSON.parse(raw || '{}');
      const opts = { printer: b.printer || tillCfg.printer, mm: tillCfg.paper_mm || 80, drawer: b.drawer != null ? !!b.drawer : !!tillCfg.drawer };
      if (b.test) {
        if (!opts.printer) return json(res, 200, { ok: false, why: 'choose a printer first' });
        return printer.sendRaw(opts.printer, printer.testPage((snapshot && snapshot.shop) || null, opts),
          (e) => json(res, 200, e ? { ok: false, why: e.message } : { ok: true }));
      }
      if (!b.doc) return json(res, 400, { error: 'nothing to print' });
      return printer.print(b.doc, (snapshot && snapshot.shop) || null, opts, (_e, out) => {
        if (out && !out.ok) log('the slip did not print: ' + out.why);      /* said out loud, and the sale stands */
        json(res, 200, out);
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/state')
      /**
       * ⚠️⚠️ `paired` AND `shop` ARE NOT DECORATION ([TILL-121]). Without them the page cannot tell a blank
       * desktop counter from a working one — its only pairing test is CloudHost.key, which AgentHost has never
       * had — so it showed a paired counter the unpaired wording and an unpaired one the reassuring wording.
       * ⭐ BOTH COME OFF THE KEY ITSELF, so they are right with the line down, which is when they are read.
       * ⚠️ THE KEY NEVER CROSSES THIS WIRE. The page gets the shop's NAME, never the credential — same rule
       * the /api/op proxy keeps.
       */
      return json(res, 200, { snapshot: snapshot, online: online, queued: readLines(F.queue).length, today: todayTotals(),
                              paired: !!cfg.key, shop: keyShop(cfg.key), folder: SHOP_DIR,
                              /**
                               * ⭐⭐ WHY THE QUEUE IS STUCK ([TILL-132]). Without this the screen could only say
                               * "10 waiting" — a number that looks like patience. With it the counter can say
                               * what happened and offer the one control that fixes it.
                               */
                              queue_why: QUEUE_WHY, parked: parkedList(),
                              /* ⭐ M16: the counter's health as it last CHANGED, and the recent record of changes */
                              health: HEALTH ? { at: HEALTH.at, online: HEALTH.online, queued: readLines(F.queue).length, why: HEALTH.why, fatal: HEALTH.fatal } : null,
                              health_log: (function(){ try { return readLines(path.join(DIR, 'health.jsonl')).slice(-20); } catch (_) { return []; } })(),
                              /**
                               * ⭐⭐ WHAT IS WAITING, NOT JUST HOW MANY ([TILL-137]). The counter-health design
                               * calls the bare count the page's first fault: "Bills 0, queued 0, then 10 rows
                               * tried". A breakdown by kind is what reconciles it — and lets the page say in
                               * words when none of the waiting things are bills.
                               */
                              queue_kinds: queueKinds(),
                              /* ⭐ what is summarised and what of it has reached the server ([TILL-122]) */
                              summary: summaryState(),
                              /* ⭐ the floor, stated — a shop should not have to read a config file to know
                                 how long its detailed bills are kept ([TILL-123]) */
                              keep_days: Number(tillCfg.keepDays) > 0 ? Number(tillCfg.keepDays) : 90,
                              till: { id: tillCfg.id, name: tillCfg.name, host: os.hostname() },
                              /* ⭐ { name: 'X.Y.Z' | 'unversioned' | false } — still truthy where it was true */
                              engines: engineVersions(),
                              printer: { chosen: tillCfg.printer || null, mm: tillCfg.paper_mm || 80, drawer: !!tillCfg.drawer },
                              update: UPDATE });

    if (req.method === 'POST' && url.pathname === '/api/refresh') { const ok = await refresh(); return json(res, 200, { ok: ok, online: online, at: snapshot && snapshot.at }); }

    /**
     * ⭐⭐ SEND NOW, ON THE SHOP PC. The page's "Send now" called HOST.drain() — which the browser host has and
     * this one did not, so on the desktop counter the button threw and did nothing at all. The queue lives HERE
     * on this host, in a file, and only this process can send it; the page can only ask.
     * ⚠️ It reports the queue length after trying, so the page can say what happened instead of guessing.
     */
    const queueRoute = req.method === 'POST' ? QUEUE_ROUTES.get(url.pathname) : null;
    if (queueRoute) return queueRoute(req, res, url);

    /* ⭐ THE SMALL WRITES a counter makes on its feet — stock out, price change. Forwarded, so the page never cares which
       host it is on; the agent already holds the key and already knows how to reach the server. */
    /**
     * ⭐ THE SMALL READS. Forwarded the same way and allow-listed the same way, so a shop PC and a browser answer a
     * question identically. ⚠️ Never queued: a read has nothing to replay, and a suggestion computed from last
     * week's shelf is worse than no suggestion at all.
     */
    if (req.method === 'GET' && url.pathname === '/api/op') {
      var want = url.searchParams.get('get') || '';
      var READ = ['/api/till/worth-an-offer', '/api/till/reward',
                  /* ⭐⭐ QUICK KEYS, LEVEL 2 (b262, 2026-09-18) */
                  /* ⭐ what a shop can start from ([TILL-107]) — the trades, their outcomes and the axiom */
                  '/api/till/catalogue/blueprints',
                  /* ⭐ the workbook to start from ([TILL-115]) — download first, then bring it back */
                  '/api/products/workbook.xlsx',
                  '/api/till/counters', '/api/till/quick-keys/groups', '/api/till/quick-keys/hidden',
                  '/api/till/quick-keys/screen-config',
                  /* ⭐ the shop's paired TVs, beside the pairing code (2026-09-27) */
                  '/api/till/screens',
                  /* ⭐ qty + average cost for the Receive screen — this shop's own shelf, read-only (dcdf493) */
                  '/api/till/stock'];
      var base = want.split('?')[0];
      if (READ.indexOf(base) < 0) return json(res, 400, { ok:false, why:'not a question this counter may ask' });
      try { const r = await cb.call('GET', want, null);
        return json(res, 200, Object.assign({ ok:true }, r || {}));
      } catch (e) { return json(res, 200, { ok:false, why: e.message }); }
    }

    if (req.method === 'POST' && url.pathname === '/api/op') {
      let body = ''; for await (const c of req) body += c;
      let o = {}; try { o = JSON.parse(body || '{}'); } catch (_) {}
      /* ⚠️ AN EXPLICIT LIST, NOT A PATTERN. This is an allow-list for what a page may ask its own agent to POST upstream, and a
         pattern is one careless edit away from letting through a path nobody meant. Two operations, named. */
      var ALLOW = ['/api/till/stock', '/api/till/stock/bulk', '/api/till/price', '/api/till/recheck' /* CTR-212: read-only, before a bill */,
                   /* ⭐ a TV from the counter's menu: a SCREEN code, and switching a shop screen off (2026-09-27) */
                   '/api/till/pair', '/api/till/screens/revoke', '/api/till/screens/rename', '/api/till/flags', '/api/till/offer-item',
                   /* ⭐ points earned and encashed on a bill, and the claim that moves a walk-in's balance onto an account */
                   '/api/till/reward', '/api/till/reward/claim',
                   /* ⭐⭐ a counter that is stuck reporting itself. A desktop-kit PC is exactly the machine nobody
                      can reach, so this list is the LAST place it should be missing from. */
                   '/api/till/diagnostic',
                   /* ⭐ did the chit I was given record MY bill? — the recovery for absorbed sales */
                   '/api/till/reconcile',
                   /* ⚠️⚠️ the shop's own header and GSTIN, till key alone ([TILL-105], Athi 2026-09-19). A shop PC is
                      exactly the machine whose owner has no back office open, so the agent must forward this one too. */
                   '/api/till/shop',
                   /* ⭐⭐ starting the shop ([TILL-107]) — a desktop counter is exactly the machine whose owner
                      has no back office open, so the agent must forward the mint as well. */
                   '/api/till/catalogue',
                   /* ⭐ the upload, read then committed — the same two routes the back office uses ([TILL-108]) */
                   '/api/products/import/preflight', '/api/products/import',
                   /* ⭐ a counter finishing, deliberately and online */
                   '/api/till/close',
                   /* ⭐ on break, or billing — for the shop's Counters screen */
                   '/api/till/state',
                   /* ⭐⭐ QUICK KEYS, LEVEL 2 (b262, 2026-09-18) — this counter's own active groups and sold-out
                      items, and pushing a sold-out to the shop's other counters when asked (decision 3). */
                   '/api/till/quick-keys/state', '/api/till/quick-keys/hide', '/api/till/quick-keys/unhide',
                   '/api/till/quick-keys/screen-config', '/api/till/rate' /* ⭐ F5 W1a: the ask-once rate — the SERVER decides who may (routes/till.js setsRate) */];
      if (!o.path || ALLOW.indexOf(o.path) < 0) return json(res, 400, { ok:false, why:'not an operation this counter may send' });
      try { const r = await cb.call('POST', o.path, o.body || {}, undefined, idemHeader(o.idem)); /* idem3: the page's key for a money write rides through */
        return json(res, 200, Object.assign({ ok:true }, r || {}));
      } catch (e) { return json(res, 200, { ok:false, why: e.message }); }
    }

    /* ⭐ THE SAME SECOND OPINION THE HOSTED COUNTER GETS. The page must not care which host it is on, so the agent forwards
       it rather than the page reaching past its host to the internet. */
    if (req.method === 'GET' && url.pathname === '/api/verify') {
      try { const r = await cb.call('GET', '/api/till/verify');
        return json(res, 200, Object.assign({ ok: true }, r || {}));
      } catch (e) {
        /* W1-TILL: the cloud's STATUS and code travel with the sentence (core.call sets e.status · e.body) — the page branches on the
           status, never on the words; a line that dropped has no status and is said as such */
        const said = (e.body && (e.body.message || e.body.error)) || (e.status ? e.message : 'the line to ChitBridge dropped');
        return json(res, 200, { ok: false, why: said, status: e.status || null, code: (e.body && e.body.code) || null });
      }
    }

    /* ⭐ EARLIER BILLS come from ChitBridge; the page asks its host, never the internet directly (2026-09-08) */
    if (req.method === 'GET' && url.pathname === '/api/history') {
      try { const days = Math.min(Number(url.searchParams.get('days')) || 30, 365);
        const r = await cb.call('GET', '/api/till/bills?days=' + days + '&limit=200');
        return json(res, 200, r || { bills: [] });
      } catch (e) { return json(res, 200, { bills: [], offline: true, why: e.message }); }
    }

    /* ⭐ A SHIFT IS A RECORD, NOT A NOTE ON A LAPTOP (2026-09-08): who took the counter, what was taken, what was counted */
    if (req.method === 'POST' && url.pathname === '/api/shift') {
      let body = ''; for await (const c of req) body += c;
      const sh = JSON.parse(body || '{}');
      appendLine(path.join(DIR, 'shifts.jsonl'), sh);
      appendLine(F.queue, { no: 'SHIFT/' + (sh.till || tillCfg.id) + '/' + sh.from, at: sh.to, shift: sh });
      drain().catch(() => {});
      return json(res, 200, { ok: true });
    }

    /**
     * ⭐⭐ GET /api/summary — THE SHOP'S OWN TREND, WITH NO LINE AT ALL ([TILL-122]).
     *
     * Athi: *"if we want to check trend on weekly basis we have 52 chit, monthly trend we can look at 12 chit,
     * that is all."* /api/history asks the SERVER and returns nothing when the line is down; this reads the
     * folder, so a shopkeeper can see their own months on a morning the internet is out.
     */
    if (req.method === 'GET' && url.pathname === '/api/summary') {
      /* ⭐ THE ENGINE'S OWN LIST ([TILL-184]), so adding a period to lib/rollup adds it here — this was a
         hand-written ['day','week','month'] and the year was invisible from the moment it existed. */
      const period = rollup.PERIODS.indexOf(url.searchParams.get('period')) >= 0 ? url.searchParams.get('period') : 'day';
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 60, 1), 400);
      /* ⚠️ ONE READER FOR THE FOLDER ([TILL-184]). This had its own readdir-and-regex and the year fold grew a
         second one — two ways to list the same directory, which is how they stop agreeing about which periods
         exist. summaryKeys() is the one. [[feedback-no-duplicate-functions]] */
      const rows = summaryKeys(period).slice(-limit).map((k) => readSummary(period, k)).filter(Boolean).reverse();
      /* ⚠️ `today` is NOT in there — it is not summarised yet, and saying so is the honest shape */
      return json(res, 200, { period, rows, today: period === 'day' ? { key: today(), totals: rollup.totals(rowsOfDay(F.bills, today())), open: true } : null,
                              state: summaryState() });
    }

    /**
     * ⭐⭐ GET /api/purge — THE DRY RUN, WHICH DELETES NOTHING ([TILL-123]).
     *
     * A shopkeeper (or Athi) can see exactly which days would go and, for every day that stays, the reason.
     * ⚠️ There is deliberately NO POST here. The purge is not a button: it happens on the tick, behind five
     * conditions, and a control that made it happen sooner would only ever be used by mistake.
     */
    if (req.method === 'GET' && url.pathname === '/api/purge') {
      const plan = purgePlan(Date.now());
      return json(res, 200, { floor_days: plan.floor, cutoff: plan.cutoff, would_remove: plan.due, keeping: plan.kept });
    }

    /* ⚠️ a way to ask for the rollup now, rather than waiting out the tick — used by the day-close and by tests */
    if (req.method === 'POST' && url.pathname === '/api/summarise') {
      let made = [];
      try { made = rollUp(Date.now()); } catch (e) { return json(res, 200, { ok: false, why: e.message }); }
      return json(res, 200, { ok: true, made, state: summaryState() });
    }

    if (req.method === 'GET' && url.pathname === '/api/bills') {
      /**
       * ⭐ ?days=N (2026-09-28, M11): the bills THIS PC still holds for the last N days, read from its own day
       * files — offline, no server. A return against a bill rung at 23:58 must be possible at 00:01; today-only
       * made the counter say the bill was "not on this counter any more", which was untrue.
       */
      return json(res, 200, billsAnswer(Math.min(Number(url.searchParams.get('days')) || 0, 365)));
    }

    if (req.method === 'POST' && url.pathname === '/api/bill') {
      let body = ''; for await (const c of req) body += c;
      const b = JSON.parse(body || '{}');
      if (!Array.isArray(b.lines) || !b.lines.length) return json(res, 400, { error: 'a bill needs at least one line' });
      /* ⚠️ THE NUMBER FIRST, THEN THE FILE, THEN THE QUEUE — in that order, so a crash can cost a gap but never a duplicate. */
      const bill = Object.assign({ no: nextNumber(), at: new Date().toISOString(), till: tillCfg.id,
                                   catalogue_version: snapshot && snapshot.version }, b);
      appendRow(F.bills, bill);
      appendLine(F.queue, bill);
      drain().catch(() => {});                              /* try at once; if the line is down the queue keeps it */
      return json(res, 200, { ok: true, bill: bill, today: todayTotals() });
    }

    return json(res, 404, { error: 'not here' });
  } catch (e) { json(res, 500, { error: String(e && e.message) }); }
});

(async () => {
  log('till ' + tillCfg.id + ' starting · data in ' + DIR);
  await refresh();
  if (!snapshot) log('⚠ no copy of the shop yet — connect once, then this till bills with the line down');
  /**
   * ⭐⭐ THE ROLLUP RUNS ON BOOT AND ON EVERY TICK ([TILL-122]) — never on a schedule of its own.
   * ⚠️ A SHOP DOES NOT LEAVE THE COUNTER ON OVERNIGHT, and one that does may leave it on for a month. Either
   * way this catches up: every CLOSED day it has bills for and no summary of is summarised, in order, however
   * long ago it was. A nightly timer would have missed exactly the shops that switch the PC off at closing.
   * ⚠️ It never throws into the boot path — a counter that would not open because a summary failed would be
   * the worst possible trade.
   */
  try { rollUp(Date.now()); } catch (e) { log('the rollup could not run: ' + e.message + ' — billing is unaffected'); }
  /* ⚠️ AFTER the rollup, never before — so a day is summarised and sent long before its detail can go */
  try { purgeOld(Date.now()); } catch (e) { log('the purge could not run: ' + e.message + ' — nothing was removed'); }
  setInterval(() => refresh().catch(() => {}), Math.max(1, Number(tillCfg.refreshMinutes) || 15) * 60 * 1000).unref();
  setInterval(() => { try { rollUp(Date.now()); } catch (_) {} try { purgeOld(Date.now()); } catch (_) {} },
    Math.max(1, Number(tillCfg.refreshMinutes) || 15) * 60 * 1000).unref();
  setInterval(() => drain().catch(() => {}), Math.max(5, Number(tillCfg.drainSeconds) || 20) * 1000).unref();
  /**
   * ⚠️⚠️ ALREADY RUNNING IS NOT AN ERROR ([TILL-117]). The scheduled task `install` registers fires every
   * five minutes whenever the counter is not running — and if it IS running, this is the path that used to
   * throw an unhandled EADDRINUSE and print a stack trace. The counter that is already up is the right one.
   * ⚠️ Exit 0, not 1: nothing failed. A non-zero exit would have Task Scheduler reporting a fault every five
   * minutes for a counter that is working perfectly.
   */
  server.on('error', (e) => {
    if (e && e.code === 'EADDRINUSE') {
      log('the counter is already running — open http://127.0.0.1:' + PORT + ' (nothing needed to be started)');
      /* ⚠️ LET THE IN-FLIGHT READ SETTLE FIRST. Exiting while the shop request is still open trips a libuv
         assertion on Windows — a crash dump printed straight after a friendly sentence, which undoes it. */
      setTimeout(function(){ process.exit(0); }, 250);
      /* ⚠️⚠️ RETURN. process.exit(0) used to end the handler by itself; deferring it left the code falling
         through to 'could not start' and exit(1) — the friendly sentence printed, then the crash anyway. */
      return;
    }
    log('the counter could not start: ' + ((e && e.message) || e));
    process.exit(1);
  });
  floorLoad();
  /**
   * ── ⚠️⚠️⚠️ STILL LOOPBACK, AND THAT IS THE LAST OPEN DECISION ([TILL-178b]) ────────────────────────────
   *
   * Everything above this line makes the floor work: the rules, the shared memory, the four routes, and a
   * harness that drives three devices through a whole evening with the cloud destroyed. All of it runs on one
   * PC talking to itself over a real socket.
   *
   * What is NOT done is the last word on this line — the address this listens on. Opening it to the shop's
   * wifi is one word, and it is not a word I should write by myself, because it changes what the shop is:
   *   · the shop PC becomes a single point of failure for every waiter, not just for its own till
   *   · an unauthenticated HTTP server appears on whatever wifi the shop happens to run, guest network included
   *   · a phone that walks out of the door keeps the last floor it saw
   * Those are answerable — a shop-chosen interface, a pairing code on first use, a floor that expires — and the
   * answers are Athi's to pick. Until then the counter behaves exactly as it always has.
   */
  server.listen(PORT, '127.0.0.1', () => {
    log('counter ready → http://127.0.0.1:' + PORT);
    log('bills are kept in ' + DIR + ' and sent when the line is up');
  });
})();
