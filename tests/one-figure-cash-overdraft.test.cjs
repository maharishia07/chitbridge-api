/**
 * one-figure-cash-overdraft.test.cjs - ONE-FIGURE drift 8b (28 Nov 2026): a bank overdraft was CASH on the Cash view (a negative bank balance netted into the cash) and a LIABILITY on the Balance Sheet
 * (engine ledger R9). Both are right for their statement: IAS 7 para 8 puts a repayable-on-demand overdraft inside cash and cash equivalents in the cash flow statement; IAS 1 para 32 forbids netting it
 * against cash on the Balance Sheet. The drift was that neither screen SAID so. ONE reader (books-cashflow.overdraftOf) names the overdrawn amount on the Cash view; the BS is the engine's own.
 * HAND CASE (INR, no tax): a cash sale 1,000.00 into the till, then a 200.00 purchase paid from a bank ledger that holds nothing.
 *   cash ledger 1,000.00 - bank ledger -200.00 (credit): the bank is OVERDRAWN by 200.00
 *   Cash view: opening (cash and cash equivalents) = 1,000.00 - 200.00 = 800.00 (net, UNCHANGED), overdraft_minor 20000, the words say it
 *   Balance Sheet: cash 1,000.00 asset, "Bank (overdrawn)" 200.00 liability (role bank_od): the SAME 200.00
 *   a bank in credit by nothing: no overdraft, no words
 * VALUE UNCHANGED: opening_minor and every series figure are what they were; overdraft_minor / overdraft_words are new keys.
 * Run: node tests/one-figure-cash-overdraft.test.cjs   (offline: in-memory books, the real engines; CB_ENGINES_DIR for the engines checkout)
 */
