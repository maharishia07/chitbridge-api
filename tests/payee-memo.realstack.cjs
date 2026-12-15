'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/payee-memo.realstack.cjs — FIN-128 on a REAL Postgres as cb_app (RLS on), through the real routes (routes/books.js, routes/relationships.js) and the real store:
 * the PAYEE of an entry booked straight to an account (POST /api/books/events kind expense / other_income with payee_id) is kept BESIDE the entry (one books_change_log row,
 * no money) and read back by GET /api/books/party/:id/statement as payee_entries[] + payee_count (lib/payee-memo.js). The offline test (tests/payee-memo.test.cjs) runs on a
 * stand-in store; THESE joins (journal_entry.entry_id::text = books_change_log.row_id, books_change_log.new = ANY(text[])), the uuid/text casts and the merged_into read of
 * customer_list / supplier_list have never run on Postgres until this file. Only the sign-in is a stand-in (as tests/bank-supplier-line.realstack.cjs, whose harness this follows).
 * Throwaway database only. Baseline schema read first (migrations/000_baseline_2026-10-21.sql): books_change_log.row_id text, .new text, .entity_id uuid; journal_entry.entry_id uuid,
 * .entry_no text; customer_list.customer_identity_id uuid, .merged_into uuid; supplier_list.supplier_entity_id uuid.
 * THE SHOP: an AU shop (GST regular, AUD) made through the real doors: identities row, Country setup save, POST /enable. Parties are on the shop's lists (customer_list / supplier_list rows
 * over identities rows, as bank-supplier-line does for a supplier). The MERGE goes through the real door PATCH /api/relationships/customers/:id { merged_into } (lib/party-fields.patch →
 * checkMergeTarget): a real door exists, so nothing here is a stand-in for it.
 * HAND-COMPUTED (AUD, minor units; the entry's gross is the amount, no tax is sent):
 *   1 supplier S has a credit bill of 220.00 (22000). A bank expense of 110.00 (11000) paid to S (payee_id S) posts: Dr rent 11000 · Cr bank 11000 (two lines, nothing to the creditors ledger).
 *     S's statement: closing_minor is the same before and after (|22000|), lines unchanged (1), payee_entries = ONE row { entry_no of the post, date = the shop's day, total_minor 11000, reversed false }, payee_count 1;
 *     the change log holds ONE payee row for the entry.
 *   2 that entry is reversed (POST /entries/:id/reverse): the row stays, reversed true, payee_count still 1 (the reversal posts no memo), closing_minor still the same, the log still ONE payee row.
 *   3 customers C1 and C2: a bank expense of 110.00 to C1; C1 is merged into C2 (PATCH, 200): the SURVIVOR C2's statement shows that row (entry_no, 11000), payee_count 1, closing_minor 0, no lines.
 *   4 supplier S2 has only a credit bill of 50.00 (5000), no memo: payee_entries = [] and payee_count = 0 (the keys are PRESENT, empty: lib/payee-memo.statementKeys always answers both), lines 1.
 *   5 a second shop N asks for S's statement: 404, no payee_entries key; the same read under N's own handle (statementKeys) finds nothing, under M's finds the row (the entity filter and RLS).
 *   6 customer C3: other income of 55.00 (5500) into the bank with payee_id C3: Dr bank 5500 · Cr interest 5500; C3's statement: ONE row { total_minor 5500, reversed false }, payee_count 1, closing_minor 0 as before.
 * The last line fails when fewer checks than EXPECTED ran: a run where nothing ran cannot say "0 failed" (a skip is a red).
 * Written red first on the laptop, NOT RUN there. Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/payee-memo.realstack.cjs
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'payeememo_test_secret_at_least_32_chars_pad';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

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
const memo = require(path.join(API, 'lib', 'payee-memo'));
const EXPECTED = 25; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const RUN = 'pm' + (Date.now() % 1e10).toString(36).padStart(6, '0');
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Payee memo ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'pm-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
const day = shopToday('Australia/Sydney');
const FP = (RUN.replace(/[^0-9a-f]/g, 'a') + 'a'.repeat(24)).slice(0, 24);
const ref = (n) => 'bank:' + FP + '-' + n;
const linesOf = (M, entryId) => withEntity(M.id, (h) => h.query('SELECT dr_minor::bigint AS dr, cr_minor::bigint AS cr FROM journal_line WHERE entity_id = $1 AND entry_id = $2 ORDER BY line_no', [M.id, entryId])).then((r) => r.rows.map((x) => ({ dr: Number(x.dr), cr: Number(x.cr) })));
const memoRows = (M, entryId) => withEntity(M.id, (h) => h.query("SELECT count(*)::int AS n FROM books_change_log WHERE entity_id = $1 AND table_name = 'journal_entry' AND field = 'payee' AND row_id = $2", [M.id, String(entryId)])).then((r) => r.rows[0].n);
const abs = (n) => Math.abs(Number(n));

async function shopOf(tag) {
  const biz = await business(tag);
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, biz.id));
  return biz;
}

