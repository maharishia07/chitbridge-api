'use strict';
/**
 * tests/round-trips-all.test.cjs — ⭐⭐ EVERY ROUTE THE WEB CLIENT CALLS HAS A ROUND-TRIP BUDGET (DB10, 2026-10-07).
 *
 * One route had a budget (round-trips-till: GET /till/snapshot). The audit (AUDIT-db-calls-2026-10-06) found the cost is
 * spread over the whole called surface, and a surface with no ceiling only ever drifts up. `round-trips.budget.json` now has
 * a line for every route in `node tools/endpoint-usage.cjs --called`, and this test fires each one with CB_TRIPS=1 and reads
 * the SAME `X-DB-Trips` header a live server would send: the real lib/trips middleware, the real db/index.js counting.
 * Only the wire is replaced: `pg`'s Pool is a stub that answers every statement with no rows (and counts the statements).
 *
 * ⭐ THE FIRST BUDGET IS TODAY'S NUMBER. Nothing is tuned here: the point is that nothing REGRESSES while the fixes land.
 *    When a route gets cheaper, run `node tests/round-trips-all.test.cjs --write` and commit the lower line.
 *    ⚠️ Never raise a line without saying why in the commit — this file is the only thing stopping the drift.
 *
 * ⚠️ AN EMPTY STUB IS A SHALLOW STUB. Most routes meet no rows, so many answer 404/400 early and measure only the trips up to
 *    that answer. They are budgeted and fired, and counted as "answered 4xx": the number is a floor, not the route's full cost.
 *    A route that cannot be fired at all (no mount, 5xx, timeout) is printed as "budgeted, not fired" with the reason — never
 *    skipped in silence. Its budget is a placeholder ceiling (UNFIRED_CEILING) until a fixture lets it run.
 *
 * ⭐ I19: no called route without a budget line. Checked whenever the web client sits next to this repo (the list comes from
 *    tools/endpoint-usage.cjs --json); without it the budget file's own list is what is fired, and that is said.
 *
 * Run: node tests/round-trips-all.test.cjs [--write] · no DB, no network.
 *
 * ⭐ SPD-17 (2026-10-23) · WITH DATA: `--volume --out <file>` fires the same called GET routes against a REAL local database (the scratch
 *    database tools/round-trips-volume.cjs seeds at 0 / 1,000 / 10,000 rows) instead of the stub, and writes trips + p50/p95 ms per route to
 *    <file>. The stub stays the empty-shop floor; this is the same list, the same mounts, the same X-DB-Trips header, with rows behind them.
 *    It never checks the budget and never writes round-trips.budget.json; tools/round-trips-volume.cjs judges the three levels together.
 *    Refuses any database that is not 127.0.0.1 / cb_volume. Writes (POST/PUT/DELETE) are not fired: they would change the data being measured.
 *
 * ⭐ SPD-17 · OFFLINE WITH ROWS: `--stub-rows N --out <file>` is the same stub, but every SELECT that is not a probe answers N made-up rows (not none),
 *    so a loop over the rows a handler read costs N more statements. Only the called GET routes are fired, once each; trips per route go to <file>.
 *    tools/round-trips-volume.cjs --stub runs it at 0 / 10 / 100 rows and judges the levels together (a route whose trips grow is an N+1).
 *    No database, no network: this is the volume check that runs in CI (tests/round-trips-volume.test.cjs). Trips only; ms need a real database (--volume).
 * CARD      28-platform-and-operations/performance-and-round-trips
 */
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const API = path.join(__dirname, '..');
const BUDGET_FILE = path.join(API, 'round-trips.budget.json');
const WRITE = process.argv.includes('--write');
const VOLUME = process.argv.includes('--volume');
const argAfter = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : undefined; };
const VOL_OUT = argAfter('--out');
const STUB_ROWS = argAfter('--stub-rows') === undefined ? null : Number(argAfter('--stub-rows'));   /* SPD-17 offline volume: rows a non-probe SELECT answers */
const VOL_RUNS = Number(argAfter('--runs') || 8);   /* timed calls per route, after 2 warm-ups */
const VOL_DB = /^postgres:\/\/[^@]+@127\.0\.0\.1:\d+\/cb_volume$/;
if (VOLUME && !VOL_DB.test(process.env.CB_VOLUME_URL || '')) { console.error('REFUSED: --volume only runs against the local scratch database (CB_VOLUME_URL=postgres://…@127.0.0.1:<port>/cb_volume)'); process.exit(3); }
const UNFIRED_CEILING = 50;
/* LIVE counts (sit-in, 2026-11-06): the stub is a floor, a real shop is the cost. A route's ceiling is max(stub, live); a line is never lowered by --write. */
const LIVE_FILE = path.join(API, 'round-trips.live.json');
let LIVE = { routes: {} };
try { LIVE = JSON.parse(fs.readFileSync(LIVE_FILE, 'utf8')); } catch (_) { /* no live file: offline numbers only */ }
const liveOf = (k) => (typeof LIVE.routes[k] === 'number' ? LIVE.routes[k] : null);

