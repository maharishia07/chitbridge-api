// @guard
// @type: contract
/**
 * one-figure-daybook-drcr-day.test.cjs - ONE-FIGURE (28 Nov 2026, drift exit): the Day book's Dr and Cr per day come from the SERVER over the whole range (`drcr_by_day`, read by books-store.pageSums beside the range totals), never from the page the screen happens to hold.
 *  - golden (hand-computed): 2026-11-10 sells 1000.00 + 2000.00 cash (two bills): Dr 3000.00, Cr 3000.00; 2026-11-11 sells 500.00: Dr 500.00, Cr 500.00. A page of ONE entry still answers {2026-11-10: 300000/300000, 2026-11-11: 50000/50000}.
 *  - the page that cuts a day: its own lines add up to 100000 for 10 Nov, the server says 300000.
 *  - the days add up to the range totals beside them (two carried figures compared, not one computed twice).
 *  - MUTATION: a reader that adds the page up instead (the old group head) disagrees with the server on the cut day.
 * Offline, the in-memory books. Run: node tests/one-figure-daybook-drcr-day.test.cjs
 */
'use strict';
const path = require('path'), http = require('http');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = '11111111-1111-4111-8111-111111111111';
const owner = { identity_id: SHOP, identity_type: 'entity', display_name: 'Shop' };
const auth = Object.assign((req, res, next) => { req.identity = owner; next(); }, { entityOf: (req) => req.identity.identity_id, requireScope: () => (req, res, next) => next() });
const call = (port, p) => new Promise((done) => { http.request({ host: '127.0.0.1', port, path: p, method: 'GET', headers: { 'Identity-Type': 'entity' } }, (res) => { let raw = ''; res.on('data', (c) => (raw += c)); res.on('end', () => done((() => { try { return JSON.parse(raw); } catch (_) { return { raw }; } })())); }).end(); });
(async () => {
  if (!H.enginesSrc().dir) { console.log('SKIP: ' + H.enginesSrc().why); process.exitCode = 1; return; }
  const X = H.load({ auth });
  const spec = JSON.parse(require('fs').readFileSync(path.join(H.API, 'docs', 'one-figure', 'daybook-drcr-day.json'), 'utf8'));
  ok('the record docs/one-figure/daybook-drcr-day.json names the owner function and the owner exports it', typeof require(path.join(H.API, spec.owner))[spec.owner_fn] === 'function' && spec.guarded_by === path.basename(__filename));
  const express = require('express'), app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0), port = srv.address().port;
  require(path.join(H.API, 'lib', 'shop-clock')).set('2026-11-16T06:00:00Z');
  try {
    await call(port, '/x');
    await new Promise((done) => { const r = http.request({ host: '127.0.0.1', port, path: '/api/books/enable', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 2 } }, (res) => { res.resume(); res.on('end', done); }); r.end('{}'); });
    const sale = (day, no, amount) => X.B.postEntry(X.db, SHOP, { type: 'sale_bill', date: day, currency: 'INR', party: null, source_chit_id: 'c0000000-0000-4000-8000-0000000000' + no, by_rate: [{ rate: 0, taxable: amount }], paid: { cash: amount }, round_off: 0, source_ref: 'bill:' + no });
    await sale('2026-11-10', '01', 1000); await sale('2026-11-10', '02', 2000); await sale('2026-11-11', '03', 500);
    const q = '/api/books/daybook?from=2026-11-01&to=2026-11-30';
    const page = await call(port, q + '&limit=1&order=asc'), whole = await call(port, q + '&limit=500');
    const want = { '2026-11-10': { dr_minor: 300000, cr_minor: 300000 }, '2026-11-11': { dr_minor: 50000, cr_minor: 50000 } };
    ok('golden: a page of one entry answers the whole range: 10 Nov Dr/Cr 300000, 11 Nov 50000', page.entries && page.entries.length === 1 && JSON.stringify(page.drcr_by_day) === JSON.stringify(want), JSON.stringify([page.entries && page.entries.length, page.drcr_by_day, page.raw]));
    ok('the full read says the same (the figure does not depend on the page)', JSON.stringify(whole.drcr_by_day) === JSON.stringify(page.drcr_by_day), JSON.stringify(whole.drcr_by_day));
    const addPage = (reply) => { const m = {}; (reply.entries || []).forEach((e) => (e.lines || []).forEach((l) => { const x = m[e.posting_date] || (m[e.posting_date] = { dr_minor: 0, cr_minor: 0 }); x.dr_minor += Number(l.dr_minor || 0); x.cr_minor += Number(l.cr_minor || 0); })); return m; };
    ok('the page cuts 10 Nov: its own lines add up to less than the day figure the server sends', (addPage(page)['2026-11-10'] || { dr_minor: 0 }).dr_minor < page.drcr_by_day['2026-11-10'].dr_minor, JSON.stringify(addPage(page)));
    const days = Object.values(page.drcr_by_day), sum = (k) => days.reduce((t, d) => t + d[k], 0);
    ok('the days add up to the range totals carried beside them', page.totals && sum('dr_minor') === page.totals.dr_minor && sum('cr_minor') === page.totals.cr_minor, JSON.stringify([page.totals, days]));
    /* P2 extra drift: the entry count per day is the server's too (10 Nov two bills, 11 Nov one) and the days add up to the range total carried beside them */
    ok('golden: entries_by_day over a one-entry page = { 10 Nov: 2, 11 Nov: 1 }, the days add up to total', JSON.stringify(page.entries_by_day) === JSON.stringify({ '2026-11-10': 2, '2026-11-11': 1 }) && Object.values(page.entries_by_day).reduce((t, n) => t + n, 0) === page.total, JSON.stringify([page.entries_by_day, page.total]));
    ok('MUTATION: a head that counts the loaded page says 1 entry for 10 Nov, the server says 2', (page.entries || []).filter((e) => e.posting_date === '2026-11-10').length === 1 && page.entries_by_day['2026-11-10'] === 2);
    ok('MUTATION: a head that adds the loaded page up disagrees with the server on the cut day', JSON.stringify(addPage(page)) !== JSON.stringify(page.drcr_by_day));
  } finally { srv.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.log('ERR ' + (e && e.stack || e)); process.exitCode = 1; });