async function main() {
  const M = await shopOf('m'); const N = await shopOf('n');
  const S = await business('s'); const S2 = await business('t'); const C1 = await business('c1'); const C2 = await business('c2'); const C3 = await business('c3');
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/relationships', require(path.join(API, 'routes', 'relationships.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const sup of [S, S2]) await withEntity(M.id, (h) => h.query("INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, $3)", [M.id, sup.id, 'Supplier ' + sup.tag]));
    for (const cus of [C1, C2, C3]) await withEntity(M.id, (h) => h.query("INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname, added_via) VALUES ($1, $2, 'entity', $3, 'manual')", [M.id, cus.id, 'Customer ' + cus.tag]));
    const onM = await call(ownerOf(M), 'POST', '/api/books/enable', {});
    const onN = await call(ownerOf(N), 'POST', '/api/books/enable', {});
    ok('0 shop M: the ledger is on (the real Enable door)', onM.status === 200, JSON.stringify(onM));
    ok('0 shop N (the stranger): the ledger is on too, so a 404 below is the party rule, not "books off"', onN.status === 200, JSON.stringify(onN));
    const own = (b) => call(ownerOf(M), 'POST', '/api/books/events', b);
    const statement = (id, who) => call(who || ownerOf(M), 'GET', '/api/books/party/' + id + '/statement');
    const expense = (n, payee, extra) => own(Object.assign({ kind: 'expense', class: 'rent', paid_from: 'bank', payee_id: payee, date: day, amount_minor: 11000, narration: 'TFR PAYEE ' + n, client_ref: ref(n) }, extra));

    /* 1 — a bank expense with a payee shows on the payee's page and moves nothing */
    const bill = await own({ kind: 'expense', class: 'rent', supplier: S.id, date: day, amount_minor: 22000, narration: 'Supplier bill', client_ref: ref('b1') });
    ok('1 setup: a credit bill of 220.00 to supplier S posts', bill.status === 200 && bill.body && bill.body.entry_id, JSON.stringify([bill.status, bill.body]));
    const before = (await statement(S.id)).body || {};
    ok('1 before: closing is 22000 (either sign), ONE line, payee_entries [] and payee_count 0', abs(before.closing_minor) === 22000 && (before.lines || []).length === 1 && Array.isArray(before.payee_entries) && before.payee_entries.length === 0 && before.payee_count === 0, JSON.stringify(before).slice(0, 400));
    const post = await expense(1, S.id);
    ok('1 the bank expense with payee_id S posts: 200, entry_id, entry_no, payee_id echoed', post.status === 200 && post.body && post.body.entry_id && post.body.entry_no && String(post.body.payee_id).toLowerCase() === S.id.toLowerCase(), JSON.stringify([post.status, post.body]).slice(0, 500));
    const after = (await statement(S.id)).body || {};
    const row = (after.payee_entries || [])[0] || {};
    ok('1 the memo row is there: entry_no of the post, the shop\'s day, total_minor 11000, reversed false', (after.payee_entries || []).length === 1 && row.entry_no === post.body.entry_no && row.date === day && row.total_minor === 11000 && row.reversed === false && String(row.entry_id) === String(post.body.entry_id), JSON.stringify(after.payee_entries));
    ok('1 payee_count is 1', after.payee_count === 1, after.payee_count);
    ok('1 closing_minor is the same as before the post, and still ONE line (the memo is no ledger line)', Number(after.closing_minor) === Number(before.closing_minor) && (after.lines || []).length === 1, JSON.stringify([before.closing_minor, after.closing_minor, (after.lines || []).length]));
    const ls = await linesOf(M, post.body.entry_id);
    ok('1 the entry itself is two lines, Dr 11000 and Cr 11000, and the log holds ONE payee row for it', ls.length === 2 && ls.reduce((t, x) => t + x.dr, 0) === 11000 && ls.reduce((t, x) => t + x.cr, 0) === 11000 && (await memoRows(M, post.body.entry_id)) === 1, JSON.stringify(ls));

    /* 2 — reversed: the row stays, flagged, and the balance does not move */
    const rev = await call(ownerOf(M), 'POST', '/api/books/entries/' + post.body.entry_id + '/reverse', { reason: 'wrong payee, test' });
    ok('2 the reversal posts: 200', rev.status === 200 && rev.body && rev.body.ok !== false, JSON.stringify([rev.status, rev.body]).slice(0, 400));
    const reversed = (await statement(S.id)).body || {};
    const rrow = (reversed.payee_entries || [])[0] || {};
    ok('2 the row stays with reversed true; payee_count is still 1 (the reversal posts no memo)', (reversed.payee_entries || []).length === 1 && rrow.reversed === true && rrow.entry_no === post.body.entry_no && reversed.payee_count === 1, JSON.stringify(reversed.payee_entries));
    ok('2 closing_minor is still unchanged (the reversal and the memo both leave the party balance alone)', Number(reversed.closing_minor) === Number(before.closing_minor), JSON.stringify([before.closing_minor, reversed.closing_minor]));
    ok('2 the log still holds ONE payee row for the entry', (await memoRows(M, post.body.entry_id)) === 1);

    /* 3 — merged: the survivor shows the merged-away party's payee row */
    const c1 = await expense(3, C1.id);
    ok('3 a bank expense of 110.00 to customer C1 (payee_id) posts', c1.status === 200 && c1.body && c1.body.entry_id, JSON.stringify([c1.status, c1.body]).slice(0, 400));
    const merge = await call(ownerOf(M), 'PATCH', '/api/relationships/customers/' + C1.id, { merged_into: C2.id });
    ok('3 the REAL merge door (PATCH /api/relationships/customers/:id merged_into C2) answers 200', merge.status === 200, JSON.stringify([merge.status, merge.body]).slice(0, 500));
    const survivor = (await statement(C2.id)).body || {};
    const srow = (survivor.payee_entries || [])[0] || {};
    ok('3 the survivor C2 shows C1\'s row: entry_no, 11000, payee_count 1', (survivor.payee_entries || []).length === 1 && srow.entry_no === c1.body.entry_no && srow.total_minor === 11000 && survivor.payee_count === 1, JSON.stringify(survivor).slice(0, 500));
    ok('3 the survivor\'s closing_minor is 0 and it has no ledger line (merging moves no money)', Number(survivor.closing_minor) === 0 && (survivor.lines || []).length === 0, JSON.stringify([survivor.closing_minor, (survivor.lines || []).length]));

    /* 4 — an old entry with no memo: the keys are present and empty */
    const old = await own({ kind: 'expense', class: 'rent', supplier: S2.id, date: day, amount_minor: 5000, narration: 'Old bill, no memo', client_ref: ref('b4') });
    ok('4 setup: a credit bill of 50.00 to supplier S2 (no payee_id) posts', old.status === 200 && old.body && old.body.entry_id, JSON.stringify([old.status, old.body]).slice(0, 300));
    const plain = await statement(S2.id);
    ok('4 S2\'s statement: 200, ONE line, payee_entries [] and payee_count 0', plain.status === 200 && (plain.body.lines || []).length === 1 && Array.isArray(plain.body.payee_entries) && plain.body.payee_entries.length === 0 && plain.body.payee_count === 0, JSON.stringify(plain.body).slice(0, 400));
    ok('4 the route answers the keys EMPTY, not absent (payee_entries and payee_count are both present)', plain.body && 'payee_entries' in plain.body && 'payee_count' in plain.body, Object.keys(plain.body || {}).join(','));

    /* 5 — another shop sees nothing */
    const stranger = await statement(S.id, ownerOf(N));
    ok('5 shop N asking for M\'s supplier: 404 and no payee_entries key', stranger.status === 404 && !(stranger.body && 'payee_entries' in stranger.body), JSON.stringify([stranger.status, stranger.body]).slice(0, 300));
    const fromN = await withEntity(N.id, (h) => memo.statementKeys(h, N.id, S.id, '2000-01-01', '2100-01-01'));
    const fromM = await withEntity(M.id, (h) => memo.statementKeys(h, M.id, S.id, '2000-01-01', '2100-01-01'));
    ok('5 the same read under N\'s own handle finds nothing; under M\'s it finds the one row', fromN.payee_count === 0 && fromN.payee_entries.length === 0 && fromM.payee_count === 1 && fromM.payee_entries.length === 1, JSON.stringify([fromN, fromM]).slice(0, 400));

    /* 6 — other income with a payee, on a customer */
    const c3Before = (await statement(C3.id)).body || {};
    const inc = await own({ kind: 'other_income', class: 'interest_received', into: 'bank', payee_id: C3.id, date: day, amount_minor: 5500, narration: 'Bank statement: interest', client_ref: ref(6) });
    ok('6 other income of 55.00 into the bank with payee_id C3 posts', inc.status === 200 && inc.body && inc.body.entry_id && inc.body.entry_no, JSON.stringify([inc.status, inc.body]).slice(0, 400));
    const c3 = (await statement(C3.id)).body || {};
    const irow = (c3.payee_entries || [])[0] || {};
    ok('6 C3\'s statement: ONE row { entry_no of the post, total_minor 5500, reversed false }, payee_count 1', (c3.payee_entries || []).length === 1 && irow.entry_no === inc.body.entry_no && irow.total_minor === 5500 && irow.reversed === false && c3.payee_count === 1, JSON.stringify(c3.payee_entries));
    ok('6 C3\'s closing_minor is 0, the same as before, and it has no ledger line', Number(c3.closing_minor) === 0 && Number(c3Before.closing_minor) === 0 && (c3.lines || []).length === 0, JSON.stringify([c3Before.closing_minor, c3.closing_minor]));
  } finally { server.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed, ' + EXPECTED + ' expected');
  const short = pass + fail < EXPECTED;
  if (short) console.log('FAIL: only ' + (pass + fail) + ' of ' + EXPECTED + ' checks ran: that is a failure, not a pass');
  process.exit(fail || short ? 1 : 0);
}
main().catch((e) => { console.log('  FAIL crashed before the checks finished: ' + ((e && e.stack) || e)); console.log('\n' + pass + ' passed, ' + (fail + 1) + ' failed, ' + EXPECTED + ' expected'); process.exit(1); });
