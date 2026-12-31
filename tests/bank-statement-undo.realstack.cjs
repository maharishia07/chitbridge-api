'use strict';
/**
 * tests/bank-statement-undo.realstack.cjs - "Undo this statement" (lane bank-undo-1216) on REAL Postgres as cb_app (RLS on), through the real routes.
 * OWNS      the proof that POST /api/books/bank/statements/:file_id/undo reverses exactly the entries one kept file posted, in one transaction, and refuses the rest in words.
 * USES      lib/bank-statement-undo.js · lib/bank-statement-undo-route.js · migrations/b942_bank_statement_undo.sql + b963 (applied through ADMIN_DATABASE_URL, or already there)
 * FAILS WHEN  the live set is read without the file filter (a neighbour's entries go), a signed month is undone, a list that is not the file's is accepted, the 'undone' event is not written, a file of another shop is linked,
 *             or the api answers anything but 503 before b942.
 * HAND FIGURES (AUD minor units, the bank ledger is debit-positive; every entry dated today in the shop's zone):
 *   shop M: P (no file, typed by hand) bank Dr 50000 -> books 50000.   File A: A1 bank Dr 10000 (sales) · A2 bank Cr 2500 (expense) · A3 bank Dr 4000 (sales) -> books 61500.
 *   undo A (list = A1,A2,A3) -> THREE reversals, bank 50000 again, the sales ledger net 0 (14000 Cr - 14000 Dr), the expense ledger net 0, P untouched.
 *   a second undo of A -> 409 UNDO_NOTHING_LEFT, nothing posted. A list naming A1 and A2 only (A3 missing) -> 409 UNDO_LIST_CHANGED, nothing posted.
 *   overlapping files F1 (X1 bank Dr 3000 · X2 bank Dr 700) and F2 (Y1 bank Dr 900): books 50000 + 3700 + 900 = 54600; undo F1 -> 50900 (only Y1 and P remain); a list for F1 that names Y1 -> UNDO_LIST_CHANGED.
 *   an entry typed with the id of ANOTHER shop's file -> 404 STATEMENT_NOT_FOUND in words, nothing posted.
 *   shop G: G1 (file H) bank Dr 8000, the month signed off at 8000 -> undo refused 409 UNDO_MONTH_SIGNED, books still 8000; re-open the sign-off, undo -> books 0.
 *   before b942 (UNDO_SCHEMA=before: the column is dropped in the THROWAWAY database only) -> 503 BOOKS_NOT_MIGRATED, nothing posted.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> ADMIN_DATABASE_URL=postgres://postgres:...@<same host>/<same db> [UNDO_SCHEMA=before] node tests/bank-statement-undo.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const hostOk = (u) => { const p = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(u || ''); return p && ALLOWED_HOSTS.test(p[2]) ? p[1] : null; };
if (hostOk(url) !== 'cb_app') { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
const MODE = process.env.UNDO_SCHEMA === 'before' ? 'before' : 'after';
const ADMIN = process.env.ADMIN_DATABASE_URL || process.env.CB_OWNER_DB_URL || '';
if (!hostOk(ADMIN)) { console.error('REFUSED: needs ADMIN_DATABASE_URL (postgres role, the same throwaway db) to set the schema'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.CB_TRIPS = '1'; /* the round trips of the happy path are read off X-DB-Trips, the header a live server sends (lib/trips.js) */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bankundo_test_secret_at_least_32_chars_pad';
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const express = require('express');
const API = path.join(__dirname, '..');
const { shopToday } = require('./lib/shop-day.cjs');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  let who;
  try { who = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const EXPECTED = MODE === 'before' ? 4 : 54; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const RUN = 'bu' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const ZONE = 'Australia/Sydney';
const today = shopToday(ZONE);

async function adminRun(sqls) {
  const { Client } = require('pg');
  const client = new Client({ connectionString: ADMIN });
  await client.connect();
  try { for (const sql of sqls) await client.query(sql); } finally { await client.end(); }
}
async function setSchema() {
  const drop = 'ALTER TABLE journal_entry DROP COLUMN IF EXISTS file_id';
  if (MODE === 'before') return adminRun([drop]); /* the world before b942, as the door sees it: no column */
  /* b942 rewrites the event check WITHOUT 'counted': run on a database that already holds counted rows it is refused. So it runs only where its column is missing (dropped by the -before twin, or never applied); b963 is safe to repeat */
  const { Client } = require('pg');
  const client = new Client({ connectionString: ADMIN });
  await client.connect();
  const sql = (name) => fs.readFileSync(path.join(API, 'migrations', name), 'utf8');
  try {
    const has = await client.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'journal_entry' AND column_name = 'file_id'");
    if (!has.rows.length) await client.query(sql('b942_bank_statement_undo.sql').replace("'downloaded', 'undone')", "'downloaded', 'undone', 'counted')"));
    await client.query(sql('b963_bank_statement_open_lines.sql'));
  } finally { await client.end(); }
}
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Undo ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bu-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let parsed = null;
  try { parsed = await res.json(); } catch (_) { parsed = null; }
  return { status: res.status, body: parsed, trips: Number(res.headers.get('x-db-trips')) };
}
async function shopOf(tag) {
  const M = await business(tag);
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  const on = await call(ownerOf(M), 'POST', '/api/books/enable', {});
  ok('the ledger of ' + tag + ' is on', on.status === 200, JSON.stringify(on));
  const rows = (await withEntity(M.id, (h) => h.query('SELECT account_id, code, role FROM ledger_account WHERE entity_id = $1 AND NOT is_group ORDER BY code', [M.id]))).rows;
  const others = rows.filter((r) => r.role !== 'bank' && !/tax|gst|bas/i.test(String(r.role || '')));
  M.A = { bank: rows.find((r) => r.role === 'bank'), k1: others.find((r) => r.role === 'sales') || others[0], k2: others.filter((r) => r.role === 'expense')[0] || others[others.length - 1] };
  return M;
}
/** keep a statement file row for the shop's bank account (the box's own insert shape; the bytes are not needed for the link) */
async function fileOf(M, name, from, to) {
  const sha = crypto.randomBytes(32).toString('hex');
  return (await withEntity(M.id, (h) => h.query("INSERT INTO bank_statement_file (entity_id, account_id, period_from, period_to, currency, sha256, attachment_id, name, size, mime, source) VALUES ($1, $2, $3, $4, 'AUD', $5, $6, $7, 10, 'text/csv', 'owner') RETURNING id", [M.id, M.A.bank.account_id, from, to, sha, crypto.randomUUID(), name]))).rows[0].id;
}
let line = 0;
/** one journal entry from a statement line: bankDr (money in) or bankCr (money out); fileId stamps the link; → { status, body, entry_id } */
async function post(M, tag, bankDr, bankCr, fileId) {
  line++;
  const fp = (RUN.replace(/[^0-9a-f]/g, 'a') + crypto.randomBytes(12).toString('hex')).slice(0, 24);
  const lines = bankDr ? [{ code: M.A.bank.code, dr_minor: bankDr }, { code: M.A.k1.code, cr_minor: bankDr }] : [{ code: M.A.k2.code, dr_minor: bankCr }, { code: M.A.bank.code, cr_minor: bankCr }];
  const body = { narration: 'undo ' + tag, date: today, lines, client_ref: 'bank:' + fp + '-' + line };
  if (fileId) body.statement_file_id = fileId;
  const made = await call(ownerOf(M), 'POST', '/api/books/entries', body);
  return Object.assign(made, { entry_id: made.body && made.body.entry_id, entry_no: made.body && made.body.entry_no });
}
const bankNow = (M) => withEntity(M.id, (h) => require(path.join(API, 'lib', 'books-closing')).closingAsAt(h, M.id, M.A.bank, today, 'AUD'));
const liveCount = (M) => withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1', [M.id])).then((r) => r.rows[0].n);
const reversalsOf = (M) => withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND reverses_entry_id IS NOT NULL', [M.id])).then((r) => r.rows[0].n);
const linkOf = (M, id) => withEntity(M.id, (h) => h.query('SELECT file_id FROM journal_entry WHERE entity_id = $1 AND entry_id = $2', [M.id, id])).then((r) => (r.rows[0] || {}).file_id || null);
const undo = (M, fileId, ids, reason) => call(ownerOf(M), 'POST', '/api/books/bank/statements/' + fileId + '/undo', { entry_ids: ids, reason: reason === undefined ? 'Wrong file' : reason });
const codeOf = (r) => r.body && (r.body.code || (r.body.legacy && r.body.legacy.code));

