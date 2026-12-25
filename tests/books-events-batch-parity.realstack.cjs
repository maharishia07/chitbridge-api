'use strict';
const { shopToday, endedMonthDay, periodRowOf } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/books-events-batch-parity.realstack.cjs - bank lines posted ONE BY ONE (POST /events) and IN A BATCH (POST /events/batch) make THE SAME BOOKS, on a REAL Postgres as cb_app (RLS on).
 * WHY: the batch door posts a statement's lines faster than the single door (one settings read per batch, no look-alike scan whose warning the batch answer never carried). Speed must change NOTHING in the books.
 * HAND RULE (no figure is recomputed here: the two doors are compared with each other, shop A = one by one, shop B = batches of 100, the same lines in the same order, AUD minor units, made-up shops):
 *   for each size (1, 63, 150 = two batch requests, so the numbering and the books are proven ACROSS batches; 5000 when PARITY_SIZES names it, a booked SIT box only), four shapes in turn (a cost with GST, an income with GST, a cost with none, a cost on credit from a supplier):
 *     P1 every line posted on both doors · P2 the same entry number, days, period and narration per reference, each series 1..n with NO gap · P3 the same journal lines (ledger code, Dr, Cr, tax rate, party) per reference
 *     P4 the same carried balances per ledger · P5 the same GST return boxes (GET /returns) · P6 the same number of rows in EVERY table that holds the shop's rows (the audit trail included), bar the per-request ones named in PER_REQUEST
 *     P7 the same party items (the supplier's bills: party, side, kind, amount, pending)
 *   refusals, the same on both doors (one shop per door):
 *     R1 the same reference again, same body -> duplicate true, the same entry · R2 the same reference, another amount -> 409 EVENT_REF_REUSED, nothing posted
 *     R3 a bank line reversed, then sent again with ANOTHER body -> the same answer on both doors (today: 409 EVENT_REF_REUSED naming the reversed entry), nothing posted
 *     R4 a bank line reversed, then sent again with the SAME body -> a fresh entry (b947), on both doors
 *     R5 a batch of [good, bad, good]: the bad line is refused by its index and writes nothing, the two good ones post with consecutive numbers
 *     R6 a LOCKED month: a live reference with another body -> 409 EVENT_REF_REUSED on both · a reversed line with another body -> refused the same way on both, nothing posted · a line sent with if_locked next_open -> the same days and note on both
 *     R7 a reversed bank line sent again with the same journal but ANOTHER payee -> 409 EVENT_REF_REUSED on both; the first payee again -> a fresh entry on both
 *     W1 the look-alike warning: the single door still carries LOOKS_LIKE_EARLIER; a batch row never had a `warnings` key (what dropping the scan on the batch door rests on)
 *   cost (printed; S1 is a ceiling WITH a floor, so the saving cannot be undone silently and the counter cannot go blind):
 *     S1 a batch of 63 lines reads the books setting 1..SETTING_READS_PER_BATCH times, where 63 single posts read it at least 63 times · the statements and the milliseconds a line, both doors, are printed for the PR
 * Throwaway database only; run on a booked SIT box (toolset/sit-realstack.sh), never the laptop. CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 * MIN refusal: R2, R3, R5, R6, R7 · MIN fail-closed: the run refuses any database that is not a local throwaway as cb_app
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

const SIZES = String(process.env.PARITY_SIZES || '1,63,150').split(',').map((text) => Number(text.trim())).filter((size) => size > 0);
const CHECKS_PER_SIZE = 8, REFUSAL_CHECKS = 19, COST_CHECKS = 2;
const EXPECTED = SIZES.length * CHECKS_PER_SIZE + REFUSAL_CHECKS + COST_CHECKS;
const BATCH_LIMIT = 100, COST_LINES = 63;
const SETTING_READS_PER_BATCH = 4; /* the gate's read, the held-batch look and at most two more for the whole batch; one read a line (63) or more fails */
/* tables whose rows follow the REQUESTS, not the entries: one request a line on the single door, one a hundred lines on the batch door */
const PER_REQUEST = new Set(String(process.env.PARITY_PER_REQUEST || 'idempotency_keys,request_log,api_request_log').split(','));
const ZONE = 'Australia/Sydney';
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const RUN = 'bp' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = shopToday(ZONE);
const SUPPLIERS = []; /* two made-up suppliers, on every shop's list: the same party ids on both doors */
let base = '', madeCount = 0;

async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bp-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
/** a made-up AU business row → { id, bridgeId, name } */
async function business(label) {
  const net = require(path.join(API, 'src', 'services', 'network'));
  const bridgeId = 'CB' + RUN + (madeCount++).toString(36);
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, label + ' ' + bridgeId, bridgeId.toLowerCase()]);
  await net.nodeOf(identity.identity_id, { ensure: true });
  return { id: identity.identity_id, bridgeId, name: identity.display_name };
}
/** a made-up AU shop, GST registered, quarterly, accrual, its ledger on, the two suppliers on its list → { E, own } */
async function makeShop() {
  const made = await business('Parity shop'), E = made.id;
  await withEntity(E, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, E, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, E));
  for (const supplier of SUPPLIERS) await withEntity(E, (h) => h.query('INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, $3)', [E, supplier.id, supplier.name]));
  const own = { identity_id: E, bridge_id: made.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: made.name };
  const enabled = await call(own, 'POST', '/api/books/enable', {});
  if (enabled.status !== 200) throw new Error('the ledger did not switch on: ' + JSON.stringify(enabled));
  return { E, own };
}
const hexOf = (index, salt) => crypto.createHash('sha1').update(RUN + ':' + (salt || '') + ':' + index).digest('hex').slice(0, 24);
/** the bank reference of line `index` (24 hex + the line's count, the form lib/bank-source-ref reads) */
const bankRef = (index, salt) => 'bank:' + hexOf(index, salt) + '-1';
/** line `index` of a made-up statement: four shapes in turn, the amount moving with the index */
function lineOf(index, salt) {
  const net = 1000 + ((index * 370) % 90000), shape = index % 4, client_ref = bankRef(index, salt), narration = 'Statement line ' + index;
  if (shape === 0) return { kind: 'expense', class: 'bank_charges', date: day, amount_minor: net, input_tax_minor: net / 10, tax_invoice: 'held', paid_from: 'bank', narration, client_ref }; /* the owner's word that the tax invoice is held: asked above the pack's threshold, kept beside the entry on both doors */
  if (shape === 1) return { kind: 'other_income', class: 'interest_received', date: day, amount_minor: net, output_tax_minor: net / 10, into: 'bank', narration, client_ref };
  if (shape === 2) return { kind: 'expense', class: 'rent', date: day, amount_minor: net, paid_from: 'bank', narration, client_ref };
  return { kind: 'expense', class: 'rent', date: day, amount_minor: net, supplier: SUPPLIERS[index % 8 === 3 ? 0 : 1].id, narration, client_ref: 'credit-' + hexOf(index, salt) }; /* on credit: a party line and a party item */
}
const linesOf = (size, salt) => Array.from({ length: size }, (_, index) => lineOf(index, salt));
const answerOfSingle = (answer) => ({ ok: answer.status === 200 && !!answer.body && answer.body.ok !== false, status: answer.status, code: answer.body && answer.body.code, entry_id: answer.body && answer.body.entry_id, entry_no: answer.body && answer.body.entry_no, duplicate: !!(answer.body && answer.body.duplicate), raw: answer.body });
const answerOfRow = (row) => ({ ok: row.ok === true, status: row.ok ? 200 : row.status, code: row.code, entry_id: row.entry_id, entry_no: row.entry_no, duplicate: !!row.duplicate, raw: row });
/** the single door: each line its own request → the answers, in order */
async function postOneByOne(shop, lines) {
  const answers = [];
  for (const line of lines) answers.push(answerOfSingle(await call(shop.own, 'POST', '/api/books/events', line)));
  return answers;
}
/** the batch door: the lines in requests of BATCH_LIMIT → one answer a line, in order */
async function postInBatches(shop, lines) {
  const answers = [];
  for (let from = 0; from < lines.length; from += BATCH_LIMIT) {
    const sent = await call(shop.own, 'POST', '/api/books/events/batch', { events: lines.slice(from, from + BATCH_LIMIT) });
    if (sent.status !== 200 || !sent.body || !Array.isArray(sent.body.results)) throw new Error('the batch was not taken: ' + JSON.stringify(sent).slice(0, 600));
    sent.body.results.forEach((row) => answers.push(answerOfRow(row)));
  }
  return answers;
}
const viaSingle = async (shop, line) => (await postOneByOne(shop, [line]))[0];
const viaBatch = async (shop, line) => (await postInBatches(shop, [line]))[0];
const reverse = (shop, entryId) => call(shop.own, 'POST', '/api/books/entries/' + entryId + '/reverse', { reason: 'Undo line, parity test' });
/* ── what the books hold, read as the shop (cb_app, RLS on) ── */
const read = (E, text, more) => withEntity(E, (h) => h.query(text, [E].concat(more || []))).then((result) => result.rows);
const entriesOf = (E) => read(E, "SELECT source_ref, entry_no, series, to_char(posting_date, 'YYYY-MM-DD') AS posting_date, to_char(doc_date, 'YYYY-MM-DD') AS doc_date, fiscal_year, period, source_gen, narration FROM journal_entry WHERE entity_id = $1 ORDER BY source_ref, source_gen");
const journalOf = (E) => read(E, 'SELECT e.source_ref, e.source_gen, l.line_no, a.code, l.dr_minor::text AS dr, l.cr_minor::text AS cr, l.currency, l.tax_rate::text AS tax_rate, l.party_id FROM journal_line l JOIN journal_entry e ON e.entry_id = l.entry_id JOIN ledger_account a ON a.account_id = l.account_id WHERE l.entity_id = $1 ORDER BY e.source_ref, e.source_gen, l.line_no');
const balancesOf = (E) => read(E, 'SELECT a.code, b.party_key, b.fiscal_year, b.period, b.currency, b.dr_minor::text AS dr, b.cr_minor::text AS cr, b.line_count FROM account_balance b JOIN ledger_account a ON a.account_id = b.account_id WHERE b.entity_id = $1 ORDER BY a.code, b.fiscal_year, b.period, b.party_key');
const itemsOf = (E) => read(E, 'SELECT party_id, side, kind, ref_kind, amount_minor::text AS amount, pending_minor::text AS pending, currency FROM party_item WHERE entity_id = $1 ORDER BY party_id, amount_minor, kind, side');
const underRef = (E, sourceRef) => read(E, "SELECT j.entry_id, j.source_gen, to_char(j.posting_date, 'YYYY-MM-DD') AS posting_date, to_char(j.doc_date, 'YYYY-MM-DD') AS doc_date, j.narration, (SELECT count(*) FROM journal_entry r WHERE r.entity_id = j.entity_id AND r.reverses_entry_id = j.entry_id)::int AS back FROM journal_entry j WHERE j.entity_id = $1 AND j.source_ref = $2 ORDER BY j.created_at, j.source_gen", [sourceRef]);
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
const topOf = (by, lines) => [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 16).map(([head, count]) => '      ' + (count / lines).toFixed(2) + ' a line  ' + head).join('\n');
/** the first refused lines of a run, by place, with the words (for a failure's message) */
const refusedOf = (answers) => answers.map((row, index) => (row.ok ? null : [index, row.status, row.code, String((row.raw && (row.raw.detail || row.raw.message)) || '').slice(0, 160)])).filter(Boolean).slice(0, 3);
/** the first place two row lists differ → both rows (for a failure's message) */
const firstDifference = (one, other) => { const at = one.findIndex((row, index) => JSON.stringify(row) !== JSON.stringify(other[index])); return JSON.stringify([one.length, other.length, at, one[at], other[at]]); };
const same = (one, other) => JSON.stringify(one) === JSON.stringify(other);