process.env.CB_TRIPS = '1';
process.env.RLS_GUARD = 'off';
process.env.DATABASE_URL = VOLUME ? process.env.CB_VOLUME_URL : (process.env.DATABASE_URL || 'postgres://u:p@127.0.0.1:5432/x');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.DB_BOOT_WAIT_MS = '2000';

/* ── the wire: a pool that counts statements and answers with no rows ── */
let wire = 0;
/* fixture_row: a budget line may name the one row every non-probe statement of THAT route finds, so the stub reaches the route's own work (an INSERT ... RETURNING id otherwise gives no row and the route answers 500) */
let fixtureRow = null;
/* fixture_identity: who signs in for THAT route when the route is for a kind of person the stub's shop is not (POST /api/signin/pin is for an actor) */
let fixtureIdentity = null;
const empty = () => ({ rows: [], rowCount: 0, fields: [], command: 'SELECT' });
/**
 * ⭐ EFF-TRIPS (2026-10-15): THE STUB SAYS THE SCHEMA IS WHOLE. A route that is honest about an absent table (lib/schema hasTable ·
 * to_regclass probes — crm, privacy, followups) answered 503 on an empty stub and was never measured past its probe: 10 rows stood at the
 * 50 ceiling. A probe now gets one row ("the table is there", "every column asked for is there"), and the route goes on to its real reads.
 * ⚠️ Probes only — every other statement still answers no rows, so the number stays a FLOOR, as the header says.
 */