async function main() {
  await setSchema();
  const app = express();
  app.use(require(path.join(API, 'lib', 'trips.js')).middleware());
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-events-batch.js'))); /* the batch door is its own router in server.js */
  app.use('/api/books', require(path.join(API, 'routes', 'books-statement-count.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    if (MODE === 'before') {
      const M = await shopOf('b');
      const f = await fileOf(M, 'before.csv', today, today);
      const e1 = await post(M, 'b1', 5000, 0, f);
      ok('before b942: an entry typed with a statement id still posts (no link written)', e1.status === 200 && !!e1.entry_id, JSON.stringify(e1.body));
      const out = await undo(M, f, [e1.entry_id]);
      ok('before b942: undo answers 503 BOOKS_NOT_MIGRATED in words', out.status === 503 && codeOf(out) === 'BOOKS_NOT_MIGRATED', JSON.stringify(out));
      ok('before b942: nothing was reversed', (await reversalsOf(M)) === 0 && (await bankNow(M)) === 5000);
      return;
    }
    const M = await shopOf('m'), N = await shopOf('n');
    const P = await post(M, 'P', 50000, 0, null);
    ok('P (typed by hand, no file) posts; books 50000', P.status === 200 && (await bankNow(M)) === 50000, JSON.stringify(P.body));
    ok('P carries no file link', (await linkOf(M, P.entry_id)) === null);

    /* 1 - a fresh statement, undone */
    const A = await fileOf(M, 'a.csv', today, today);
    const A1 = await post(M, 'A1', 10000, 0, A), A2 = await post(M, 'A2', 0, 2500, A), A3 = await post(M, 'A3', 4000, 0, A);
    ok('1 three entries post under file A', [A1, A2, A3].every((x) => x.status === 200 && x.entry_id), JSON.stringify([A1.body, A2.body, A3.body]));
    ok('1 each carries file A as its link', (await linkOf(M, A1.entry_id)) === A && (await linkOf(M, A3.entry_id)) === A);
    ok('1 books are 50000 + 10000 - 2500 + 4000 = 61500', (await bankNow(M)) === 61500, String(await bankNow(M)));
    const countBefore = await liveCount(M);
    const dry = await call(ownerOf(M), 'GET', '/api/books/bank/statements/' + A + '/undo');
    const dryIds = dry.body && dry.body.live ? dry.body.live.map((x) => x.entry_id).sort() : [];
    ok('1 dry run: 200, may true, the three entries with date, total and narration', dry.status === 200 && dry.body.may === true && dry.body.live.length === 3 && dry.body.live.every((x) => x.date === today && x.narration && Number.isInteger(x.total_minor)), JSON.stringify(dry.body));
    ok('1 dry run totals are 10000, 2500 and 4000', dry.body && dry.body.live.map((x) => x.total_minor).sort((a, b) => a - b).join() === '2500,4000,10000', JSON.stringify(dry.body));
    ok('1 dry run wrote nothing (same entries, no event)', (await liveCount(M)) === countBefore && (await reversalsOf(M)) === 0);
    const noReason = await undo(M, A, [A1.entry_id, A2.entry_id, A3.entry_id], '');
    ok('1 no reason: 422 UNDO_REASON_REQUIRED, nothing posted', noReason.status === 422 && codeOf(noReason) === 'UNDO_REASON_REQUIRED' && (await liveCount(M)) === countBefore, JSON.stringify(noReason));
    const short = await undo(M, A, [A1.entry_id, A2.entry_id], 'Wrong file');
    ok('1 a list that misses A3: 409 UNDO_LIST_CHANGED, nothing posted', short.status === 409 && codeOf(short) === 'UNDO_LIST_CHANGED' && (await liveCount(M)) === countBefore, JSON.stringify(short));
    const withP = await undo(M, A, [A1.entry_id, A2.entry_id, A3.entry_id, P.entry_id]);
    ok('1 a list that adds the hand-typed P: 409 UNDO_LIST_CHANGED, P untouched', withP.status === 409 && codeOf(withP) === 'UNDO_LIST_CHANGED' && (await bankNow(M)) === 61500, JSON.stringify(withP));
    const gone = await undo(M, A, [A1.entry_id, A2.entry_id, A3.entry_id]);
    ok('1 the full list: 200, three reversals', gone.status === 200 && gone.body && gone.body.ok === true && gone.body.reversed.length === 3, JSON.stringify(gone.body));
    console.log('  TRIPS happy path: GET undo ' + dry.trips + ' · POST undo ' + gone.trips + ' (three entries)');
    ok('1 the round trips of the happy path are measured (X-DB-Trips on both)', dry.trips > 0 && gone.trips > 0, JSON.stringify([dry.trips, gone.trips]));
    ok('1 the dry run list equals what the POST took back', JSON.stringify(dryIds) === JSON.stringify([A1.entry_id, A2.entry_id, A3.entry_id].sort()) && gone.body.reversed.map((x) => x.entry_no).sort().join() === dry.body.live.map((x) => x.entry_no).sort().join(), JSON.stringify([dry.body, gone.body]));
    const dryAfter = await call(ownerOf(M), 'GET', '/api/books/bank/statements/' + A + '/undo');
    ok('1 the dry run after the undo: nothing left, may false UNDO_NOTHING_LEFT', dryAfter.status === 200 && dryAfter.body.live.length === 0 && dryAfter.body.may === false && dryAfter.body.why.code === 'UNDO_NOTHING_LEFT', JSON.stringify(dryAfter.body));
    ok('1 the newest entry was taken back first (A3 before A1)', gone.body && gone.body.reversed.map((x) => x.entry_no).join() === [A3, A2, A1].map((x) => x.entry_no).join(), JSON.stringify(gone.body));
    ok('1 books are back to 50000 (hand figure)', (await bankNow(M)) === 50000, String(await bankNow(M)));
    ok('1 exactly three reversal entries; nothing deleted (entries = before + 3)', (await reversalsOf(M)) === 3 && (await liveCount(M)) === countBefore + 3);
    const events = (await withEntity(M.id, (h) => h.query("SELECT event FROM bank_statement_file_event WHERE entity_id = $1 AND file_id = $2 AND event = 'undone'", [M.id, A]))).rows;
    ok("1 one 'undone' event for the file", events.length === 1);
    const again = await undo(M, A, [A1.entry_id, A2.entry_id, A3.entry_id]);
    ok('1 undo again: 409 UNDO_NOTHING_LEFT, no second reversal, no second event', again.status === 409 && codeOf(again) === 'UNDO_NOTHING_LEFT' && (await reversalsOf(M)) === 3, JSON.stringify(again));

    /* 3 - two overlapping files: only its own entries */
    const F1 = await fileOf(M, 'f1.csv', today, today), F2 = await fileOf(M, 'f2.csv', today, today);
    const X1 = await post(M, 'X1', 3000, 0, F1), X2 = await post(M, 'X2', 700, 0, F1), Y1 = await post(M, 'Y1', 900, 0, F2);
    ok('3 books are 50000 + 3000 + 700 + 900 = 54600', (await bankNow(M)) === 54600, String(await bankNow(M)));
    const mixed = await undo(M, F1, [X1.entry_id, X2.entry_id, Y1.entry_id]);
    ok('3 a list for F1 that names F2\'s entry: 409 UNDO_LIST_CHANGED, nothing taken back', mixed.status === 409 && codeOf(mixed) === 'UNDO_LIST_CHANGED' && (await bankNow(M)) === 54600, JSON.stringify(mixed));
    const own = await undo(M, F1, [X1.entry_id, X2.entry_id]);
    ok('3 undo F1 with its own two: 200, two reversals', own.status === 200 && own.body.reversed.length === 2, JSON.stringify(own.body));
    ok('3 books are 54600 - 3700 = 50900 (Y1 and P remain)', (await bankNow(M)) === 50900, String(await bankNow(M)));
    const y = await undo(M, F2, [Y1.entry_id]);
    ok('3 F2 still undoes on its own: 200, books 50000', y.status === 200 && (await bankNow(M)) === 50000, JSON.stringify(y.body) + ' ' + (await bankNow(M)));

    /* 5 - the events door stores the link too (POST /events, source ev:<kind>:bank:...), and the undo takes it back */
    const EV = await fileOf(M, 'ev.csv', today, today);
    line++;
    const evFp = (RUN.replace(/[^0-9a-f]/g, 'a') + crypto.randomBytes(12).toString('hex')).slice(0, 24);
    const evPost = await call(ownerOf(M), 'POST', '/api/books/events', { kind: 'expense', class: 'rent', how: 'bank', date: today, amount_minor: 1800, narration: 'undo event', client_ref: 'bank:' + evFp + '-' + line, statement_file_id: EV });
    ok('5 an expense posted through POST /events with statement_file_id posts', evPost.status === 200 && !!evPost.body.entry_id, JSON.stringify(evPost.body));
    ok('5 its journal_entry.file_id is stored (the source_ref is ev:expense:bank:...)', (await linkOf(M, evPost.body.entry_id)) === EV);
    ok('5 books are 50000 - 1800 = 48200', (await bankNow(M)) === 48200, String(await bankNow(M)));
    const evDry = await call(ownerOf(M), 'GET', '/api/books/bank/statements/' + EV + '/undo');
    ok('5 the dry run lists the event entry', evDry.status === 200 && evDry.body.live.length === 1 && evDry.body.live[0].entry_id === evPost.body.entry_id && evDry.body.may === true, JSON.stringify(evDry.body));
    const evUndo = await undo(M, EV, [evPost.body.entry_id]);
    ok('5 undo takes the event entry back: 200, books 50000 again', evUndo.status === 200 && evUndo.body.reversed.length === 1 && (await bankNow(M)) === 50000, JSON.stringify(evUndo.body) + ' ' + (await bankNow(M)));

    /* 6 - the batch door (what the web's bank page posts through): an expense and a contra in one POST /events/batch, both linked */
    const BT = await fileOf(M, 'batch.csv', today, today);
    const fpOf = () => (RUN.replace(/[^0-9a-f]/g, 'a') + crypto.randomBytes(12).toString('hex')).slice(0, 24);
    const refX = 'bank:' + fpOf() + '-91', refC = 'bank:' + fpOf() + '-92';
    const batch = await call(ownerOf(M), 'POST', '/api/books/events/batch', { events: [
      { kind: 'expense', class: 'rent', how: 'bank', date: today, amount_minor: 900, narration: 'undo batch expense', client_ref: refX, statement_file_id: BT },
      { kind: 'contra', from: 'bank', to: 'cash', date: today, amount_minor: 700, narration: 'undo batch contra', client_ref: refC, statement_file_id: BT }] });
    ok('6 the two-line batch posts both lines', batch.status === 200 && batch.body && batch.body.posted === 2, JSON.stringify(batch.body));
    const linked = (await withEntity(M.id, (h) => h.query("SELECT source_ref, file_id FROM journal_entry WHERE entity_id = $1 AND (source_ref LIKE '%' || $2 OR source_ref LIKE '%' || $3) AND reverses_entry_id IS NULL ORDER BY source_ref", [M.id, refX, refC]))).rows;
    ok('6 BOTH entries (ev:expense:bank:... and contra:bank:...) store file_id = the batch file', linked.length === 2 && linked.every((row) => row.file_id === BT), JSON.stringify(linked));
    ok('6 books are 50000 - 900 - 700 = 48400', (await bankNow(M)) === 48400, String(await bankNow(M)));
    const batchIds = (await withEntity(M.id, (h) => h.query('SELECT entry_id::text AS entry_id FROM journal_entry WHERE entity_id = $1 AND file_id = $2', [M.id, BT]))).rows.map((row) => row.entry_id);
    const batchUndo = await undo(M, BT, batchIds);
    ok('6 undo takes both back: 200, two reversals, books 50000', batchUndo.status === 200 && batchUndo.body.reversed.length === 2 && (await bankNow(M)) === 50000, JSON.stringify(batchUndo.body) + ' ' + (await bankNow(M)));

    /* 7 - FIN-218: counted 0, then undone: not counted again, in the To do and in the Bank list alike */
    const Z = await shopOf('z'), ZF = await fileOf(Z, 'z.csv', today, today);
    const Z1 = await post(Z, 'Z1', 600, 0, ZF);
    const kept = await call(ownerOf(Z), 'POST', '/api/books/bank/statement-files/' + ZF + '/count', { open_lines: 0 });
    const toAnswer = () => withEntity(Z.id, (h) => require(path.join(API, 'lib', 'books-todo-bank-lines')).lineCounts(h, Z.id));
    const listed = async () => ((await call(ownerOf(Z), 'GET', '/api/books/bank/statement-files')).body.files || []).find((x) => x.id === ZF) || {};
    ok('7 all answered: the count 0 is kept, nothing to do', kept.status === 200 && (await toAnswer()).uncounted === 0 && (await listed()).open_lines === 0, JSON.stringify(kept.body));
    const zUndo = await undo(Z, ZF, [Z1.entry_id]), zCounts = await toAnswer();
    ok('7 after Undo this statement: one statement not counted, the To do has its row', zUndo.status === 200 && zCounts.open === 0 && zCounts.uncounted === 1, JSON.stringify([zUndo.body, zCounts]));
    ok('7 and the Bank list says the same: open_lines null, not 0', (await listed()).open_lines === null, JSON.stringify(await listed()));

    /* 8 - a count taken before a later entry on the account is not shown: one person counts, another posts (Athi 31 Dec: the account's number is the number of lines inside) */
    const Y = await shopOf('y'), YF = await fileOf(Y, 'y.csv', today, today);
    const count = (n) => call(ownerOf(Y), 'POST', '/api/books/bank/statement-files/' + YF + '/count', { open_lines: n });
    const inList = async () => ((await call(ownerOf(Y), 'GET', '/api/books/bank/statement-files')).body.files || []).find((x) => x.id === YF) || {};
    const inTodo = () => withEntity(Y.id, (h) => require(path.join(API, 'lib', 'books-todo-bank-lines')).lineCounts(h, Y.id));
    await count(3);
    ok('8 the count 3 is kept and shown', (await inList()).open_lines === 3 && (await inTodo()).open === 3, JSON.stringify(await inList()));
    const Y1 = await post(Y, 'Y1', 0, 300, null);
    ok('8 after an entry on the account: not counted in the list and in the To do, never the old 3', Y1.status === 200 && (await inList()).open_lines === null && (await inTodo()).open === 0 && (await inTodo()).uncounted === 1, JSON.stringify([await inList(), await inTodo()]));
    await count(2);
    ok('8 read again, the count 2 is shown', (await inList()).open_lines === 2 && (await inTodo()).open === 2, JSON.stringify(await inList()));

    /* a file of another shop is never linked */
    const foreign = await fileOf(N, 'n.csv', today, today);
    const before = await liveCount(M);
    const wrong = await post(M, 'W', 1200, 0, foreign);
    ok('4 an entry typed with ANOTHER shop\'s statement id: 404 STATEMENT_NOT_FOUND in words, nothing posted', wrong.status === 404 && codeOf(wrong) === 'STATEMENT_NOT_FOUND' && (await liveCount(M)) === before, JSON.stringify(wrong.body));
    const U = await post(N, 'U', 1100, 0, null);
    const dryN = await call(ownerOf(N), 'GET', '/api/books/bank/statements/' + foreign + '/undo');
    ok('4 dry run of a file with no linked entry: an unlinked bank entry is listed as before_undo, may false', dryN.status === 200 && dryN.body.live.length === 0 && dryN.body.may === false && dryN.body.not_linked.some((x) => x.entry_no === U.entry_no && x.why === 'before_undo'), JSON.stringify(dryN.body));
    const dryStranger = await call(ownerOf(N), 'GET', '/api/books/bank/statements/' + A + '/undo');
    ok('4 dry run of another shop\'s file: 404', dryStranger.status === 404, JSON.stringify(dryStranger.body));
    const stranger = await undo(N, A, [A1.entry_id]);
    ok('4 another shop cannot undo this shop\'s file: 404', stranger.status === 404, JSON.stringify(stranger.body));

    /* 2 - a signed month is refused, then allowed after the re-open */
    const G = await shopOf('g');
    const H = await fileOf(G, 'h.csv', today, today);
    const G1 = await post(G, 'G1', 8000, 0, H);
    ok('2 G1 posts under file H; books 8000', G1.status === 200 && (await bankNow(G)) === 8000, JSON.stringify(G1.body));
    const sign = await call(ownerOf(G), 'POST', '/api/books/bank/statements', { account: G.A.bank.code, period_from: today, period_to: today, opening_minor: 0, closing_bank_minor: 8000, closing_books_minor: 8000, difference_minor: 0, exceptions_minor: 0, unmatched_lines: 0, currency: 'AUD', file_hash: crypto.randomBytes(8).toString('hex') });
    ok('2 the month signs off at 8000', sign.status === 201, JSON.stringify(sign.body));
    const dryG = await call(ownerOf(G), 'GET', '/api/books/bank/statements/' + H + '/undo');
    ok('2 dry run of a signed month: the entry is listed, may false UNDO_MONTH_SIGNED', dryG.status === 200 && dryG.body.live.length === 1 && dryG.body.may === false && dryG.body.why.code === 'UNDO_MONTH_SIGNED', JSON.stringify(dryG.body));
    const refused = await undo(G, H, [G1.entry_id]);
    ok('2 undo of a signed month: 409 UNDO_MONTH_SIGNED, books still 8000, no reversal', refused.status === 409 && codeOf(refused) === 'UNDO_MONTH_SIGNED' && (await bankNow(G)) === 8000 && (await reversalsOf(G)) === 0, JSON.stringify(refused.body));
    const seq = sign.body && sign.body.statement && sign.body.statement.seq;
    const reopen = await call(ownerOf(G), 'POST', '/api/books/bank/statements/' + seq + '/reopen', { account: G.A.bank.code, reason: 'Wrong file signed' });
    ok('2 the sign-off re-opens', reopen.status === 201, JSON.stringify(reopen.body));
    const after = await undo(G, H, [G1.entry_id]);
    ok('2 after the re-open the undo goes through: 200, books 0', after.status === 200 && (await bankNow(G)) === 0, JSON.stringify(after.body));
  } finally {
    server.close();
  }
}
main().then(() => {
  console.log('\n' + pass + ' ok, ' + fail + ' failed');
  if (fail === 0 && pass < EXPECTED) { console.log('FAIL: only ' + pass + ' checks ran, ' + EXPECTED + ' expected'); process.exit(1); }
  process.exit(fail ? 1 : 0);
}).catch((err) => { console.error('bank-statement-undo.realstack FAILED', err && err.stack || err); process.exit(1); });