/** one size: the same lines through both doors, then the books compared */
async function paritySize(owner, size) {
  const single = await makeShop(), batch = await makeShop(), lines = linesOf(size, 'size' + size);
  const one = await counted(() => postOneByOne(single, lines));
  const many = await counted(() => postInBatches(batch, lines));
  console.log('  COST size=' + size + ' single: ' + one.ms + ' ms, ' + (one.ms / size).toFixed(1) + ' ms a line, ' + (one.statements / size).toFixed(1) + ' statements a line · batch: ' + many.ms + ' ms, ' + (many.ms / size).toFixed(1) + ' ms a line, ' + (many.statements / size).toFixed(1) + ' statements a line');
  if (size === COST_LINES || process.env.PARITY_TOP) console.log('    batch door, statements a line:\n' + topOf(many.by, size) + '\n    single door, statements a line:\n' + topOf(one.by, size));
  ok(size + ' P1 every line posted on both doors', one.out.every((row) => row.ok && !row.duplicate) && many.out.every((row) => row.ok && !row.duplicate) && many.out.length === size, JSON.stringify([refusedOf(one.out), refusedOf(many.out)]));
  const [entriesA, entriesB] = [await entriesOf(single.E), await entriesOf(batch.E)];
  ok(size + ' P2 the same entry number, days, period and narration under every reference', entriesA.length === size && same(entriesA, entriesB), firstDifference(entriesA, entriesB));
  ok(size + ' P2 each series is 1..n with no gap, on both doors', numberingFaults(entriesA).length === 0 && numberingFaults(entriesB).length === 0, JSON.stringify([numberingFaults(entriesA), numberingFaults(entriesB)]));
  const [journalA, journalB] = [await journalOf(single.E), await journalOf(batch.E)];
  ok(size + ' P3 the same journal lines (ledger, Dr, Cr, tax rate, party)', journalA.length >= size * 2 && same(journalA, journalB), firstDifference(journalA, journalB));
  ok(size + ' P4 the same carried balances per ledger', same(await balancesOf(single.E), await balancesOf(batch.E)));
  const [boxesA, boxesB] = [await boxesOf(single), await boxesOf(batch)];
  ok(size + ' P5 the same GST return boxes', /^200:\[\[/.test(boxesA) && boxesA === boxesB, boxesA.slice(0, 300) + ' vs ' + boxesB.slice(0, 300));
  const [countsA, countsB] = [await rowCounts(owner, single.E), await rowCounts(owner, batch.E)];
  ok(size + ' P6 the same number of rows in every table of the shop (audit trail included)', countsA.journal_entry === size && differing(countsA, countsB).length === 0, JSON.stringify(differing(countsA, countsB)) + ' · single ' + JSON.stringify(countsA));
  const [itemsA, itemsB] = [await itemsOf(single.E), await itemsOf(batch.E)];
  ok(size + ' P7 the same party items (' + itemsA.length + ' rows; one or more for every line on credit)', itemsA.length >= Math.floor(size / 4) && same(itemsA, itemsB), itemsA.length + ' vs ' + itemsB.length + ' ' + JSON.stringify([itemsA[0], itemsB[0]]));
}

const rentLine = (ref, minor, more) => Object.assign({ kind: 'expense', class: 'rent', date: day, amount_minor: minor, paid_from: 'bank', narration: 'Rent from the bank', client_ref: ref }, more);
const told = (answer) => [answer.ok, answer.status, answer.code || null];
/** R1 to R4 through one door (`send`) → the facts the checks compare */
async function refusalFacts(shop, send) {
  const REF = bankRef(1, 'refusal'), SRC = 'ev:expense:' + REF, facts = {};
  const first = await send(shop, rentLine(REF, 12000));
  const again = await send(shop, rentLine(REF, 12000));
  facts.replay = [first.ok, again.ok, again.duplicate, again.entry_id === first.entry_id, (await underRef(shop.E, SRC)).length];
  const other = await send(shop, rentLine(REF, 13000));
  facts.otherBody = told(other).concat((await underRef(shop.E, SRC)).length);
  const undone = await reverse(shop, first.entry_id);
  const changed = await send(shop, rentLine(REF, 12000, { class: 'bank_charges' }));
  facts.reversedOtherBody = [undone.status].concat(told(changed), (await underRef(shop.E, SRC)).length);
  const sameAgain = await send(shop, rentLine(REF, 12000));
  const rowsNow = await underRef(shop.E, SRC);
  facts.reversedSameBody = [sameAgain.ok, sameAgain.duplicate, sameAgain.entry_id !== first.entry_id, rowsNow.length, rowsNow.filter((row) => !row.back).length, rowsNow[rowsNow.length - 1].source_gen];
  return facts;
}
/** R6 through one door: a live line and a reversed line are posted in last month, the month is locked, then each is sent again with another body, and a new line asks to move on (if_locked next_open) */
async function lockedFacts(shop, send) {
  const LOCKED = endedMonthDay(ZONE), last = (ref, minor, more) => rentLine(ref, minor, Object.assign({ date: LOCKED, narration: 'Rent, last month' }, more));
  const LIVE = bankRef(1, 'locked'), GONE = bankRef(2, 'locked'), MOVED = bankRef(3, 'locked'), src = (ref) => 'ev:expense:' + ref;
  const live = await send(shop, last(LIVE, 7000)), gone = await send(shop, last(GONE, 8000));
  const undone = await reverse(shop, gone.entry_id);
  const found = periodRowOf((await call(shop.own, 'GET', '/api/books/periods')).body, LOCKED);
  const lock = found ? await call(shop.own, 'POST', '/api/books/periods/' + found.fy + '/' + found.pno + '/lock', {}) : { status: 0 };
  const liveOther = await send(shop, last(LIVE, 7100)), goneOther = await send(shop, last(GONE, 8100));
  const moved = await send(shop, last(MOVED, 9000, { if_locked: 'next_open' })), movedRows = await underRef(shop.E, src(MOVED));
  return {
    setUp: [live.ok, gone.ok, undone.status, lock.status],
    liveOther: told(liveOther).concat((await underRef(shop.E, src(LIVE))).length),
    goneOther: told(goneOther).concat((await underRef(shop.E, src(GONE))).length),
    moved: [moved.ok, movedRows.length, movedRows[0] && movedRows[0].doc_date === LOCKED, movedRows[0] && movedRows[0].posting_date > LOCKED, movedRows[0] && movedRows[0].posting_date, movedRows[0] && movedRows[0].narration]
  };
}
/** R7 through one door: a bank line with a payee, reversed, sent again to ANOTHER payee (the same journal), then to the first one */
async function payeeFacts(shop, send) {
  const REF = bankRef(1, 'payee'), paidTo = (supplier) => rentLine(REF, 4400, { payee_id: supplier.id, narration: 'Paid to a supplier' });
  const first = await send(shop, paidTo(SUPPLIERS[0]));
  const undone = await reverse(shop, first.entry_id);
  const other = await send(shop, paidTo(SUPPLIERS[1]));
  const afterOther = (await underRef(shop.E, 'ev:expense:' + REF)).length;
  const back = await send(shop, paidTo(SUPPLIERS[0]));
  return { otherPayee: [first.ok, undone.status].concat(told(other), afterOther), firstPayee: [back.ok, back.duplicate, (await underRef(shop.E, 'ev:expense:' + REF)).length] };
}
async function refusals() {
  const single = await makeShop(), batch = await makeShop();
  const one = Object.assign(await refusalFacts(single, viaSingle), await lockedFacts(single, viaSingle), await payeeFacts(single, viaSingle));
  const many = Object.assign(await refusalFacts(batch, viaBatch), await lockedFacts(batch, viaBatch), await payeeFacts(batch, viaBatch));
  const said = (key) => JSON.stringify([one[key], many[key]]), alike = (key) => same(one[key], many[key]);
  ok('R1 the same reference and body again: duplicate true, the same entry, ONE entry (single door)', same(one.replay, [true, true, true, true, 1]), said('replay'));
  ok('R1 the batch door answers the same', alike('replay'), said('replay'));
  ok('R2 the same reference, another amount: 409 EVENT_REF_REUSED, still ONE entry (single door)', same(one.otherBody, [false, 409, 'EVENT_REF_REUSED', 1]), said('otherBody'));
  ok('R2 the batch door refuses the same', alike('otherBody'), said('otherBody'));
  ok('R3 a REVERSED bank line sent again with another body: refused 409 EVENT_REF_REUSED, nothing posted (single door)', same(one.reversedOtherBody, [200, false, 409, 'EVENT_REF_REUSED', 1]), said('reversedOtherBody'));
  ok('R3 the batch door still refuses it, the same way', alike('reversedOtherBody'), said('reversedOtherBody'));
  ok('R4 a reversed bank line sent again with the SAME body: a fresh entry, generation 1, ONE live of two (single door)', same(one.reversedSameBody, [true, false, true, 2, 1, 1]), said('reversedSameBody'));
  ok('R4 the batch door posts it again the same way', alike('reversedSameBody'), said('reversedSameBody'));
  ok('R6 set-up on both doors: two lines in last month, one reversed, the month locked (200)', same(one.setUp, [true, true, 200, 200]) && alike('setUp'), said('setUp'));
  ok('R6 a LOCKED month, a live reference with another body: 409 EVENT_REF_REUSED, still ONE entry (single door)', same(one.liveOther, [false, 409, 'EVENT_REF_REUSED', 1]), said('liveOther'));
  ok('R6 the batch door refuses it the same', alike('liveOther'), said('liveOther'));
  ok('R6 a LOCKED month, a REVERSED line with another body: refused and nothing posted, the same answer on both doors', one.goneOther[0] === false && one.goneOther[1] >= 400 && one.goneOther[3] === 1 && alike('goneOther'), said('goneOther'));
  ok('R6 a line for the locked month sent with if_locked next_open: posted once, its own day kept, in a later open day, the same day and note on both doors', one.moved[0] === true && one.moved[1] === 1 && one.moved[2] === true && one.moved[3] === true && alike('moved'), said('moved'));
  ok('R7 a reversed bank line sent again to ANOTHER payee: 409 EVENT_REF_REUSED, nothing posted (single door)', same(one.otherPayee, [true, 200, false, 409, 'EVENT_REF_REUSED', 1]), said('otherPayee'));
  ok('R7 the batch door refuses it the same; the first payee again posts a fresh entry on both', alike('otherPayee') && same(one.firstPayee, [true, false, 2]) && alike('firstPayee'), said('otherPayee') + said('firstPayee'));
  /* R5: one bad line in a batch is refused alone */
  const shop = await makeShop(), good = (index) => lineOf(index * 4 + 2, 'r5');
  const mixed = await postInBatches(shop, [good(0), Object.assign(good(1), { class: 'no_such_class_' + RUN }), good(2)]);
  const entries = await entriesOf(shop.E);
  ok('R5 [good, bad, good]: the bad line is refused by its place, the two good ones post', mixed[0].ok && !mixed[1].ok && mixed[1].status >= 400 && mixed[1].status < 500 && mixed[2].ok && entries.length === 2, JSON.stringify(mixed.map(told)));
  ok('R5 the refused line took no number: the two entries are 1 and 2 of their series', numberingFaults(entries).length === 0, JSON.stringify(entries.map((entry) => entry.entry_no)));
  /* W1: two lines that look alike (another reference, the same day, ledgers and amount) */
  const twinA = rentLine(bankRef(1, 'twin'), 5100), twinB = rentLine(bankRef(2, 'twin'), 5100);
  const singles = await postOneByOne(await makeShop(), [twinA, twinB]), rows = await postInBatches(await makeShop(), [twinA, twinB]);
  ok('W1 the single door still warns LOOKS_LIKE_EARLIER on the second look-alike (and posts it)', singles[1].ok && Array.isArray(singles[1].raw.warnings) && singles[1].raw.warnings[0] && singles[1].raw.warnings[0].code === 'LOOKS_LIKE_EARLIER', JSON.stringify(singles[1].raw));
  ok('W1 a batch row carries no warnings key (it never did): both look-alikes post', rows.every((row) => row.ok && !('warnings' in row.raw)), JSON.stringify(rows.map((row) => row.raw)));
}
/** S1: the settings are read for the batch, not for the line; the same counter sees one read or more a line on the single door (so it is not blind) */
async function settingCost() {
  const reads = (run) => { let found = 0; run.by.forEach((count, head) => { if (/FROM books_setting/i.test(head) || /^SELECT s\.entity_id, s\.enabled/.test(head)) found += count; }); return found; };
  const lines = linesOf(COST_LINES * 2, 's1').filter((line) => !line.supplier).slice(0, COST_LINES), single /* bank-paid lines only: a line on credit still reads the setting once more inside its write (not a bank line; left as it is) */ = await makeShop(), batch = await makeShop();
  const one = await counted(() => postOneByOne(single, lines)), many = await counted(() => postInBatches(batch, lines));
  ok('S1 the counter sees the setting read: ' + COST_LINES + ' single posts read it ' + COST_LINES + ' times or more', one.out.every((row) => row.ok) && reads(one) >= COST_LINES, reads(one) + ' reads');
  ok('S1 a batch of ' + COST_LINES + ' lines reads the books setting 1 to ' + SETTING_READS_PER_BATCH + ' times (not once or more a line)', many.out.every((row) => row.ok) && reads(many) >= 1 && reads(many) <= SETTING_READS_PER_BATCH, reads(many) + ' reads, ' + many.statements + ' statements in all');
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
    SUPPLIERS.push(await business('Parity supplier'), await business('Parity supplier'));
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
