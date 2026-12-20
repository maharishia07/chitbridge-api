// @guard
/**
 * tests/tomajor-business-run-1220.test.cjs — hand-computed business run for the toMajor adoption (STD-FOOTER 3): one bill and one part payment in AUD, JPY and KWD,
 * pressed through real Express (stand-in auth/db/store, the books engines), then the cash flow, the day book and the payment advice must show EXACTLY the figures worked out on paper below.
 *
 * HAND table (minor units; worked out before the run):
 *   AUD (2 dp): bill 1,234.56 = 123456 · part payment 500.25 = 50025 · still owed 734.31 = 73431
 *   JPY (0 dp): bill 12,345  = 12345  · part payment 5,000   = 5000  · still owed 7,345   = 7345
 *   KWD (3 dp): bill 123.456 = 123456 · part payment 45.678  = 45678 · still owed 77.778  = 77778
 * The payment is typed in MAJOR units (the door's own input: 500.25 / 5000 / 45.678); the advice carries amount (major) beside amount_minor.
 * Run on a SIT box: sh toolset/sit-api-tests.sh <box> <api-wt> <web-wt> tests/tomajor-business-run-1220.test.cjs
 */
'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const H = require('./support/books-harness.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = '11111111-1111-4111-8111-111111111111', CUST = '22222222-2222-4222-8222-222222222222';
const OWNER = { identity_id: SHOP, identity_type: 'entity', display_name: 'Shop' };
const authStub = Object.assign((req, res, next) => { req.identity = OWNER; next(); }, { entityOf: (req) => req.identity.identity_id, requireScope: () => (req, res, next) => next() });
const call = (port, method, p, body) => new Promise((done) => {
  const b = JSON.stringify(body || {});
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b), 'Idempotency-Key': 'attempt-' + process.hrtime.bigint() } },
    (res) => { let raw = ''; res.on('data', (c) => (raw += c)); res.on('end', () => { let j; try { j = JSON.parse(raw || '{}'); } catch (e) { j = { unreadable: String(raw).slice(0, 200) }; } done({ status: res.statusCode, body: j }); }); });
  r.end(b);
});
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own calendar day in its zone, never the UTC day (tzsweep) */
const CASES = [
  { country: 'AU', zone: 'Australia/Sydney', cur: 'AUD', bill: 123456, payMajor: 500.25, pay: 50025, left: 73431, payMajorWords: 500.25 },
  { country: 'JP', zone: 'Asia/Tokyo', cur: 'JPY', bill: 12345, payMajor: 5000, pay: 5000, left: 7345 },
  { country: 'JP', zone: 'Asia/Tokyo', cur: 'KWD', bill: 123456, payMajor: 45.678, pay: 45678, left: 77778 }
];
/** every value stored under a key anywhere in an answer */
const valuesOf = (node, key, out) => { out = out || []; if (node && typeof node === 'object') for (const k of Object.keys(node)) { if (k === key) out.push(node[k]); valuesOf(node[k], key, out); } return out; };

async function run(c) {
  const TODAY = shopToday(c.zone);
  const X = H.load({ auth: authStub });
  require.cache[require.resolve(path.join(H.API, 'lib', 'storage-object'))] = { exports: { available: async () => false } };
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0), port = srv.address().port, q = (m, p, b) => call(port, m, '/api/books' + p, b);
  try {
    await X.store.saveSetting(X.db, SHOP, { enabled: false, country: c.country, functional_currency: c.cur });
    await q('POST', '/enable', {});
    await X.store.saveSetting(X.db, SHOP, { enabled: true, country: c.country, functional_currency: c.cur });
    require(path.join(H.API, 'lib', 'books-hooks')).forget(SHOP);
    X.T.parties.push({ owner: SHOP, party_id: CUST, party_no: 'P-00001', name: 'Ravi Stores', customer: true, credit_days: 10 });
    const codeOf = (role) => String(X.T.accounts.find((x) => x.entity_id === SHOP && x.role === role).code);
    const bill = await q('POST', '/entries', { narration: 'bill', date: TODAY, lines: [{ code: codeOf('debtors'), dr_minor: c.bill, party_id: CUST }, { code: codeOf('sales'), cr_minor: c.bill }] });
    const pay = await q('POST', '/payments', { party_id: CUST, direction: 'in', amount: c.payMajor, mode: 'cash', received_at: TODAY });
    const paid = X.T.payments[X.T.payments.length - 1];
    const cash = await q('GET', '/cashflow?days=30');
    const day = await q('GET', '/daybook?from=' + TODAY + '&to=' + TODAY);
    const advice = paid ? await q('GET', '/payments/' + paid.payment_id + '/advice') : { status: 0, body: {} };
    const dues = await q('GET', '/dues');
    return { bill, pay, paid, cash, day, advice, dues };
  } finally { srv.close(); }
}