'use strict';
const path = require('path'), http = require('http'), cp = require('child_process');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = '11111111-1111-4111-8111-111111111111', ANAND = '88888888-8888-4888-8888-888888888888';
const authStub = Object.assign((req, res, next) => { req.identity = { identity_id: SHOP, identity_type: 'entity', display_name: 'Shop' }; next(); }, { entityOf: (req) => req.identity.identity_id, requireScope: () => (req, res, next) => next() });
const get = (port, p) => new Promise((done) => { http.request({ host: '127.0.0.1', port, path: p, method: 'GET', headers: { 'Identity-Type': 'entity' } }, (res) => { let raw = ''; res.on('data', (c) => (raw += c)); res.on('end', () => { try { done(JSON.parse(raw)); } catch (_) { done(null); } }); }).end(); });
const enable = (port) => new Promise((done) => { const r = http.request({ host: '127.0.0.1', port, path: '/api/books/enable', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 2, 'Identity-Type': 'entity' } }, (res) => { res.resume(); res.on('end', done); }); r.end('{}'); });
(async () => {
  if (!H.enginesSrc().dir) { console.log('SKIP: ' + H.enginesSrc().why); process.exit(1); }
  const X = H.load({ auth: authStub });
  const realQuery = X.db.query;
  X.db.query = async (text, v) => (/SELECT can_see_costs FROM identities/.test(String(text)) ? { rows: [{ can_see_costs: true }] } : realQuery(text, v));
  X.T.parties.push({ owner: SHOP, party_id: ANAND, party_no: 'P-00002', name: 'Anand Mills', supplier: true, credit_days: 30, credit_limit_minor: null, terms: {} });
  const express = require('express'), app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0), port = srv.address().port;
  require(path.join(H.API, 'lib', 'shop-clock')).set('2026-11-16T06:00:00Z');
  const cost = require(path.join(H.API, 'lib', 'cost')); const realBlind = cost.isCostBlind; cost.isCostBlind = async () => false;
  try {
    await enable(port);
    await X.B.postEntry(X.db, SHOP, { type: 'sale_bill', date: '2026-11-10', currency: 'INR', party: null, by_rate: [{ rate: 0, taxable: 1000 }], paid: { cash: 1000 }, round_off: 0 });
    const quiet = await get(port, '/api/books/cashflow?days=7&asOf=2026-11-16');
    ok('no overdraft yet: 1,000.00 of cash, overdraft_minor 0, no words', quiet.opening_minor === 100000 && quiet.overdraft_minor === 0 && quiet.overdraft_words === null, JSON.stringify([quiet.opening_minor, quiet.overdraft_minor, quiet.overdraft_words]));
    await X.B.postEntry(X.db, SHOP, { type: 'purchase_bill', date: '2026-11-11', currency: 'INR', party: ANAND, by_rate: [{ rate: 0, taxable: 200 }], paid: { bank: 200 }, round_off: 0, source_ref: 'purchase:1' });
    const cash = await get(port, '/api/books/cashflow?days=7&asOf=2026-11-16'), bs = await get(port, '/api/books/bs?asOf=2026-11-16');
    ok('golden: Cash view opening is 800.00 net (1,000.00 cash less the 200.00 overdrawn bank) - the value did not move', cash.opening_minor === 80000 && cash.drawer_minor === 100000 && cash.bank_minor === -20000, JSON.stringify([cash.opening_minor, cash.drawer_minor, cash.bank_minor]));
    ok('golden: the Cash view names the overdraft: 200.00', cash.overdraft_minor === 20000 && /overdrawn bank balance of .*200/.test(cash.overdraft_words || '') && /Balance Sheet lists it as a liability/.test(cash.overdraft_words), JSON.stringify([cash.overdraft_minor, cash.overdraft_words]));
    const od = (bs.liabilities || []).filter((line) => line.role === 'bank_od').reduce((sum, line) => sum + line.amount_minor, 0);
    ok('the Balance Sheet lists the SAME 200.00 as a liability (bank_od), its cash asset is the 1,000.00 gross: nothing netted', od === 20000 && (bs.assets || []).filter((line) => line.role === 'cash').reduce((sum, line) => sum + line.amount_minor, 0) === 100000, JSON.stringify([od, bs.assets]));
    ok('one figure two statements: Cash view overdraft = Balance Sheet bank_od liability', cash.overdraft_minor === od);
    ok('cash view net + overdraft = the Balance Sheet cash asset (800.00 + 200.00 = 1,000.00)', cash.opening_minor + cash.overdraft_minor === (bs.assets || []).filter((line) => line.role === 'cash').reduce((sum, line) => sum + line.amount_minor, 0));
    const mis = await get(port, '/api/books/overview?period=mtd');
    ok('the Overview cash block carries the same key from the same reader', mis && mis.cash && mis.cash.overdraft_minor === 20000 && mis.cash.opening_minor === 80000, JSON.stringify(mis && mis.cash && [mis.cash.opening_minor, mis.cash.overdraft_minor]));
    const CF = require(path.join(H.API, 'lib', 'books-cashflow'));
    ok('overdraftOf: only a ledger below zero counts, a ledger in credit by nothing does not, two overdrawn ledgers add', CF.overdraftOf([{ balance_minor: 100000 }, { balance_minor: -20000 }], 'AUD') === 20000 && CF.overdraftOf([{ balance_minor: 0 }, { balance_minor: 5 }], 'AUD') === 0 && CF.overdraftOf([{ balance_minor: -300 }, { balance_minor: -200 }], 'AUD') === 500 && CF.overdraftOf(null, 'AUD') === 0);
    ok('MUTATION: a reader that netted the other way (counted a positive balance) is red against the golden', [{ balance_minor: 100000 }, { balance_minor: -20000 }].reduce((total, ledger) => total + (ledger.balance_minor > 0 ? ledger.balance_minor : 0), 0) !== cash.overdraft_minor);
    const run = (env) => cp.spawnSync(process.execPath, [path.join(__dirname, 'one-figure.test.cjs')], { env: Object.assign({}, process.env, env), encoding: 'utf8', windowsHide: true });
    const clean = run({});
    ok('the guard passes on the code as it is', clean.status === 0, clean.stdout.slice(-400));
    ok('MUTATION: a planted second reader of the overdraft turns the guard red', run({ SCAN_SELFTEST: '1' }).status === 1);
  } finally { cost.isCostBlind = realBlind; srv.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exit(1); });
