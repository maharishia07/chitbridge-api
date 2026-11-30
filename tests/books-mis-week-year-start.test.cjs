// @guard
/**
 * books-mis-week-year-start.test.cjs — PF-2 (REQ-PROFIT): the Overview "week" preset across the financial-year start (AU 1 July).
 * Finding's own data: an AU shop on Friday 3 Jul 2026, so the week is Mon 29 Jun to 3 Jul and holds the year's last and first days.
 * Before the fix GET /overview?period=week is 4xx/5xx: "A profit and loss stays inside one fiscal year (2026-06-29 → 2026-07-03)." (lib/ledger.js:434, via lib/books-mis.js plBlock).
 * The rule: the books keep the refusal; the MIS read splits the week at the year start and ADDS the two years' own CBLedger.profitAndLoss answers. Offline. Run: node tests/books-mis-week-year-start.test.cjs
 */
'use strict';
const path = require('path'), http = require('http');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = 'bbbbbbbb-5555-4111-8111-070307030703';
const owner = { identity_id: SHOP, identity_type: 'entity', display_name: 'Bondi Grocer' };
const auth = Object.assign((req, res, next) => { req.identity = owner; next(); }, { entityOf: (req) => req.identity.identity_id, requireScope: () => (req, res, next) => next() });
const call = (port, p) => new Promise((done) => {
  http.request({ host: '127.0.0.1', port, path: p, method: 'GET', headers: { 'Identity-Type': 'entity' } }, (res) => { let raw = ''; res.on('data', (c) => (raw += c)); res.on('end', () => { let body = null; try { body = JSON.parse(raw); } catch (_) {} done({ status: res.statusCode, body, text: raw }); }); }).end();
});
(async () => {
  if (!H.enginesSrc().dir) { console.log('SKIP: ' + H.enginesSrc().why); process.exitCode = 1; return; }
  const X = H.load({ auth });
  X.T.identities.push({ identity_id: SHOP, gstn: '51824753556', display_name: 'Bondi Grocer', country: 'AU', policy_flags: { gst_registration: 'regular' } });
  const express = require('express'), app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0), port = srv.address().port;
  const CLOCK = require(path.join(H.API, 'lib', 'shop-clock')); CLOCK.set('2026-06-30T02:00:00Z'); /* the books began in the year that ends 30 Jun */
  const cost = require(path.join(H.API, 'lib', 'cost')); cost.isCostBlind = async () => false;
  try {
    await X.store.saveSetting(X.db, SHOP, { enabled: false, country: 'AU', fy_start_month: 7, functional_currency: 'AUD' });
    await new Promise((done) => { const r = http.request({ host: '127.0.0.1', port, path: '/api/books/enable', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 2 } }, (res) => { res.resume(); res.on('end', done); }); r.end('{}'); });
    await X.store.lowerStart(X.db, SHOP, '2025-07-02T00:00:00Z'); /* the books began in FY 2025-26 */
    const day = (date, ref, amount) => X.B.postEntry(X.db, SHOP, { type: 'walkin_day', ref, date, currency: 'AUD', modes: { cash: amount }, by_rate: [{ rate: 0, taxable: amount }] });
    await day('2026-06-29', 'D1', 100000); await day('2026-06-30', 'D2', 20000);
    CLOCK.set('2026-07-03T02:00:00Z'); await day('2026-07-01', 'D3', 3000); await day('2026-07-02', 'D4', 5000);
    const wk = await call(port, '/api/books/overview?period=week');
    ok('the week 29 Jun to 3 Jul answers 200, never a refused page', wk.status === 200 && !!wk.body, wk.text.slice(0, 300));
    if (!wk.body || wk.status !== 200) { console.log(pass + ' passed, ' + fail + ' failed'); process.exitCode = 1; return; }
    const o = wk.body;
    ok('the period is the week as asked', o.period.from === '2026-06-29' && o.period.to === '2026-07-03', JSON.stringify(o.period));
    const before = await X.B.profitAndLoss(X.db, SHOP, '2026-06-29', '2026-06-30'), after = await X.B.profitAndLoss(X.db, SHOP, '2026-07-01', '2026-07-03');
    ok('hand figures: 29+30 Jun 1,200.00 (last year), 1+2 Jul 80.00 (this year), week 1,280.00 income, profit the same (no costs)', before.total_income_minor === 12000000 && after.total_income_minor === 800000 && o.income.minor === 12800000 && o.profit.minor === 12800000, JSON.stringify([before.total_income_minor, after.total_income_minor, o.income.minor]));
    ok('income = the two years own P&L answers added', o.income.minor === before.total_income_minor + after.total_income_minor && after.total_income_minor > 0 && before.total_income_minor > 0, JSON.stringify([o.income, before.total_income_minor, after.total_income_minor]));
    ok('expenses and profit = the parts added', o.expenses.minor === before.total_expenses_minor + after.total_expenses_minor && o.profit.minor === before.profit_minor + after.profit_minor, JSON.stringify([o.expenses, o.profit]));
    const y = o.year_split;
    ok('year_split names the start and each part (the 1 Jul day belongs to the after part)', y && y.at === '2026-07-01' && y.partial === false && y.before.to === '2026-06-30' && y.after.from === '2026-07-01' && y.before.profit_minor === before.profit_minor && y.after.profit_minor === after.profit_minor, JSON.stringify(y));
    ok('the books keep their refusal: /pl for the same range is still refused', (await call(port, '/api/books/pl?from=2026-06-29&to=2026-07-03')).status >= 400);
    CLOCK.set('2026-07-09T02:00:00Z');
    const inside = (await call(port, '/api/books/overview?period=week')).body;
    ok('a week inside one year has no year_split', inside.year_split === undefined && inside.period.from === '2026-07-06', JSON.stringify(inside.year_split));
    CLOCK.set('2026-11-16T02:00:00Z');
    ok('mtd, quarter and ytd never split', (await Promise.all(['mtd', 'quarter', 'ytd'].map((p) => call(port, '/api/books/overview?period=' + p)))).every((r) => r.status === 200 && r.body.year_split === undefined));
  } finally { srv.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; return; });
