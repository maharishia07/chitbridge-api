'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/bank-second-account.realstack.cjs — BANK-SECOND-ACCOUNT-1 (P1), GREEN: a statement of a SECOND bank ledger B (added by the owner, role null) with 500.00 in from a customer and 300.00 out to the same customer, added as the Bank page now does: POST /payments with the statement's own ledger in `account`.
 * HAND-COMPUTED (AUD, minor units): ledger A = the shop's role-bank ledger, B = a ledger the owner added. B +500.00 then -300.00 (B closes 200.00), A 0, customer account Cr 500 then Dr 300.
 *   Then: (4) a 100.00 receipt that names no account lands on A (A 10000, B still 20000: the mode's role, as before); (7) a cheque of 70.00 into B, held (nothing moves), cleared (B 27000), the entry reversed (B 20000, A 10000);
 *   (5) an account that is no ledger of the shop, or a group, is refused 422 BANK_ACCOUNT_INVALID and writes nothing; (6) the same line sent again replays (duplicate), and under the OTHER ledger it is 409.
 *   The red case of 15 Dec (branch l2/bank-second-account-red-1215 aac846647) had A 20000 and B 0: POST /payments took no account and the pack mapped the mode 'bank' to the ONE role-bank ledger.
 * Needs b960 (books_payment.account_code) on the throwaway database and the engines posting of v1.168.0 or later (the adopted copy, or BOOKS_DEV_ENGINES=1 with the sibling checkout until it is adopted).
 * Throwaway database only. Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-second-account.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'secondacct_test_secret_at_least_32_chars_pad';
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
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const show = (what, value) => console.log('  SEE  ' + what + ' ' + JSON.stringify(value).slice(0, 600));
const RUN = 'sb' + (Date.now() % 1e10).toString(36).padStart(6, '0');
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Second account ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'sb-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
const day = shopToday();
const FP = (RUN.replace(/[^0-9a-f]/g, 'a') + 'a'.repeat(24)).slice(0, 24);

async function main() {
  const M = await business('m'), C = await business('c');
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    await withEntity(M.id, (h) => h.query("INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname, added_via) VALUES ($1, $2, 'entity', $3, 'manual')", [M.id, C.id, 'Customer C']));
    const own = ownerOf(M);
    ok('0 the ledger is on', (await call(own, 'POST', '/api/books/enable', {})).status === 200);
    const chart = (await call(own, 'GET', '/api/books/accounts')).body;
    const list = chart.accounts || chart.rows || chart || [];
    const bankA = list.find((a) => a.role === 'bank');
    const added = await call(own, 'POST', '/api/books/accounts', { name: 'Second bank ' + RUN, parent_code: bankA.parent_code });
    const bankB = added.body && added.body.account;
    ok('0 a second bank ledger B is added by the owner (role null)', added.status < 300 && !!bankB && bankB.code !== bankA.code, JSON.stringify([added.status, added.body]));
    const L1 = 'bank:' + FP + '-1', L2 = 'bank:' + FP + '-2';
    const pay = (extra) => call(own, 'POST', '/api/books/payments', Object.assign({ party_id: C.id, direction: 'in', mode: 'bank', received_at: day, allocate: 'none' }, extra));
    const closing = async (code) => {
      const led = await call(own, 'GET', '/api/books/ledger/' + code);
      const b = led.body || {};
      return Number(b.closing_minor != null ? b.closing_minor : (b.balance_minor != null ? b.balance_minor : (b.closing && b.closing.balance_minor)));
    };
    const state = async (what) => { const x = { A: await closing(bankA.code), B: await closing(bankB.code) }; show(what, x); return x; };
    /* the statement of B, as the Bank page sends it: the statement's own ledger in `account` */
    const rin = await pay({ amount_minor: 50000, account: bankB.code, reference: L1, client_ref: L1 });
    ok('1 the 500.00 receipt posts', rin.status === 200, JSON.stringify([rin.status, rin.body]));
    const rout = await pay({ direction: 'out', amount_minor: 30000, account: bankB.code, reference: L2, client_ref: L2 });
    ok('2 the 300.00 payment out (a refund to the customer) posts', rout.status === 200, JSON.stringify([rout.status, rout.body]));
    const first = await state('closing figures (minor units) after the statement of B');
    const debtors = list.find((x) => x.role === 'debtors'), d = debtors ? await closing(debtors.code) : null;
    show('debtors', { debtors: d });
    ok('3 the statement of B closes the books\' ledger B at 200.00 (500.00 in less 300.00 out)', first.B === 20000, JSON.stringify(first));
    ok('3 ledger A, whose statement was not read, stays at 0.00', first.A === 0, JSON.stringify(first));
    ok('3 the customer account nets 200.00 Dr... Cr 500 then Dr 300 = Cr 200.00', d === null || Math.abs(d) === 20000, JSON.stringify({ debtors: d }));
    /* 4 a receipt that names no account is the mode's role, as before: A */
    const plain = await pay({ amount_minor: 10000, reference: 'plain-' + RUN, client_ref: 'bank:' + FP + '-3' });
    ok('4 a 100.00 receipt with no account posts', plain.status === 200, JSON.stringify([plain.status, plain.body]));
    const afterPlain = await state('after the plain receipt');
    ok('4 no account: A 100.00, B unchanged 200.00', afterPlain.A === 10000 && afterPlain.B === 20000, JSON.stringify(afterPlain));
    /* 5 an account that is no ledger of the shop, or a group, is refused in words with its code and writes nothing */
    for (const [what, account, n] of [['unknown code', '9999x', 1], ['the bank group', bankA.parent_code, 2]]) {
      const bad = await pay({ amount_minor: 100, account, reference: 'bad', client_ref: 'bank:' + FP + '-b' + n });
      ok('5 ' + what + ' is refused 422 BANK_ACCOUNT_INVALID', bad.status === 422 && bad.body && bad.body.code === 'BANK_ACCOUNT_INVALID', JSON.stringify([bad.status, bad.body]));
    }
    const afterBad = await state('after the refusals');
    ok('5 nothing was written by a refusal', afterBad.A === 10000 && afterBad.B === 20000, JSON.stringify(afterBad));
    /* 5b Fable finding 1 (22 Dec 2026): a refund naming a ledger that is no cash or bank ledger is refused 422 in BOTH directions, and nothing is written */
    const named = (role) => list.find((x) => x.role === role);
    const wrong = [['Sales', named('sales')], ['Debtors', named('debtors')], ['Suspense', named('suspense')], ['an expense ledger', list.find((x) => !x.is_group && /^(5|6)/.test(String(x.code)) && !x.role)]].filter((x) => x[1]);
    ok('5b the chart has the ledgers to try (Sales, Debtors, Suspense)', wrong.length >= 3, JSON.stringify(wrong.map((x) => x[0])));
    const debtorsBefore = debtors ? await closing(debtors.code) : null; /* after step 4's receipt, so the refusals are compared with the right figure */
    let n5 = 0;
    for (const [what, acct] of wrong) for (const direction of ['out', 'in']) {
      const bad = await pay({ direction, amount_minor: 30000, account: acct.code, reference: 'wrong', client_ref: 'bank:' + FP + '-w' + (n5++) });
      ok('5b a ' + (direction === 'out' ? 'refund to the customer' : 'receipt') + ' naming ' + what + ' is refused 422 BANK_ACCOUNT_INVALID', bad.status === 422 && bad.body && bad.body.code === 'BANK_ACCOUNT_INVALID', JSON.stringify([bad.status, bad.body]));
    }
    const badChq = await pay({ amount_minor: 4000, mode: 'cheque', account: wrong[wrong.length - 1][1].code, cheque_no: '000399', cheque_bank: 'Test Bank', cheque_date: day, reference: 'chq-bad', client_ref: 'chq-bad-' + RUN });
    ok('5b a cheque naming a non-bank ledger is refused when recorded, not when it clears', badChq.status === 422 && badChq.body && badChq.body.code === 'BANK_ACCOUNT_INVALID', JSON.stringify([badChq.status, badChq.body]));
    const afterWrong = await state('after the wrong-ledger refusals');
    ok('5b nothing moved: A 100.00, B 200.00, debtors as before', afterWrong.A === 10000 && afterWrong.B === 20000 && (debtors ? (await closing(debtors.code)) === debtorsBefore : true), JSON.stringify(afterWrong));
    /* 6 the same line again replays; under the OTHER ledger it is another body */
    const again = await pay({ amount_minor: 50000, account: bankB.code, reference: L1, client_ref: L1 });
    ok('6 the same line with the same account replays (duplicate)', again.status === 200 && again.body && again.body.payment && again.body.payment.duplicate === true, JSON.stringify([again.status, again.body]));
    const other = await pay({ amount_minor: 50000, account: bankA.code, reference: L1, client_ref: L1 });
    ok('6 the same line under the other ledger is 409, never "added"', other.status === 409, JSON.stringify([other.status, other.body]));
    /* 7 a cheque of 70.00 into B: nothing until it clears, then B +70.00; the entry reversed (the bank returned it), B is back and A never moved */
    const chq = await pay({ amount_minor: 7000, mode: 'cheque', account: bankB.code, cheque_no: '000301', cheque_bank: 'Test Bank', cheque_date: day, reference: 'chq-' + RUN, client_ref: 'chq-' + RUN });
    ok('7 the cheque is held', chq.status === 200, JSON.stringify([chq.status, chq.body]));
    const held = await state('cheque held');
    ok('7 a held cheque posts nothing', held.A === 10000 && held.B === 20000, JSON.stringify(held));
    const pid = chq.body && chq.body.payment && chq.body.payment.payment_id;
    const dep = await call(own, 'POST', '/api/books/cheques/' + pid + '/status', { status: 'deposited', date: day });
    ok('7 cheque deposited', dep.status === 200, JSON.stringify([dep.status, dep.body]));
    const clr = await call(own, 'POST', '/api/books/cheques/' + pid + '/status', { status: 'cleared', date: day });
    ok('7 cheque cleared', clr.status === 200, JSON.stringify([clr.status, clr.body]));
    const cleared = await state('cheque cleared');
    ok('7 cleared into B: B 270.00, A unchanged 100.00', cleared.A === 10000 && cleared.B === 27000, JSON.stringify(cleared));
    const entryId = clr.body && clr.body.posted && clr.body.posted.entry_id;
    ok('7 the clearing entry is named', !!entryId, JSON.stringify(clr.body));
    if (entryId) {
      const back = await call(own, 'POST', '/api/books/entries/' + entryId + '/reverse', { reason: 'cheque returned by the bank' });
      ok('7 the entry is reversed', back.status === 200, JSON.stringify([back.status, back.body]));
      const reversed = await state('cheque reversed');
      ok('7 reversed: B back to 200.00 and A still 100.00 (the mirror follows B, never A)', reversed.A === 10000 && reversed.B === 20000, JSON.stringify(reversed));
    }
  } finally {
    server.close();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
