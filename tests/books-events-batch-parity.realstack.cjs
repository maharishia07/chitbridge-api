'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/books-events-batch-parity.realstack.cjs - bank lines posted ONE BY ONE (POST /events) and IN A BATCH (POST /events/batch) make THE SAME BOOKS, on a REAL Postgres as cb_app (RLS on).
 * WHY: the batch door posts a statement's lines faster than the single door (one settings read per batch, no look-alike scan whose warning the batch answer never carried). Speed must change NOTHING in the books.
 * HAND RULE (no figure is recomputed here: the two doors are compared with each other, shop A = one by one, shop B = batches of 100, the same lines in the same order, AUD minor units, made-up shops):
 *   for each size (1, 63; 5000 when PARITY_SIZES names it, a booked SIT box only):
 *     P1 every line posted on both doors · P2 the same entry numbers per reference, each series 1..n with NO gap · P3 the same journal lines (ledger code, Dr, Cr, tax rate) per reference
 *     P4 the same carried balances per ledger · P5 the same GST return boxes (GET /returns) · P6 the same number of rows in EVERY table that holds the shop's rows (the audit trail included), bar the per-request ones named in PER_REQUEST
 *   refusals, the same on both doors (shop C single, shop D batch):
 *     R1 the same reference again, same body -> duplicate true, the same entry · R2 the same reference, another amount -> 409 EVENT_REF_REUSED, nothing posted
 *     R3 a bank line reversed, then sent again with ANOTHER body -> the same answer on both doors (today: 409 EVENT_REF_REUSED naming the reversed entry), nothing posted
 *     R4 a bank line reversed, then sent again with the SAME body -> a fresh entry (b947), on both doors
 *     R5 a batch of [good, bad, good]: the bad line is refused by its index and writes nothing, the two good ones post with consecutive numbers
 *   cost (printed; S1 is a ceiling so the saving cannot be undone silently):
 *     S1 a batch of 63 lines reads the books setting at most SETTING_READS_PER_BATCH times (it was about 17 a line) · the statements and the milliseconds a line, both doors, are printed for the PR
 * Throwaway database only; run on a booked SIT box (toolset/sit-realstack.sh), never the laptop. CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 * MIN refusal: R2, R3, R5 · MIN fail-closed: the run refuses any database that is not a local throwaway as cb_app
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exitCode = 3; return; }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'batchparity_test_secret_at_least_32_chars';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');
const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));

/* ── the statement counter: every statement the api sends, by its first words (the pg client is the one door to the database) ── */
const pg = require('pg');
const counter = { on: false, total: 0, by: new Map() };
const sentQuery = pg.Client.prototype.query;
pg.Client.prototype.query = function countedQuery(config) {
  if (counter.on) {
    const text = typeof config === 'string' ? config : (config && config.text) || '';
    const head = String(text).replace(/\s+/g, ' ').trim().slice(0, 64);
    counter.total += 1;
    counter.by.set(head, (counter.by.get(head) || 0) + 1);
  }
  return sentQuery.apply(this, arguments);
};
/** runs `work` with the counter on → { out, ms, statements, by } */
async function counted(work) {
  counter.on = true; counter.total = 0; counter.by = new Map();
  const started = Date.now();
  try {
    const out = await work();
    return { out, ms: Date.now() - started, statements: counter.total, by: counter.by };
  } finally { counter.on = false; }
}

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

const SIZES = String(process.env.PARITY_SIZES || '1,63').split(',').map((text) => Number(text.trim())).filter((size) => size > 0);
const CHECKS_PER_SIZE = 7, REFUSAL_CHECKS = 10, COST_CHECKS = 1;
const EXPECTED = SIZES.length * CHECKS_PER_SIZE + REFUSAL_CHECKS + COST_CHECKS;
const BATCH_LIMIT = 100;
const SETTING_READS_PER_BATCH = 4; /* the gate's read, the held-batch look and at most two more for the whole batch; one read a line (63) or more fails */
/* tables whose rows follow the REQUESTS, not the entries: one request a line on the single door, one a hundred lines on the batch door */
const PER_REQUEST = new Set((process.env.PARITY_PER_REQUEST || 'idempotency_keys,request_log,api_request_log').split(','));
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const RUN = 'bp' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = shopToday('Australia/Sydney');
let base = '', shopCount = 0;