(async () => {
  console.log('\n== toMajor adoption: hand-computed business run (AUD, JPY, KWD) ==\n');
  if (!H.enginesSrc().dir) { console.log('   SKIP: books engines not found'); return; }
  for (const c of CASES) {
    const r = await run(c);
    console.log('   ' + c.cur + ' answers: bill ' + r.bill.status + ' pay ' + r.pay.status + ' cashflow ' + r.cash.status + ' daybook ' + r.day.status + ' advice ' + r.advice.status + ' dues ' + r.dues.status);
    ok(c.cur + ': the bill posts', r.bill.status === 200, JSON.stringify(r.bill.body).slice(0, 160));
    ok(c.cur + ': the part payment is stored as ' + c.pay + ' minor (typed ' + c.payMajor + ')', r.paid && Number(r.paid.amount_minor) === c.pay, String(r.paid && r.paid.amount_minor));
    const cashMinors = valuesOf(r.cash.body, 'amount_minor').map(Number).concat(valuesOf(r.cash.body, 'in_minor').map(Number));
    ok(c.cur + ': cash flow shows the open ' + c.left + ' minor coming in (the figure, to the minor unit)', r.cash.status === 200 && cashMinors.indexOf(c.left) >= 0, 'minors seen ' + cashMinors.join(','));
    const dayText = JSON.stringify(r.day.body);
    const dayMinors = valuesOf(r.day.body, 'dr_minor').concat(valuesOf(r.day.body, 'cr_minor'), valuesOf(r.day.body, 'amount_minor')).map(Number);
    ok(c.cur + ': day book shows the bill ' + c.bill + ' and the payment ' + c.pay, r.day.status === 200 && dayMinors.indexOf(c.bill) >= 0 && dayMinors.indexOf(c.pay) >= 0, dayText.slice(0, 200));
    /* the advice body (books-payment-advice.adviceBody, the converted site) on the stored payment: amount in major units beside amount_minor */
    const built = require(path.join(H.API, 'lib', 'books-payment-advice')).adviceBody(Object.assign({ currency: c.cur }, r.paid), { me: 'Shop', party: { party_id: CUST, name: 'Ravi Stores' }, entry_no: 1, settled: [{ against_ref: 'x', bill_no: 'B1', amount_minor: c.pay }], on_account_minor: 0 });
    const block = (built.body && built.body.business_json && built.body.business_json.payment_advice) || {};
    console.log('   ' + c.cur + ' advice route keys: ' + Object.keys(r.advice.body || {}).join(',') + ' · built block amount ' + block.amount + ' / ' + block.amount_minor);
    ok(c.cur + ': payment advice says ' + c.pay + ' minor and ' + c.payMajor + ' in major units', block.amount === c.payMajor && Number(block.amount_minor) === c.pay, JSON.stringify(block).slice(0, 200));
    const dueMinors = valuesOf(r.dues.body, 'outstanding_minor').concat(valuesOf(r.dues.body, 'due_minor'), valuesOf(r.dues.body, 'amount_minor'), valuesOf(r.dues.body, 'balance_minor')).map(Number);
    ok(c.cur + ': dues show ' + c.left + ' still owed', r.dues.status === 200 && dueMinors.indexOf(c.left) >= 0, 'seen ' + dueMinors.join(','));
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
