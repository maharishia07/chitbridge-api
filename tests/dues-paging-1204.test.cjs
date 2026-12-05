// @guard
// @type: contract
/**
 * dues-paging-1204.test.cjs — PG-1: GET /dues answers ONE bounded page of parties, every total beside it is the WHOLE set's, to the cent.
 * HAND-COMPUTED: five customers, one sale each of taxable 1000..5000 at 5% GST (cgst 2.5% + sgst 2.5%) → balances 105000 · 210000 · 315000 · 420000 · 525000 minor, total 1,575,000.
 * P3 has a credit limit of 100000 → the only `over` row (315000); the other four (1,260,000) are `coll`. Biggest first: P5 P4 P3 P2 P1.
 * Both directions: the pages joined are every party once, in order; the totals of page 1 (limit=2) equal the limit=200 read and the hand figures; undo the cut (answer every row) and the page checks fail.
 * Run: node tests/dues-paging-1204.test.cjs   CARD 16-finance/collections-and-dues
 */
'use strict';
const path = require('path');
const http = require('http');
const fs = require('fs');
const H = require('./support/books-harness.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = '11111111-1111-4111-8111-111111111111';
const ID = (n) => '2222222' + n + '-2222-4222-8222-22222222222' + n;
const mk = (id) => ({ identity_id: id, identity_type: 'entity', display_name: 'Shop' });
const call = (port, p, method) => new Promise((done) => {
  http.request({ host: '127.0.0.1', port, path: p, method: method || 'GET', headers: { 'Content-Type': 'application/json' } }, (res) => { const b = []; res.on('data', (c) => b.push(c)); res.on('end', () => { let j = {}; try { j = JSON.parse(Buffer.concat(b).toString('utf8') || '{}'); } catch (_) {} done({ status: res.statusCode, body: j }); }); }).end();
});

(async () => {
  console.log('\n══ PG-1 · /dues paging ══');
  /* the guard half: the route cuts a page and never answers the whole list (fails when the cut is undone) */
  const route = fs.readFileSync(path.join(__dirname, '..', 'routes', 'books.js'), 'utf8');
  const duesBody = route.slice(route.indexOf('const duesRoute ='), route.indexOf("router.get('/dues'")); /* the handler runs from its const to the first route that mounts it (the route moved below the P&L readers, 4 Dec: the old end anchor, /party/:id/bills, now lies ABOVE it and sliced nothing) */
  ok('GUARD: the /dues handler cuts ONE page through Dues.pageOfParties', /Dues\.pageOfParties\(/.test(duesBody));
  ok('GUARD: the /dues handler never answers `parties: out` whole', !/res\.json\(\s*await forReader\(/.test(duesBody));
  if (!H.enginesSrc().dir) { console.log('\n   SKIP: ' + H.enginesSrc().why + '\n'); process.exitCode = 1; return; }
  const authFor = (who) => Object.assign((req, res, next) => { req.identity = who; next(); }, { entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id, requireScope: () => (req, res, next) => next() });
  const X = H.load({ auth: authFor(mk(SHOP)) });
  [1, 2, 3, 4, 5].forEach((n) => X.T.parties.push({ owner: SHOP, party_id: ID(n), party_no: 'P-0000' + n, name: 'Cust ' + n, customer: true, credit_days: 10, credit_limit_minor: n === 3 ? 100000 : null }));
  const express = require('express'), app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0), q = (p, m) => call(srv.address().port, '/api/books' + p, m);
  ok('the ledger switches on', (await q('/enable', 'POST')).status === 200);
  for (let n = 1; n <= 5; n++) {
    await X.B.postEntry(X.db, SHOP, { type: 'sale_bill', date: '2026-10-01', currency: 'INR', party: ID(n), source_chit_id: 'c0000000-0000-4000-8000-00000000000' + n, source_ref: 'chit:' + n,
      by_rate: [{ rate: 5, taxable: 1000 * n, cgst: 25 * n, sgst: 25 * n, igst: 0 }], paid: {}, round_off: 0 });
  }
  const day = 'asOf=2026-10-10';
  const wide = (await q('/dues?' + day + '&finance=1&limit=200')).body;
  const wideIds = (wide.parties || []).map((p) => p.party_id);
  ok('hand-computed: limit=200 answers the five, biggest first (P5 P4 P3 P2 P1)', wideIds.join() === [5, 4, 3, 2, 1].map(ID).join(), wideIds.join());
  ok('hand-computed: total_minor = 1,575,000', wide.total_minor === 1575000, String(wide.total_minor));
  ok('page facts of a whole read: total 5 · more false · next null', wide.total === 5 && wide.more === false && wide.next === null, JSON.stringify([wide.total, wide.more, wide.next]));
  /* paged, following next */
  let after = null, joined = [], first = null, pages = 0;
  do {
    const r = (await q('/dues?' + day + '&finance=1&limit=2' + (after ? '&after=' + after : ''))).body;
    if (!first) first = r;
    joined = joined.concat((r.parties || []).map((p) => p.party_id)); after = r.next; pages++;
  } while (after && pages < 10);
  ok('PAGED LIST COMPLETE: three pages of 2·2·1, every party once, in the unpaged order', pages === 3 && joined.join() === wideIds.join(), pages + ' ' + joined.join());
  ok('page 1 holds 2 rows, says more, total 5', first.parties.length === 2 && first.more === true && first.total === 5 && first.limit === 2);
  ok('TOTALS UNCHANGED TO THE CENT: page 1 (limit=2) total_minor, aged_totals, needs, follow_up_total equal the limit=200 read',
    first.total_minor === wide.total_minor && JSON.stringify(first.aged_totals) === JSON.stringify(wide.aged_totals) && JSON.stringify(first.needs) === JSON.stringify(wide.needs) && JSON.stringify(first.follow_up_total) === JSON.stringify(wide.follow_up_total));
  ok('aged_totals customer balance = 1,575,000 on a 2-row page (the whole set, not the page)', first.aged_totals.customer.balance_minor === 1575000, JSON.stringify(first.aged_totals.customer));
  ok('the rows of page 1 add to 945000 (525000+420000), never the total: only the server answers the whole', first.parties.reduce((t, p) => t + p.balance_minor, 0) === 945000);
  const one = (await q('/dues?' + day + '&finance=1&limit=1')).body;
  ok('groups: over = P3 only (1 · 315000), coll = four (1,260,000), the whole set even on a 1-row page', one.groups.over.count === 1 && one.groups.over.total_minor === 315000 && one.groups.coll.count === 4 && one.groups.coll.total_minor === 1260000, JSON.stringify(one.groups));
  ok('groups sum back to the side total (315000 + 1,260,000 = 1,575,000)', one.groups.over.total_minor + one.groups.coll.total_minor === wide.total_minor);
  ok('plain /dues carries no groups (the finance views only)', (await q('/dues?' + day + '&limit=2')).body.groups === undefined);
  ok('no page asked: ONE bounded page with the page facts, never a bare list', (await q('/dues?' + day)).body.limit === 100);
  const bad = await q('/dues?' + day + '&after=abc'), big = await q('/dues?' + day + '&limit=201');
  ok('a cursor that is no number is the schema 422', bad.status === 422, bad.status + ' ' + JSON.stringify(bad.body).slice(0, 120));
  ok('limit past 200 is CLAMPED to 200, never refused (API-STANDARD S47, 4 Dec)', big.status === 200 && big.body.limit === 200, big.status + ' ' + String(big.body && big.body.limit));
  srv.close();
  console.log('\n  ' + (fail ? '✗' : '✓') + ' ' + pass + ' passed · ' + fail + ' failed\n');
  process.exitCode = fail ? 1 : 0;
})();