async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bp-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
/** a made-up AU shop, GST registered, quarterly, accrual, its ledger on → { E, own } */
async function makeShop() {
  const net = require(path.join(API, 'src', 'services', 'network'));
  const bridgeId = 'CB' + RUN + (shopCount++).toString(36);
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Parity ' + bridgeId, bridgeId.toLowerCase()]);
  await net.nodeOf(identity.identity_id, { ensure: true });
  const E = identity.identity_id;
  await withEntity(E, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, E, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, E));
  const own = { identity_id: E, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
  const enabled = await call(own, 'POST', '/api/books/enable', {});
  if (enabled.status !== 200) throw new Error('the ledger did not switch on: ' + JSON.stringify(enabled));
  return { E, own };
}
/** the bank reference of line `index` (24 hex + the line's count, the form lib/bank-source-ref reads) */
const bankRef = (index, salt) => 'bank:' + crypto.createHash('sha1').update(RUN + ':' + (salt || '') + ':' + index).digest('hex').slice(0, 24) + '-1';
/** line `index` of a made-up statement: three shapes in turn (a cost with GST, an income with GST, a cost with none), the amount moving with the index */
function lineOf(index, salt) {
  const net = 1000 + ((index * 370) % 90000), shape = index % 3, client_ref = bankRef(index, salt);
  if (shape === 0) return { kind: 'expense', class: 'bank_charges', date: day, amount_minor: net, input_tax_minor: net / 10, paid_from: 'bank', narration: 'Statement line ' + index, client_ref };
  if (shape === 1) return { kind: 'other_income', class: 'interest_received', date: day, amount_minor: net, output_tax_minor: net / 10, into: 'bank', narration: 'Statement line ' + index, client_ref };
  return { kind: 'expense', class: 'rent', date: day, amount_minor: net, paid_from: 'bank', narration: 'Statement line ' + index, client_ref };
}
const linesOf = (size, salt) => Array.from({ length: size }, (_, index) => lineOf(index, salt));
/** the single door: each line its own request → the answers, in order */
async function postOneByOne(shop, lines) {
  const answers = [];
  for (const line of lines) answers.push(await call(shop.own, 'POST', '/api/books/events', line));
  return answers.map((answer) => ({ ok: answer.status === 200 && !!answer.body && answer.body.ok !== false, status: answer.status, code: answer.body && answer.body.code, entry_id: answer.body && answer.body.entry_id, entry_no: answer.body && answer.body.entry_no, duplicate: !!(answer.body && answer.body.duplicate) }));
}
/** the batch door: the lines in requests of BATCH_LIMIT → one answer a line, in order */
async function postInBatches(shop, lines) {
  const answers = [];
  for (let from = 0; from < lines.length; from += BATCH_LIMIT) {
    const sent = await call(shop.own, 'POST', '/api/books/events/batch', { events: lines.slice(from, from + BATCH_LIMIT) });
    if (sent.status !== 200 || !sent.body || !Array.isArray(sent.body.results)) throw new Error('the batch was not taken: ' + JSON.stringify(sent).slice(0, 600));
    sent.body.results.forEach((row) => answers.push({ ok: row.ok === true, status: row.ok ? 200 : row.status, code: row.code, entry_id: row.entry_id, entry_no: row.entry_no, duplicate: !!row.duplicate }));
  }
  return answers;
}
/* ── what the books hold, read as the shop (cb_app, RLS on) ── */
const read = (E, text) => withEntity(E, (h) => h.query(text, [E])).then((result) => result.rows);
const entriesOf = (E) => read(E, "SELECT source_ref, entry_no, series, to_char(posting_date, 'YYYY-MM-DD') AS posting_date, to_char(doc_date, 'YYYY-MM-DD') AS doc_date, fiscal_year, period, source_gen FROM journal_entry WHERE entity_id = $1 ORDER BY source_ref, source_gen");
const journalOf = (E) => read(E, 'SELECT e.source_ref, e.source_gen, l.line_no, a.code, l.dr_minor::text AS dr, l.cr_minor::text AS cr, l.currency, l.tax_rate::text AS tax_rate FROM journal_line l JOIN journal_entry e ON e.entry_id = l.entry_id JOIN ledger_account a ON a.account_id = l.account_id WHERE l.entity_id = $1 ORDER BY e.source_ref, e.source_gen, l.line_no');
const balancesOf = (E) => read(E, 'SELECT a.code, b.fiscal_year, b.period, b.currency, b.dr_minor::text AS dr, b.cr_minor::text AS cr, b.line_count FROM account_balance b JOIN ledger_account a ON a.account_id = b.account_id WHERE b.entity_id = $1 ORDER BY a.code, b.fiscal_year, b.period, b.party_key');
const boxesOf = async (shop) => { const got = await call(shop.own, 'GET', '/api/books/returns?on=' + day); return got.status + ':' + JSON.stringify(((got.body && got.body.boxes) || []).map((box) => [box.code, box.amount_minor, box.tax_minor])); };
/** each series holds 1..n with no gap and no number twice → the list of faults (empty = good) */
function numberingFaults(entries) {
  const bySeries = new Map();
  entries.forEach((entry) => { const cut = String(entry.entry_no).lastIndexOf('/'), head = entry.entry_no.slice(0, cut); bySeries.set(head, (bySeries.get(head) || []).concat(Number(entry.entry_no.slice(cut + 1)))); });
  const faults = [];
  bySeries.forEach((numbers, head) => { numbers.sort((a, b) => a - b); numbers.forEach((number, at) => { if (number !== at + 1) faults.push(head + ' holds ' + number + ' at place ' + (at + 1)); }); });
  return faults.slice(0, 5);
}
/** the rows each table holds for the shop, every table that carries an entity_id (read by the owner role: RLS would hide what it does not own) → { table: count } */
async function rowCounts(owner, E) {
  const tables = await owner.query("SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema WHERE c.table_schema = 'public' AND c.column_name = 'entity_id' AND t.table_type = 'BASE TABLE' ORDER BY 1");
  const counts = {};
  for (const row of tables.rows) {
    const found = await owner.query('SELECT count(*)::int AS n FROM ' + JSON.stringify(row.table_name) + ' WHERE entity_id::text = $1', [String(E)]);
    if (found.rows[0].n) counts[row.table_name] = found.rows[0].n;
  }
  return counts;
}
const differing = (one, other) => [...new Set(Object.keys(one).concat(Object.keys(other)))].filter((table) => !PER_REQUEST.has(table) && one[table] !== other[table]).map((table) => table + ' ' + (one[table] || 0) + ' vs ' + (other[table] || 0));
const topOf = (by, lines) => [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([head, count]) => '      ' + (count / lines).toFixed(2) + ' a line  ' + head).join('\n');

