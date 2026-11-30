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
    ok('the books keep their refusal: /pl for the same range is still 422 BOOKS_REFUSED', await (async () => { const r = await call(port, '/api/books/pl?from=2026-06-29&to=2026-07-03'); return r.status === 422 && r.body.code === 'BOOKS_REFUSED'; })());
    ok('year_split is in the output allowlist (the production filter would drop it otherwise)', !!(((require('fs').readFileSync(path.join(H.API, 'docs', 'contracts', 'api-output-shapes.json'), 'utf8').match(/"GET \/api\/books\/overview"[\s\S]*?"year_split"/) || [])[0])));
    ok('this week is whole (books began 1 Jul 2025) but last year week began before them: no change figure, with the reason', y.partial === false && o.income.change_bp === null && /began inside/.test(o.income.change_why || ''), JSON.stringify(o.income));
    /* fail loud: a database error in a part is a 5xx, never a 200 with half the figures */
    const realPl = X.B.profitAndLoss;
    X.B.profitAndLoss = async (h, e, from, to) => { if (from === '2026-06-29' && to === '2026-06-30') throw new Error('connection terminated'); return realPl(h, e, from, to); };
    const down = await call(port, '/api/books/overview?period=week');
    X.B.profitAndLoss = realPl;
    ok('a database error in one part answers 5xx, not partial', down.status >= 500 && !(down.body && down.body.year_split), down.status + ' ' + down.text.slice(0, 160));
    CLOCK.set('2026-07-09T02:00:00Z');
    const inside = (await call(port, '/api/books/overview?period=week')).body;
    ok('a week inside one year has no year_split', inside.year_split === undefined && inside.period.from === '2026-07-06', JSON.stringify(inside.year_split));
    CLOCK.set('2026-11-16T02:00:00Z');
    ok('mtd, quarter and ytd never split', (await Promise.all(['mtd', 'quarter', 'ytd'].map((p) => call(port, '/api/books/overview?period=' + p)))).every((r) => r.status === 200 && r.body.year_split === undefined));
    /* books that began INSIDE the week: partial, and no change figure against a whole comparison */
    const SHOP2 = 'bbbbbbbb-5555-4111-8111-070307030704';
    X.T.identities.push({ identity_id: SHOP2, gstn: '51824753557', display_name: 'Bondi Cafe', country: 'AU', policy_flags: { gst_registration: 'regular' } });
    owner.identity_id = SHOP2; CLOCK.set('2026-07-03T02:00:00Z');
    await X.store.saveSetting(X.db, SHOP2, { enabled: false, country: 'AU', fy_start_month: 7, functional_currency: 'AUD' });
    await new Promise((done) => { const r = http.request({ host: '127.0.0.1', port, path: '/api/books/enable', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 2 } }, (res) => { res.resume(); res.on('end', done); }); r.end('{}'); });
    await X.B.postEntry(X.db, SHOP2, { type: 'walkin_day', ref: 'N1', date: '2026-07-02', currency: 'AUD', modes: { cash: 5000 }, by_rate: [{ rate: 0, taxable: 5000 }] });
    const young = (await call(port, '/api/books/overview?period=week')).body;
    ok('books begun on 1 Jul: year_split.partial is true', young && young.year_split && young.year_split.partial === true, JSON.stringify(young && young.year_split));
    ok('and a partial period never feeds a change figure: change_bp null with the reason', young.income.change_bp === null && young.profit.change_bp === null && /began inside/.test(young.income.change_why || ''), JSON.stringify(young.income));
  } finally { srv.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; return; });
