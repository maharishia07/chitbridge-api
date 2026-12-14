'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/bank-line-ref-once.realstack.cjs — BANK-PICK-PARTY-1 (api): ONE BANK LINE = AT MOST ONE LIVE PAYMENT, on a REAL Postgres as cb_app (RLS on), through the real
 * routes (routes/books.js) and the real store. The line's client_ref stays STABLE (bank:<fingerprint>-<n>); the server compares what is in the books
 * (party, side, amount, day, the bills settled — lib/books-event-guard.refuseOtherPayment, the ONE helper) and answers:
 *   the same press again (the first answer was lost)  → the FIRST payment, duplicate: true, nothing posted twice
 *   the same ref with another answer (day, amount, bills) → 409 EVENT_REF_REUSED in words: "This bank line is already in the books as entry <no>: A$200.00, <party>. Reverse it first to change it."
 *   the first entry reversed (POST /entries/:id/reverse) → the ref is let go (renamed 'reversed:<entry_no>:<ref>'), the line may be posted again, once.
 * Sign-in is a stand-in as tests/payee-memo.realstack.cjs, whose harness this follows. Throwaway database only.
 * HAND-COMPUTED (AUD, minor units): supplier S has a credit bill of 300.00 (30000).
 *   1 press: pay S 200.00 (20000) out, allocations [{bill, 20000}], ref bank:FP-1, today → 200, ONE payment row, ONE pay entry, the bill is 10000 open.
 *   2 the same press again (lost answer) → 200, duplicate true, the SAME payment_id, still ONE row, ONE entry.
 *   3 the same ref, the bill allocation 10000 (changed answer) → 409 EVENT_REF_REUSED, words name the entry, "A$200.00", S and "Reverse it first to change it.", entry_no is the first entry's; still ONE row.
 *   4 the same ref, amount 21000 → 409 the same words; the same ref, another day → 409; the same ref with allocate 'none' (no bills) → 409; still ONE row.
 *   5 the first entry is reversed; the same ref now posts again with the allocation 10000 → 200, duplicate false, a NEW payment_id; the old row is 'reversed:…:bank:FP-1', the new one 'bank:FP-1'.
 *   6 that press again → duplicate true, the new payment_id, still ONE live row.
 * The last line fails when fewer checks than EXPECTED ran: a run where nothing ran cannot say "0 failed" (a skip is a red).
 * Written red first on the laptop, NOT RUN there. Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-line-ref-once.realstack.cjs
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bankline_test_secret_at_least_32_chars_pad';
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
const EXPECTED = 23; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const RUN = 'bl' + (Date.now() % 1e10).toString(36).padStart(6, '0');
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Bank line ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bl-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
const day = shopToday();
const yesterday = new Date(Date.parse(day + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
const FP = (RUN.replace(/[^0-9a-f]/g, 'a') + 'a'.repeat(24)).slice(0, 24);
const LINE = 'bank:' + FP + '-1';

async function shopOf(tag) {
  const biz = await business(tag);
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, biz.id));
  return biz;
}
const rowsOf = (M) => withEntity(M.id, (h) => h.query("SELECT payment_id, client_ref FROM books_payment WHERE entity_id = $1 AND client_ref LIKE '%' || $2 ORDER BY created_at", [M.id, LINE])).then((r) => r.rows);
const payEntries = (M) => withEntity(M.id, (h) => h.query("SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND source_ref LIKE 'pay:%' AND reverses_entry_id IS NULL", [M.id])).then((r) => r.rows[0].n);