function probe(text, params) {
  const t = String(text);
  if (/information_schema\.columns/i.test(t)) {
    if (Array.isArray(params && params[0])) return { rows: params[0].map((tbl, i) => ({ table_name: tbl, column_name: params[1][i] })), rowCount: params[0].length, fields: [], command: 'SELECT' }; /* hasEvery: pairs, one read */
    const cols = Array.isArray(params && params[1]) ? params[1] : (params && params[1] ? [params[1]] : ['x']);
    return { rows: cols.map((c) => ({ column_name: c })), rowCount: cols.length, fields: [], command: 'SELECT' };
  }
  if (/information_schema\.tables/i.test(t)) return { rows: [{ '?column?': 1 }], rowCount: 1, fields: [], command: 'SELECT' };
  if (/to_regclass\(/i.test(t) && /^\s*SELECT/i.test(t) && !/\bFROM\b/i.test(t)) {
    const row = {}; for (const m of t.matchAll(/\bAS\s+([A-Za-z_]\w*)/g)) row[m[1]] = true;
    return { rows: [Object.keys(row).length ? row : { to_regclass: 'x' }], rowCount: 1, fields: [], command: 'SELECT' };
  }
  /* an aggregate with no GROUP BY ALWAYS has one row on a real database — `rows[0].count` on an empty stub threw 500 (chits inbox · folder ·
     sent · rollup, products) and those routes were never measured; the row answers 0 under every alias (and `count`) */
  if (/\b(count|sum|max|min|avg)\s*\(/i.test(t) && !/\bGROUP\s+BY\b/i.test(t) && /^\s*(SELECT|WITH)\b/i.test(t)) {
    const row = { count: '0', n: 0 }; for (const m of t.matchAll(/\bAS\s+"?([A-Za-z_]\w*)"?/gi)) if (!/^(true|false|null)$/i.test(m[1])) row[m[1]] = 0;
    return { rows: [row], rowCount: 1, fields: [], command: 'SELECT' };
  }
  return null;
}
/** SPD-17: one made-up row for any column a handler reads: a number-ish name gives 1, a time-ish name an ISO date, a flag-ish name false, else a uuid string. */
const GENERIC_ROW = new Proxy({}, { get: (_t, key) => {
  if (typeof key !== 'string' || key === 'toJSON' || key === 'then') return undefined;
  if (/(^|_)(count|total|amount|qty|quantity|n|price|paise|balance|rate|num|size)$/i.test(key)) return 1;
  if (/(_at|_date|date|time|_on)$/i.test(key)) return '2026-11-12T00:00:00.000Z';
  if (/^(is_|has_|can_)/i.test(key)) return false;
  return ID_ROW;
} });
const ID_ROW = '00000000-0000-4000-8000-000000000002';
const manyRows = (n) => ({ rows: Array.from({ length: n }, () => (fixtureRow || GENERIC_ROW)), rowCount: n, fields: [], command: 'SELECT' });
function answer(text, params) {
  /* a bound read (db queryAs / queryAsEach) is ONE message of `SELECT set_config(...);\n<statement>;` pairs: one result per statement, as the wire gives; still ONE trip */
  if (/^\s*SELECT set_config\('app\.current_entity'/.test(String(text)) && /;\n/.test(String(text))) {
    const before = wire;
    const parts = String(text).replace(/;\s*$/, '').split(';\n');
    const out = parts.map((part) => (/^\s*SELECT set_config\(/.test(part) ? { rows: [], rowCount: 1, fields: [], command: 'SELECT' } : answer(part, params)));
    wire = before + 1;
    return out;
  }
  wire += 1;
  /* readBatch sends BEGIN; ...; COMMIT; as one simple-protocol text and slices the middle out of an array of results */
  if (/^\s*BEGIN;/.test(String(text))) return Array.from({ length: 200 }, empty);
  /* the idempotency store is its own table: a fixture_row is the ROUTE's row, not a held key (a claimed key would answer 409 in progress) */
  if (/idempotency_key/i.test(String(text)) && !probe(text, params)) return /^\s*INSERT/i.test(String(text)) ? { rows: [{ idem_key: 'rt' }], rowCount: 1, fields: [], command: 'INSERT' } : empty(); /* the claim is the one statement that must win */
  if (STUB_ROWS && /^\s*(SELECT|WITH)\b/i.test(String(text)) && !probe(text, params)) return manyRows(STUB_ROWS);
  return probe(text, params) || (fixtureRow ? { rows: [fixtureRow], rowCount: 1, fields: [], command: 'SELECT' } : empty());
}
class FakePool {
  on() { return this; }
  async end() {}
  query(text, params, cb) {
    if (typeof params === 'function') { cb = params; params = undefined; }
    const r = answer(text, params);
    if (cb) { cb(null, r); return undefined; }
    return Promise.resolve(r);
  }
  connect(cb) {
    const client = { query: (q, p) => Promise.resolve(answer(q, Array.isArray(p) ? p : undefined)), release() {}, on() { return this; }, removeListener() { return this; } };   /* PLT-86: withTx / withTransaction listen for a dead connection */
    if (typeof cb === 'function') { cb(null, client, () => {}); return undefined; }
    return Promise.resolve(client);
  }
}
if (!VOLUME) require('pg').Pool = FakePool;

/* no network: whatever a route tries to fetch fails fast (this file keeps the real one for its own requests) */
const realFetch = global.fetch;
global.fetch = () => Promise.reject(new Error('offline test'));

const authPath = require.resolve(path.join(API, 'middleware', 'auth'));
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: Object.assign(
  (req, res, next) => { const e = VOLUME ? process.env.CB_VOLUME_ENTITY : 'e1'; req.identity = fixtureIdentity || { identity_id: e, identity_type: 'entity', entity_id: e }; next(); },
  { entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id,
    requireScope: () => (req, res, next) => next(), userOf: (req) => req.identity, forgetKey: () => {}, keyAlive: async () => true }) };

/* ── the list: what the client calls, from the one scanner ── */
let budget = { routes: {} };
try { budget = JSON.parse(fs.readFileSync(BUDGET_FILE, 'utf8')); } catch (_) { /* first run: --write is about to make it */ }
budget.routes = budget.routes || {};

const webHere = fs.existsSync(path.join(API, '..', 'chitbridge-web', 'public', 'app'));
let called = null, mounts = {};
if (webHere) {
  const r = spawnSync(process.execPath, [path.join(API, 'tools', 'endpoint-usage.cjs'), '--json'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  try { const j = JSON.parse(r.stdout); called = j.called; mounts = j.mounts; } catch (e) { called = null; }
}
{ /* every file the register names needs its mount, not only the files the web calls */
  const found = require(path.join(API, 'tools', 'server-mounts.cjs')).serverMounts(fs.readFileSync(path.join(API, 'server.js'), 'utf8'), path.join(API, 'routes'));
  for (const f of Object.keys(found)) if (!mounts[f]) mounts[f] = found[f];
}
if (!called) {
  /* the web client is not beside us: fire the budget's own list, with the mounts server.js declares */
  const found = require(path.join(API, 'tools', 'server-mounts.cjs')).serverMounts(fs.readFileSync(path.join(API, 'server.js'), 'utf8'), path.join(API, 'routes'));   /* one helper with the scanner — inline AND variable mounts */
  for (const f of Object.keys(found)) if (!mounts[f]) mounts[f] = found[f];
  called = Object.keys(budget.routes).map((k) => ({ route: k, file: budget.routes[k].file }));
}

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ok   ' + name + (extra ? '   ' + extra : '')); }
  else { fail++; console.log('  FAIL ' + name + (extra ? '   ' + extra : '')); }
};

/* A route the client calls WITHOUT the registry (the shell's direct get('/api/entities/header'), N19) is invisible to the scanner. Its budget line
   says `extra: true` and it is added to the list HERE, BEFORE the mount loop (or its file is never mounted), so it is still fired / checked and the "no longer called" check does not drop it. */
for (const k of Object.keys(budget.routes)) if (budget.routes[k].extra && !called.some((r) => r.route === k)) called.push({ route: k, file: budget.routes[k].file });
/* what the WEB itself calls, before awaiting_client routes join the fired list below (the twin-landing check needs the difference) */
const webCalled = new Set(called.map((r) => r.route));
const webCalls = (k) => webCalled.has(k);
for (const k of Object.keys(budget.routes)) if (budget.routes[k].awaiting_client && !called.some((r) => r.route === k)) called.push({ route: k, file: budget.routes[k].file });

/* ⭐ W2 (30 Oct): ONE NAME PER ROUTE. The client's registry spells a route its own way (`/api/facts/account` for the code's `/:card`, `:id` for the code's `:chit_id`), so the budget
   held 26 rows no api-register route had and the register's trips_budgeted column read the route as unbudgeted. A called route that is not a register key is renamed to the register
   route that serves it (the one with the most literal segments; a `:param` matches any segment); EVERY client spelling is fired and the dearest one sets the ceiling (the facts cards cost 1 to 4 trips; the route is the dearest card). The register is read, never written. */
const outsideRoutes = {};
const REGISTER_FILE = path.join(API, 'docs', 'api-register.json');
if (fs.existsSync(REGISTER_FILE)) {
  const regKeys = JSON.parse(fs.readFileSync(REGISTER_FILE, 'utf8')).routes.map((r) => r.key);
  const regSet = new Set(regKeys);
  const segs = (k) => k.slice(k.indexOf(' ') + 1).split('/');
  const fits = (reg, got) => { const a = segs(reg), b = segs(got); return reg.split(' ')[0] === got.split(' ')[0] && a.length === b.length && a.every((x, i) => x === b[i] || x[0] === ':' || b[i][0] === ':'); };
  const literals = (k) => segs(k).filter((x) => x[0] !== ':').length;
  const renamed = new Map();
  for (const r of called) {
    if (regSet.has(r.route)) { if (!renamed.has(r.route)) renamed.set(r.route, r); continue; }
    const hits = regKeys.filter((k) => fits(k, r.route)).sort((x, y) => literals(y) - literals(x));
    const to = hits.length && (hits.length === 1 || literals(hits[0]) > literals(hits[1])) ? hits[0] : null;
    if (!to) { if (!renamed.has(r.route)) renamed.set(r.route, r); continue; }
    if (!renamed.has(to)) renamed.set(to, Object.assign({}, r, { route: to, fireAs: [] }));
    const into = renamed.get(to); into.fireAs = into.fireAs || [to]; into.fireAs.push(r.route);
    if (budget.routes[r.route] && budget.routes[r.route].extra) { if (!budget.routes[to]) budget.routes[to] = Object.assign({}, budget.routes[r.route]); delete budget.routes[r.route]; } /* the old spelling is not a second row (the 'extra' loop below would add it back) */
  }
  called = [...renamed.values()];
  for (const r of called) webCalled.add(r.route);
  /* ⭐ trips_budgeted for EVERY registered route (11-06): a route the web does not call is still a door; it is fired too and its line says registered_only */
  const have = new Set(called.map((r) => r.route));
  for (const rt of JSON.parse(fs.readFileSync(REGISTER_FILE, 'utf8')).routes) if (!have.has(rt.key)) called.push({ route: rt.key, file: path.basename(rt.file), registered_only: true });
  for (const rt of JSON.parse(fs.readFileSync(REGISTER_FILE, 'utf8')).routes) if (!rt.file.startsWith('routes/')) outsideRoutes[path.basename(rt.file)] = rt.file;   /* src/routes/network.js is mounted by server.js too */
}

const express = require('express');
const app = express();
app.use(require(path.join(API, 'lib', 'trips')).middleware());
app.use(express.json({ limit: '8mb' }));
const mountedFiles = new Set();
const mountErr = {};
for (const f of [...new Set(called.map((r) => r.file))].sort()) {
  const base = mounts[f];
  if (base === undefined) { mountErr[f] = 'no mount in server.js'; continue; }
  try { app.use(base, require(path.join(API, outsideRoutes[f] || path.join('routes', f)))); mountedFiles.add(f); }
  catch (e) { mountErr[f] = 'would not load: ' + String(e && e.message).slice(0, 60); }
}
/* server.js mounts ctp.js TWICE (server.js:386-387): at / for the bare-domain manifest AND at /api/ctp for deliver/query; the harness does the same */
if (mountedFiles.has('ctp.js')) app.use('/api/ctp', require(path.join(API, 'routes', 'ctp.js')));

/* A route the client calls WITHOUT the registry (the shell's direct get('/api/entities/header'), N19) is invisible to the scanner. Its budget line
   says `extra: true` and it is added to the list here, so it is still fired / checked and the "no longer called" check does not drop it. */
for (const k of Object.keys(budget.routes)) if (budget.routes[k].extra && !called.some((r) => r.route === k)) called.push({ route: k, file: budget.routes[k].file });

const ID = '00000000-0000-4000-8000-000000000001';
/** VOLUME: a path parameter is filled with a real id of the kind the path names (a chit, a party, an item, a journal entry), else the all-zero id. */
let realIds = {};
function idFor(route) {
  if (/\/chits?\b|:chit_id/.test(route)) return realIds.chit || ID;
  if (/\/(parties|party|customers|suppliers|crm)\b/.test(route)) return realIds.party || ID;
  if (/\/(catalogue|products|items|stock|inventory)\b/.test(route)) return realIds.item || ID;
  if (/\/(journal|entries|books|ledger)\b/.test(route)) return realIds.entry || ID;
  return ID;
}
async function fire(port, route) {
  const sp = route.indexOf(' ');
  const method = route.slice(0, sp), url = ((budget.routes[route] && budget.routes[route].fixture_path) || route.slice(sp + 1)).replace(/:[A-Za-z_]+/g, VOLUME ? idFor(route) : ID).replace(/^[*]$/, '/'); /* OPTIONS * is the preflight of any path: fired at / */
  wire = 0;
  fixtureRow = (budget.routes[route] && budget.routes[route].fixture_row) || null;
  fixtureIdentity = (budget.routes[route] && budget.routes[route].fixture_identity) || null;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 6000);
  const env = (budget.routes[route] && budget.routes[route].fixture_env) || {}; /* fixture_env: a setting the route's own door reads (a platform door is shut without its key), set for this one request and put back after */
  const was = {}; Object.keys(env).forEach((k) => { was[k] = process.env[k]; process.env[k] = env[k]; });
  try {
    const opts = { method, signal: ac.signal, headers: Object.assign({ 'content-type': 'application/json' }, (budget.routes[route] && budget.routes[route].fixture_headers) || {}) }; /* fixture_headers: a header the route needs to reach its own work (renew: the device a legacy token names) */
    if (budget.routes[route] && budget.routes[route].fixture_customer) opts.headers.authorization = 'Bearer ' + require('jsonwebtoken').sign({ identity_id: ID, identity_type: 'customer', parent_entity_id: ID, bridge_id: 'shopper' }, process.env.JWT_SECRET, { expiresIn: '5m' }); /* fixture_customer: the route is the storefront shopper's own (customer-auth), so the stub signs one in */
    if (method !== 'GET' && method !== 'DELETE') opts.body = JSON.stringify((budget.routes[route] && budget.routes[route].fixture_body) || {}); /* fixture_body: the smallest valid body, so the stub reaches the route's own work instead of a 400 */
    const r = await realFetch('http://127.0.0.1:' + port + url, opts);
    await r.text().catch(() => '');
    const h = r.headers.get('x-db-trips');
    return { status: r.status, trips: h === null ? null : Number(h), wire };
  } catch (e) { return { error: e.name === 'AbortError' ? 'timed out' : String(e.message).slice(0, 50), wire }; }
  finally { clearTimeout(timer); Object.keys(was).forEach((k) => { if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; }); }
}

/** VOLUME: the GET routes, each warmed twice then timed VOL_RUNS times; trips = the header of the last call (it is the same every call). p50/p95 in ms. */
async function volumeRun(port) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.CB_VOLUME_URL });
  const E = process.env.CB_VOLUME_ENTITY;
  const one = async (sql) => { const r = await pool.query(sql, [E]); return r.rows[0] && Object.values(r.rows[0])[0]; };
  /* the demo shop's OWN rows (never a clone), lowest id first, so the same row answers at every level and the trips are comparable */
  realIds = { chit: await one("SELECT chit_id FROM chit_header WHERE entity_id=$1 AND chit_id NOT IN (SELECT chit_id FROM volume_seed_chit) ORDER BY chit_id LIMIT 1"),
    party: await one("SELECT customer_identity_id FROM customer_list WHERE owner_entity_id=$1 AND customer_identity_id NOT IN (SELECT identity_id FROM identities WHERE bridge_id LIKE 'VOL%') ORDER BY customer_identity_id LIMIT 1"),
    item: await one("SELECT item_id FROM catalogue_items WHERE entity_id=$1 AND NOT (item_data ? 'volume_seed') ORDER BY item_id LIMIT 1"),
    entry: await one("SELECT entry_id FROM journal_entry WHERE entity_id=$1 AND entry_no NOT LIKE 'VOL-%' ORDER BY entry_id LIMIT 1") };
  await pool.end();
  const pick = (a, p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
  const out = { runs: VOL_RUNS, routes: {}, skipped: [] };
  for (const r of called.slice().sort((a, b) => a.route.localeCompare(b.route))) {
    if (!/^GET /.test(r.route)) { out.skipped.push(r.route); continue; }
    if (!mountedFiles.has(r.file)) { out.routes[r.route] = { error: mountErr[r.file] || 'no mount' }; continue; }
    const ms = []; let last = null;
    for (let i = 0; i < 2 + VOL_RUNS; i++) {
      const t0 = process.hrtime.bigint(); last = await fire(port, r.route); const dt = Number(process.hrtime.bigint() - t0) / 1e6;
      if (last.error) break;
      if (i >= 2) ms.push(dt);
    }
    if (last.error || last.trips === null) { out.routes[r.route] = { error: last.error || 'no X-DB-Trips header' }; continue; }
    if (last.status >= 500) { out.routes[r.route] = { error: 'answered ' + last.status + ' with the demo shop identity' }; continue; }
    ms.sort((a, b) => a - b);
    out.routes[r.route] = { status: last.status, trips: last.trips, p50: Math.round(pick(ms, 0.5) * 10) / 10, p95: Math.round(pick(ms, 0.95) * 10) / 10 };
  }
  fs.writeFileSync(VOL_OUT, JSON.stringify(out, null, 1));
  console.log('  volume run: ' + Object.keys(out.routes).length + ' GET routes timed, ' + out.skipped.length + ' writes not fired -> ' + VOL_OUT);
  process.exit(0);
}

/** SPD-17 offline: every called GET route once against the N-rows stub; the dearest spelling sets the trips. Writes the per-route trips to --out. */
async function stubRowsRun(port) {
  const out = { rows: STUB_ROWS, routes: {} };
  for (const r of called.slice().sort((a, b) => a.route.localeCompare(b.route))) {
    if (!/^GET /.test(r.route)) continue;
    if (!mountedFiles.has(r.file)) { out.routes[r.route] = { error: mountErr[r.file] || 'no mount' }; continue; }
    let m = null;
    for (const spelling of r.fireAs || [r.route]) { const one = await fire(port, spelling); if (!m || one.error || (!m.error && (one.trips || 0) > (m.trips || 0))) m = one; }
    if (m.error || m.trips === null) { out.routes[r.route] = { error: m.error || 'no X-DB-Trips header' }; continue; }
    if (m.status >= 500) { out.routes[r.route] = { error: 'answered ' + m.status + ' on the rows stub' }; continue; }
    out.routes[r.route] = { status: m.status, trips: m.trips };
  }
  fs.writeFileSync(VOL_OUT, JSON.stringify(out, null, 1));
  console.log('  stub-rows run: ' + Object.keys(out.routes).length + ' GET routes at ' + STUB_ROWS + ' rows -> ' + VOL_OUT);
  process.exit(0);
}

const srv = app.listen(0, '127.0.0.1', async () => {
  await require('../lib/identity-secret').viewReady();   /* as server.js does at boot: the b874 answer is warm, so no route is charged the probe (lib/identity-secret.js) */
  if (STUB_ROWS !== null) return stubRowsRun(srv.address().port).catch((e) => { console.error(e && e.stack); process.exit(1); });
  if (VOLUME) return volumeRun(srv.address().port).catch((e) => { console.error(e && e.stack); process.exit(1); });
  const fired = [], shallow = [], notFired = [];
  const next = { _doc: budget._doc, routes: {} };
  try {
    const sorted = called.slice().sort((a, b) => a.route.localeCompare(b.route));
    for (const r of sorted) {
      let m;
      if (!mountedFiles.has(r.file)) m = { error: mountErr[r.file] || 'no mount' };
      else {
        { m = null; for (const spelling of r.fireAs || [r.route]) { const one = await fire(srv.address().port, spelling); if (!m || one.error || (!m.error && ((one.trips || 0) > (m.trips || 0) || ((one.trips || 0) === (m.trips || 0) && (one.wire || 0) > (m.wire || 0))))) m = one; if (one.error) break; } }
        if (!m.error && m.trips === null) m = { error: 'no X-DB-Trips header (status ' + m.status + ')' };
        else if (!m.error && m.status >= 500) m = { error: 'answered ' + m.status + ' on the stub' };
      }
      const b = budget.routes[r.route];
      const live = liveOf(r.route);
      /* a registered-only route the stub answers with a 4xx has only a floor: with no live count it stays a placeholder that says so */
      if (!m.error && r.registered_only && m.status >= 400 && live === null && !(b && b.floor_is_cost)) m = { error: 'stub answered ' + m.status + ' (a floor); needs a live measure on sit-in', status: m.status };
      /* the live count is the cost: it wins over a stub that could not fire, and raises a floor */
      let basis = null;
      if (live !== null && (m.error || m.status >= 400 || live > m.trips)) { m = { status: m.error ? 200 : m.status, trips: Math.max(live, m.error ? 0 : m.trips), wire: m.error ? null : m.wire }; basis = 'live from sit-in ' + LIVE.at.slice(0, 10); }
      const row = { route: r.route, file: r.file, status: m.status, trips: m.trips, wire: m.wire };
      if (m.error) {
        notFired.push(Object.assign(row, { why: m.error }));
        /* ⭐ EFF-TRIPS: --write is NOT lossy any more — a row that STAYS unfired keeps its hand-counted trips and `why` (the SEC/SRV rounds'
           reasoning); only the harness's own reason is refreshed when the hand note did not carry one. extra / awaiting_client ride along. */
        next.routes[r.route] = Object.assign({}, b || {}, { file: r.file, trips: b && b.fired === false ? b.trips : UNFIRED_CEILING, wire: null, fired: false,
          why: b && b.fired === false && b.why && !/^(no mount in server\.js|answered \d{3} on the stub|timed out|no X-DB-Trips header)/.test(b.why) ? b.why : m.error });
        continue;
      }
      (m.status >= 400 ? shallow : fired).push(row);
      /* a measured row: the number is the harness's; a hand `why` is kept beside it (a note is not lost by being measured) */
      next.routes[r.route] = Object.assign({}, (b && b.why && b.fired === false) ? { why: b.why } : {}, { file: r.file, trips: m.trips, wire: m.wire, fired: true, status: m.status, ...(basis ? { basis } : {}), ...(r.registered_only || (b && b.registered_only) ? { registered_only: true } : {}), ...(b && b.extra ? { extra: true } : {}), ...(b && b.floor_is_cost ? { floor_is_cost: b.floor_is_cost } : {}), ...(b && b.awaiting_client ? { awaiting_client: b.awaiting_client } : {}), ...(b && b.fixture_body ? { fixture_body: b.fixture_body } : {}), ...(b && b.fixture_row ? { fixture_row: b.fixture_row } : {}), ...(b && b.fixture_path ? { fixture_path: b.fixture_path } : {}) });
      if (!WRITE) {
        t(r.route + ' has a budget line (I19)', !!b);
        if (b && b.fired !== false) {
          t(r.route + ' within ' + b.trips + ' trips', m.trips <= b.trips, m.trips + ' used · status ' + m.status);
          if (typeof b.wire === 'number') t(r.route + ' within ' + b.wire + ' statements', m.wire <= b.wire, m.wire + ' sent');
        }
      }
    }
    if (!WRITE) {
      for (const n of notFired) t(n.route + ' has a budget line (I19, budgeted not fired)', !!budget.routes[n.route], n.why);
      if (webHere) {
        /* ⭐ TWIN LANDING (13 Oct): a NEW route lands in the api before the web screen that calls it — otherwise the api's check (reads web
           main) and the web's contract check (reads api main) wait for each other forever. Its budget line says awaiting_client:
           { pr: 'web#153', since: 'YYYY-MM-DD' }; it is fired and budgeted like any route (added to the list above), only the "no longer
           called" check skips it. Once the web calls it the mark is a leftover (a note says remove it); a mark older than 14 days whose
           route is still not called FAILS — the screen never came, so the route is dead weight. */
        const awaiting = Object.keys(budget.routes).filter((k) => budget.routes[k].awaiting_client);
        const gone = Object.keys(budget.routes).filter((k) => !called.some((r) => r.route === k) && !budget.routes[k].awaiting_client);
        t('no budget line for a route the client no longer calls', gone.length === 0, gone.slice(0, 3).join(' | '));
        const stale = awaiting.filter((k) => { const a = budget.routes[k].awaiting_client; const age = (Date.now() - Date.parse((a && a.since) || '')) / 86400000;
          return !webCalls(k) && !(age <= 14); });
        t('an awaiting_client route is called within 14 days (or its mark has a valid since date)', stale.length === 0, stale.slice(0, 3).join(' | '));
        for (const k of awaiting) if (webCalls(k)) console.log('  note: ' + k + ' is called by the web now — remove its awaiting_client mark (' + JSON.stringify(budget.routes[k].awaiting_client) + ')');
      } else console.log('  note: the web client is not beside this repo, so I19 is checked against the budget file\'s own list only');
    }
    if (WRITE) {
      next._doc = 'DB10: round-trip ceiling per route the web client calls. trips = X-DB-Trips, wire = statements sent. Lower it when a route gets cheaper (node tests/round-trips-all.test.cjs --write); never raise without saying why. fired:false = placeholder ceiling, the route could not be fired offline (see why).';
      fs.writeFileSync(BUDGET_FILE, JSON.stringify(next, null, 2) + '\n');
      console.log('  wrote ' + BUDGET_FILE);
    }
    console.log(`\n  ${called.length} routes budgeted · ${fired.length + shallow.length} fired (${shallow.length} answered 4xx on the empty stub) · ${notFired.length} budgeted, not fired`);
    if (notFired.length) { console.log('\n  BUDGETED, NOT FIRED:'); notFired.forEach((n) => console.log('    ' + n.route.padEnd(52) + n.why)); }
    const worst = fired.concat(shallow).sort((a, b) => (b.wire - a.wire) || (b.trips - a.trips)).slice(0, 5);
    console.log('\n  FIVE WORST (statements on the wire, then X-DB-Trips):'); worst.forEach((w) => console.log('    ' + String(w.wire).padStart(3) + ' stmts · ' + w.trips + ' trips  ' + w.route + '  (status ' + w.status + ')'));
  } catch (e) { fail++; console.log('  FAIL the measurement ran   ' + (e && e.stack)); }
  console.log(`\n  ${pass} checks · ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
});
