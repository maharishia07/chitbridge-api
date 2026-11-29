/**
 * one-figure-payables-held.test.cjs - ONE-FIGURE drift 8 (28 Nov 2026): the HELD (disputed) payable bills have ONE reader (lib/books-payables.heldFrom over datedSide('out')).
 * The Payables page total leaves held bills out (R106/C4); the Overview's To pay counts them. The two screens now each SAY the held line, from the same reader, so the difference is a labelled number and not a mystery.
 * HAND CASE (INR, no tax; supplier Kumar Traders): bill A 1,000.00 - bill B 400.00 (HELD, in dispute) - bill C 250.00
 *   Payables total = 1,000.00 + 250.00 = 1,250.00 (B is left out)            -> 125000
 *   held line      = 400.00, one bill                                         -> held_minor 40000, held_bills 1
 *   Overview To pay = every open bill, held included = 1,650.00               -> 165000 = Payables total + held (no cheque written)
 *   release B: held 0, Payables total 1,650.00 = Overview To pay, the identity holds with a zero held line
 * VALUE UNCHANGED: total_minor (Payables) and to_pay.minor (Overview) are the figures they were; only held_minor / held_bills are new keys.
 * Run: node tests/one-figure-payables-held.test.cjs   (offline: in-memory books, the real engines; CB_ENGINES_DIR for the engines checkout)
 */
'use strict';
const path = require('path'), http = require('http'), cp = require('child_process');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = '11111111-1111-4111-8111-111111111111', SUPP = '33333333-3333-4333-8333-333333333333';
const authStub = Object.assign((req, res, next) => { req.identity = { identity_id: SHOP, identity_type: 'entity', display_name: 'Chola Auto Care' }; next(); }, { entityOf: (req) => req.identity.identity_id, requireScope: () => (req, res, next) => next() });
let attempts = 0;
const call = (port, method, p, body) => new Promise((done) => {
  const b = JSON.stringify(body || {});
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b), 'Idempotency-Key': 'ofph-' + ++attempts, 'Identity-Type': 'entity' } },
    (res) => { let raw = ''; res.on('data', (c) => (raw += c)); res.on('end', () => { let j = {}; try { j = JSON.parse(raw || '{}'); } catch (_) { /* a non-JSON body is the failure the check below names */ } done({ status: res.statusCode, body: j }); }); });
  r.end(b);
});
const BILL = (n) => 'c0000000-0000-4000-8000-00000000000' + n;
(async () => {
  if (!H.enginesSrc().dir) { console.log('SKIP: ' + H.enginesSrc().why); process.exit(1); }
  const X = H.load({ auth: authStub });
  const realQuery = X.db.query;
  X.db.query = async (text, v) => (/SELECT can_see_costs FROM identities/.test(String(text)) ? { rows: [{ can_see_costs: true }] } : realQuery(text, v));
  X.T.parties.push({ owner: SHOP, party_id: SUPP, party_no: 'P-00002', name: 'Kumar Traders', supplier: true, credit_days: 30 });
  const express = require('express'), app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0), port = srv.address().port;
  require(path.join(H.API, 'lib', 'shop-clock')).set('2026-11-16T06:00:00Z');
  const cost = require(path.join(H.API, 'lib', 'cost')); const realBlind = cost.isCostBlind; cost.isCostBlind = async () => false;
  try {
    const q = (m, p, b) => call(port, m, '/api/books' + p, b);
    await q('POST', '/enable', {});
    for (const [n, date, amount, no] of [['a', '2026-10-01', 1000, 'KT-0001'], ['b', '2026-10-05', 400, 'KT-0002'], ['c', '2026-10-10', 250, 'KT-0003']]) {
      await X.B.postEntry(X.db, SHOP, { type: 'purchase_bill', date, currency: 'INR', party: SUPP, source_chit_id: BILL(n), source_ref: 'chit:' + n, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round_off: 0 });
      X.T.chits.push({ chit_id: BILL(n), bill_no: no, entity_id: SHOP, purpose: 'order', business_json: { bill_no: no } });
    }
    const hold = (released) => q('POST', '/parties/' + SUPP + '/dispute', Object.assign({ against_ref: BILL('b'), side: 'supplier' }, released ? { disputed: false } : {}));
    const pageOf = async () => (await q('GET', '/dues?side=supplier&finance=1')).body;
    const viewOf = async () => (await q('GET', '/overview?period=mtd')).body;
    ok('the bill is held', (await hold(false)).status === 200);
    const page = await pageOf(), overview = await viewOf();
    ok('golden: Payables total is 1,250.00 (held B left out), the held line 400.00 on 1 bill (hand-computed)', page.payables && page.payables.total_minor === 125000 && page.payables.held_minor === 40000 && page.payables.held_bills === 1, JSON.stringify(page.payables));
    ok('golden: Overview To pay is 1,650.00 (held bills counted) and carries the SAME held line 400.00 / 1 bill', overview.to_pay && overview.to_pay.minor === 165000 && overview.to_pay.held_minor === 40000 && overview.to_pay.held_bills === 1, JSON.stringify(overview.to_pay));
    ok('the two screens reconcile: Overview To pay = Payables total + the held line (no cheque written)', overview.to_pay.minor === page.payables.total_minor + page.payables.held_minor);
    ok('the other Overview supplier figures are as they were (aged_totals supplier 1,650.00 owed)', overview.aged_totals && overview.aged_totals.supplier && Math.abs(overview.aged_totals.supplier.balance_minor) === 165000);
    ok('the Payables page without finance=1 still answers (no payables block: the held line is the Overview\'s)', (await q('GET', '/dues?side=supplier')).body.payables === undefined);
    ok('the ledger-side customer page is untouched (no held line)', (await q('GET', '/dues?side=customer')).body.payables === undefined);
    await hold(true);
    const after = await pageOf(), afterOverview = await viewOf();
    ok('released: held 0 on both, Payables total 1,650.00 = Overview To pay', after.payables.held_minor === 0 && after.payables.held_bills === 0 && afterOverview.to_pay.held_minor === 0 && after.payables.total_minor === 165000 && afterOverview.to_pay.minor === 165000, JSON.stringify([after.payables, afterOverview.to_pay]));
    // MUTATIONS
    const run = (env) => cp.spawnSync(process.execPath, [path.join(__dirname, 'one-figure.test.cjs')], { env: Object.assign({}, process.env, env), encoding: 'utf8', windowsHide: true });
    const clean = run({});
    ok('the guard passes on the code as it is', clean.status === 0, clean.stdout.slice(-400));
    ok('MUTATION: a planted second reader of the held bills turns the guard red', run({ SCAN_SELFTEST: '1' }).status === 1);
  } finally { cost.isCostBlind = realBlind; srv.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exit(1); });