async function main() {
  const M = await shopOf('m');
  const S = await business('s');
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    await withEntity(M.id, (h) => h.query("INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, $3)", [M.id, S.id, 'Supplier S']));
    const on = await call(ownerOf(M), 'POST', '/api/books/enable', {});
    ok('0 the ledger is on (the real Enable door)', on.status === 200, JSON.stringify(on));
    const own = ownerOf(M);
    const bill = await call(own, 'POST', '/api/books/events', { kind: 'expense', class: 'rent', supplier: S.id, date: day, amount_minor: 30000, narration: 'Supplier bill', client_ref: 'bill-' + RUN });
    ok('0 setup: a credit bill of 300.00 to supplier S posts', bill.status === 200 && bill.body && bill.body.entry_id, JSON.stringify([bill.status, bill.body]).slice(0, 400));
    const billRef = await withEntity(M.id, (h) => h.query("SELECT ref FROM party_item WHERE entity_id = $1 AND entry_id = $2 AND ref_kind <> 'allocation' ORDER BY item_id LIMIT 1", [M.id, bill.body.entry_id])).then((r) => (r.rows[0] || {}).ref);
    ok('0 the bill has a party-item ref to settle against', !!billRef, billRef);
    const pay = (extra) => call(own, 'POST', '/api/books/payments', Object.assign({ party_id: S.id, direction: 'out', amount_minor: 20000, mode: 'bank', received_at: day, reference: LINE, client_ref: LINE, bank_line: true, allocations: [{ against_ref: billRef, amount_minor: 20000 }] }, extra));

    /* 1 — the press */
    const first = await pay({});
    ok('1 the press posts: 200, a payment id, not a duplicate', first.status === 200 && first.body && first.body.payment && first.body.payment.payment_id && first.body.payment.duplicate === false, JSON.stringify([first.status, first.body]).slice(0, 500));
    const firstNo = first.body && first.body.posted && first.body.posted.entry_no;
    ok('1 ONE payment row under the ref and ONE live pay entry', (await rowsOf(M)).length === 1 && (await payEntries(M)) === 1);

    /* 2 — the answer was lost: the same press again */
    const again = await pay({});
    ok('2 the same press again: 200, duplicate true, the SAME payment id', again.status === 200 && again.body && again.body.payment && again.body.payment.duplicate === true && again.body.payment.payment_id === first.body.payment.payment_id, JSON.stringify([again.status, again.body]).slice(0, 500));
    ok('2 still ONE row and ONE entry', (await rowsOf(M)).length === 1 && (await payEntries(M)) === 1);

    /* 3 — the answer was lost AND the person changed it */
    const changed = await pay({ allocations: [{ against_ref: billRef, amount_minor: 10000 }] });
    ok('3 the same ref with other bills: 409 EVENT_REF_REUSED', changed.status === 409 && changed.body && changed.body.code === 'EVENT_REF_REUSED', JSON.stringify([changed.status, changed.body]).slice(0, 500));
    const words = JSON.stringify(changed.body || {});
    ok('3 the words name the entry, A$200.00, the party and "Reverse it first to change it."', words.includes('This bank line is already in the books as entry ' + firstNo) && words.includes('A$200.00') && words.includes('Reverse it first to change it.'), words);
    ok('3 entry_no is the first entry (the screen opens it)', changed.body && changed.body.entry_no === firstNo, JSON.stringify(changed.body));
    ok('3 still ONE row, ONE entry', (await rowsOf(M)).length === 1 && (await payEntries(M)) === 1);

    /* 4 — other changes: amount, day, no bills */
    const amount = await pay({ amount_minor: 21000, allocations: [{ against_ref: billRef, amount_minor: 21000 }] });
    ok('4 another amount: 409 EVENT_REF_REUSED with the same words', amount.status === 409 && amount.body && amount.body.code === 'EVENT_REF_REUSED' && JSON.stringify(amount.body).includes('Reverse it first to change it.'), JSON.stringify([amount.status, amount.body]).slice(0, 400));
    const other = await pay({ received_at: yesterday });
    ok('4 another day: 409 EVENT_REF_REUSED', other.status === 409 && other.body && other.body.code === 'EVENT_REF_REUSED', JSON.stringify([other.status, other.body]).slice(0, 400));
    const none = await pay({ allocations: undefined, allocate: 'none' });
    ok('4 no bills at all (allocate none): 409 EVENT_REF_REUSED', none.status === 409 && none.body && none.body.code === 'EVENT_REF_REUSED', JSON.stringify([none.status, none.body]).slice(0, 400));
    ok('4 still ONE row, ONE entry', (await rowsOf(M)).length === 1 && (await payEntries(M)) === 1);

    /* 5 — reversed, then posted again with the changed answer */
    const rev = await call(own, 'POST', '/api/books/entries/' + first.body.posted.entry_id + '/reverse', { reason: 'wrong bills, test' });
    ok('5 the first entry reverses: 200', rev.status === 200 && rev.body && rev.body.ok !== false, JSON.stringify([rev.status, rev.body]).slice(0, 400));
    const rows5 = await rowsOf(M);
    ok('5 the old payment let go of the ref: its row reads reversed:<entry no>:<ref>', rows5.length === 1 && rows5[0].client_ref === 'reversed:' + firstNo + ':' + LINE, JSON.stringify(rows5));
    const second = await pay({ allocations: [{ against_ref: billRef, amount_minor: 10000 }] });
    ok('5 the same line posts again with the changed answer: 200, NOT a duplicate, a NEW payment id', second.status === 200 && second.body && second.body.payment && second.body.payment.duplicate === false && second.body.payment.payment_id !== first.body.payment.payment_id, JSON.stringify([second.status, second.body]).slice(0, 500));
    const rows5b = await rowsOf(M);
    ok('5 two rows now: the reversed one and the live one under the plain ref', rows5b.length === 2 && rows5b.filter((x) => x.client_ref === LINE).length === 1, JSON.stringify(rows5b));
    const open = await withEntity(M.id, (h) => h.query("SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND source_ref = 'pay:' || $2", [M.id, second.body.payment.payment_id])).then((r) => r.rows[0].n);
    ok('5 the new payment has its own entry', open === 1, open);

    /* 6 — that press again */
    const replay = await pay({ allocations: [{ against_ref: billRef, amount_minor: 10000 }] });
    ok('6 the new press again: duplicate true, the new payment id', replay.status === 200 && replay.body && replay.body.payment && replay.body.payment.duplicate === true && replay.body.payment.payment_id === second.body.payment.payment_id, JSON.stringify([replay.status, replay.body]).slice(0, 500));
    ok('6 the live row is still ONE', (await rowsOf(M)).filter((x) => x.client_ref === LINE).length === 1);
    const open6 = await call(own, 'GET', '/api/books/party/' + S.id + '/statement');
    ok('6 the bill reads 20000 still open (300.00 less the 100.00 now settled)', open6.status === 200 && Math.abs(Number(open6.body && open6.body.closing_minor)) === 20000, JSON.stringify(open6.body).slice(0, 400));
  } finally {
    server.close();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  if (fail || pass < EXPECTED) { console.log(fail ? '' : 'FAIL only ' + pass + ' of ' + EXPECTED + ' checks ran'); process.exitCode = 1; }
  process.exit(process.exitCode || 0);
}
main().catch((error) => { console.error(error); process.exit(1); });