/** one size: the same lines through both doors, then the books compared */
async function paritySize(owner, size) {
  const single = await makeShop(), batch = await makeShop(), lines = linesOf(size, 'size' + size);
  const one = await counted(() => postOneByOne(single, lines));
  const many = await counted(() => postInBatches(batch, lines));
  console.log('  COST size=' + size + ' single: ' + one.ms + ' ms, ' + (one.ms / size).toFixed(1) + ' ms a line, ' + (one.statements / size).toFixed(1) + ' statements a line · batch: ' + many.ms + ' ms, ' + (many.ms / size).toFixed(1) + ' ms a line, ' + (many.statements / size).toFixed(1) + ' statements a line');
  if (size === 63 || process.env.PARITY_TOP) console.log('    batch door, statements a line:\n' + topOf(many.by, size) + '\n    single door, statements a line:\n' + topOf(one.by, size));
  ok(size + ' P1 every line posted on both doors', one.out.every((row) => row.ok && !row.duplicate) && many.out.every((row) => row.ok && !row.duplicate) && many.out.length === size, JSON.stringify([one.out.find((row) => !row.ok), many.out.find((row) => !row.ok)]));
  const [entriesA, entriesB] = [await entriesOf(single.E), await entriesOf(batch.E)];
  ok(size + ' P2 the same entry number, day and period under every reference', entriesA.length === size + 0 && JSON.stringify(entriesA) === JSON.stringify(entriesB), JSON.stringify([entriesA.length, entriesB.length, entriesA[0], entriesB[0]]));
  ok(size + ' P2 each series is 1..n with no gap, on both doors', numberingFaults(entriesA).length === 0 && numberingFaults(entriesB).length === 0, JSON.stringify([numberingFaults(entriesA), numberingFaults(entriesB)]));
  const [journalA, journalB] = [await journalOf(single.E), await journalOf(batch.E)];
  ok(size + ' P3 the same journal lines (ledger, Dr, Cr, tax rate)', journalA.length >= size * 2 && JSON.stringify(journalA) === JSON.stringify(journalB), journalA.length + ' vs ' + journalB.length);
  ok(size + ' P4 the same carried balances per ledger', JSON.stringify(await balancesOf(single.E)) === JSON.stringify(await balancesOf(batch.E)));
  const [boxesA, boxesB] = [await boxesOf(single), await boxesOf(batch)];
  ok(size + ' P5 the same GST return boxes', /^200:\[\[/.test(boxesA) && boxesA === boxesB, boxesA.slice(0, 300) + ' vs ' + boxesB.slice(0, 300));
  const [countsA, countsB] = [await rowCounts(owner, single.E), await rowCounts(owner, batch.E)];
  ok(size + ' P6 the same number of rows in every table of the shop (audit trail included)', countsA.journal_entry === size && differing(countsA, countsB).length === 0, JSON.stringify(differing(countsA, countsB)) + ' · single ' + JSON.stringify(countsA));
  return { one, many };
}

/** the refusals, the same on both doors: `send(shop, line)` is the door → the checks' facts */
async function refusalFacts(shop, send) {
  const live = async (ref) => (await read(shop.E, 'SELECT j.entry_id, j.source_ref, j.source_gen, (SELECT count(*) FROM journal_entry r WHERE r.entity_id = j.entity_id AND r.reverses_entry_id = j.entry_id)::int AS back FROM journal_entry j WHERE j.entity_id = $1 ORDER BY j.created_at')).filter((row) => row.source_ref === ref);
  const rent = (ref, minor, klass) => ({ kind: 'expense', class: klass || 'rent', date: day, amount_minor: minor, paid_from: 'bank', narration: 'Rent from the bank', client_ref: ref });
  const REF = bankRef(1, 'refusal'), SRC = 'ev:expense:' + REF, facts = {};
  const first = await send(shop, rent(REF, 12000));
  const again = await send(shop, rent(REF, 12000));
  facts.replay = [first.ok, again.ok, again.duplicate, again.entry_id === first.entry_id, (await live(SRC)).length];
  const other = await send(shop, rent(REF, 13000));
  facts.otherBody = [other.ok, other.status, other.code, (await live(SRC)).length];
  const undone = await call(shop.own, 'POST', '/api/books/entries/' + first.entry_id + '/reverse', { reason: 'Undo line, parity test' });
  const changed = await send(shop, rent(REF, 12000, 'bank_charges'));
  facts.reversedOtherBody = [undone.status, changed.ok, changed.status, changed.code, (await live(SRC)).length];
  const same = await send(shop, rent(REF, 12000));
  const rowsNow = await live(SRC);
  facts.reversedSameBody = [same.ok, same.duplicate, same.entry_id !== first.entry_id, rowsNow.length, rowsNow.filter((row) => !row.back).length, rowsNow[rowsNow.length - 1].source_gen];
  return facts;
}
async function refusals() {
  const single = await makeShop(), batch = await makeShop();
  const viaSingle = async (shop, line) => (await postOneByOne(shop, [line]))[0], viaBatch = async (shop, line) => (await postInBatches(shop, [line]))[0];
  const one = await refusalFacts(single, viaSingle), many = await refusalFacts(batch, viaBatch);
  const said = (key) => JSON.stringify([one[key], many[key]]);
  ok('R1 the same reference and body again: duplicate true, the same entry, ONE entry (single door)', JSON.stringify(one.replay) === '[true,true,true,true,1]', said('replay'));
  ok('R1 the batch door answers the same', JSON.stringify(many.replay) === JSON.stringify(one.replay), said('replay'));
  ok('R2 the same reference, another amount: 409 EVENT_REF_REUSED, still ONE entry (single door)', JSON.stringify(one.otherBody) === '[false,409,"EVENT_REF_REUSED",1]', said('otherBody'));
  ok('R2 the batch door refuses the same', JSON.stringify(many.otherBody) === JSON.stringify(one.otherBody), said('otherBody'));
  ok('R3 a REVERSED bank line sent again with another body: refused 409 EVENT_REF_REUSED, nothing posted (single door)', JSON.stringify(one.reversedOtherBody) === '[200,false,409,"EVENT_REF_REUSED",1]', said('reversedOtherBody'));
  ok('R3 the batch door still refuses it, the same way', JSON.stringify(many.reversedOtherBody) === JSON.stringify(one.reversedOtherBody), said('reversedOtherBody'));
  ok('R4 a reversed bank line sent again with the SAME body: a fresh entry, generation 1, ONE live of two (single door)', JSON.stringify(one.reversedSameBody) === '[true,false,true,2,1,1]', said('reversedSameBody'));
  ok('R4 the batch door posts it again the same way', JSON.stringify(many.reversedSameBody) === JSON.stringify(one.reversedSameBody), said('reversedSameBody'));
  /* R5: one bad line in a batch is refused alone */
  const shop = await makeShop(), good = (index) => lineOf(index * 3 + 2, 'r5');
  const mixed = await postInBatches(shop, [good(0), Object.assign(good(1), { class: 'no_such_class_' + RUN }), good(2)]);
  const entries = await entriesOf(shop.E);
  ok('R5 [good, bad, good]: the bad line is refused by its place, the two good ones post', mixed[0].ok && !mixed[1].ok && mixed[1].status >= 400 && mixed[1].status < 500 && mixed[2].ok && entries.length === 2, JSON.stringify(mixed));
  ok('R5 the refused line took no number: the two entries are 1 and 2 of their series', numberingFaults(entries).length === 0, JSON.stringify(entries.map((entry) => entry.entry_no)));
}
/** S1: the settings are read for the batch, not for the line */
async function settingCost() {
  const shop = await makeShop(), lines = linesOf(63, 's1');
  const run = await counted(() => postInBatches(shop, lines));
  let reads = 0;
  run.by.forEach((count, head) => { if (/FROM books_setting/i.test(head) || /^SELECT s\.entity_id, s\.enabled/.test(head)) reads += count; });
  ok('S1 a batch of 63 lines reads the books setting at most ' + SETTING_READS_PER_BATCH + ' times (not once or more a line)', run.out.every((row) => row.ok) && reads <= SETTING_READS_PER_BATCH, reads + ' reads, ' + run.statements + ' statements in all');
}

async function main() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-events-batch.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const owner = new pg.Client({ connectionString: process.env.CB_OWNER_DB_URL || process.env.TRUTH_DB });
  await owner.connect();
  try {
    await paritySize(owner, 1); /* also warms the pack, chart and schema probes, so the timed sizes below start warm */
    for (const size of SIZES.filter((one) => one !== 1)) await paritySize(owner, size);
    if (SIZES.indexOf(1) < 0) pass -= CHECKS_PER_SIZE; /* the warm-up is not one of the asked sizes: its checks still had to pass (a FAIL stays a fail), they are only not counted twice */
    await refusals();
    await settingCost();
  } finally { await owner.end(); server.close(); }
}
main().then(() => {
  ok('the run counted every check', pass + fail >= EXPECTED, pass + ' passed + ' + fail + ' failed of ' + EXPECTED);
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail || pass < EXPECTED ? 1 : 0);
}, (failure) => { console.error(failure); process.exit(1); });
