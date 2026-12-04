// @guard
/**
 * books-paging-pg23.test.cjs — THE THREE BOOKS LISTS THAT ANSWERED EVERY ROW ARE PAGES (PG-2 / PG-3, 4 Dec 2026), THROUGH REAL EXPRESS, no database.
 *
 * Proves, for GET /api/books/health (`waiting`), GET /api/books/recurring and GET /api/books/fx-rates, each on a list bigger than its default page:
 *   CAP  nothing asked answers ONE page (health 50, recurring 200, fx-rates 500), never every row · a ?limit= above the maximum is answered at the maximum
 *   MORE the answer says whether another page follows (health: `total` + `page` + `limit`; recurring and fx-rates: `more` + `next`)
 *   READ-ALL a caller that needs every row follows the pages (the shared reader's loop, `readAll` below) and gets every row once, none twice
 * Undo the paging in the route (or the offset in the store) and the CAP and READ-ALL cases fail: the list comes back whole, or page 2 repeats page 1.
 * Run: node tests/books-paging-pg23.test.cjs
 * CARD      14-accounting/books-health-to-do-outbox
 * CARD      14-accounting/recurring-entries
 */
'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const H = require('./support/books-harness.cjs');
const { memoryTemplates } = require('./support/books-recurring-memory.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = '11111111-1111-4111-8111-111111111111';
const OWNER = { identity_id: SHOP, identity_type: 'entity', display_name: 'Mayur Bhavan' };
const authStub = Object.assign((req, res, next) => { req.identity = OWNER; next(); }, {
  entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id,
  requireScope: () => (req, res, next) => next(),
});
const call = (port, p) => new Promise((done) => {
  const r = http.request({ host: '127.0.0.1', port, path: p, method: 'GET' },
    (res) => { let raw = ''; res.on('data', (c) => raw += c); res.on('end', () => { let j = {}; try { j = JSON.parse(raw || '{}'); } catch (_) {} done({ status: res.statusCode, body: j }); }); });
  r.end();
});
const idOf = (n) => '66666666-6666-4666-8666-' + String(n).padStart(12, '0');
const dayOf = (n) => new Date(Date.UTC(2020, 0, 1 + n)).toISOString().slice(0, 10);

(async () => {
  console.log('\n══ /api/books — health, recurring and fx-rates answer a page, and a caller follows the pages ══\n');
  const X = H.load({ auth: authStub });
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); return; }
  const R = require(path.join(H.API, 'lib', 'books-recurring'));
  const mem = memoryTemplates(); R.use(mem.store); mem.migrated = true;
  const app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0); const port = srv.address().port;
  const get = (p) => call(port, '/api/books' + p);
  await X.store.saveSetting(X.db, SHOP, { enabled: false });
  const on = await new Promise((done) => {
    const r = http.request({ host: '127.0.0.1', port, path: '/api/books/enable', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 2, 'Idempotency-Key': 'pg23-enable' } },
      (res) => { let raw = ''; res.on('data', (c) => raw += c); res.on('end', () => done(JSON.parse(raw || '{}'))); });
    r.end('{}');
  });
  ok('the ledger is on', on.ok === true, JSON.stringify(on));

  /* the shared reader's loop: ask page 1, 2, … until the list says it is whole (`more` false, or a page shorter than its limit) */
  const readAll = async (route, key, query) => {
    const rows = [];
    for (let page = 1; page < 50; page++) {
      const reply = await get(route + '?' + (query || '') + (query ? '&' : '') + 'page=' + page);
      if (reply.status !== 200) return { rows, status: reply.status };
      rows.push(...reply.body[key]);
      const whole = reply.body.more === false || (reply.body.more === undefined && reply.body[key].length < reply.body.limit);
      if (whole) break;
    }
    return { rows, status: 200 };
  };
  const distinct = (rows, field) => new Set(rows.map((x) => x[field])).size;

  /* ── PG-2 · GET /health: 60 open waiting rows, the default page is 50 ── */
  for (let n = 1; n <= 60; n++) {
    X.T.outbox.push({ id: n, entity_id: SHOP, source_chit_id: 'c' + n, source_ref: 'chit:c' + n, event: { job: 'chit', chit_id: 'c' + n, todo: 'record' }, why: 'Waiting ' + n, tries: n % 3, done_at: null });
  }
  const h0 = await get('/health');
  ok('health: nothing asked = ONE page of 50 with the whole count beside (total 60, page 1, limit 50)', h0.status === 200 && h0.body.waiting.length === 50 && h0.body.total === 60 && h0.body.page === 1 && h0.body.limit === 50, JSON.stringify([h0.status, (h0.body.waiting || []).length, h0.body.total, h0.body.page, h0.body.limit]));
  ok('health: `todo` still counts every open row, not the page (record 60)', h0.body.todo && h0.body.todo.record === 60, JSON.stringify(h0.body.todo));
  const h2 = await get('/health?page=2');
  ok('health: page 2 is the last 10 rows', h2.status === 200 && h2.body.waiting.length === 10 && h2.body.page === 2, JSON.stringify([h2.body.waiting && h2.body.waiting.length, h2.body.page]));
  const hBig = await get('/health?limit=100000');
  ok('health: ?limit= above the maximum is answered at 200 (S47 clamp), all 60 rows, and nothing is cut so no cap note', hBig.status === 200 && hBig.body.limit === 200 && hBig.body.waiting.length === 60 && !hBig.body.capped, JSON.stringify([hBig.body.limit, hBig.body.waiting && hBig.body.waiting.length, hBig.body.capped]));
  const hAll = await readAll('/health', 'waiting', 'limit=25');
  ok('health: a caller that needs every row follows the pages: 60 rows, each once', hAll.rows.length === 60 && distinct(hAll.rows, 'chit_id') === 60, JSON.stringify([hAll.rows.length, distinct(hAll.rows, 'chit_id')]));

  /* ── PG-3 · GET /recurring: 205 templates, the default page is 200 ── */
  for (let n = 1; n <= 205; n++) {
    mem.rows.push({ entity: SHOP, recurring_id: idOf(n), name: 'Rent ' + n, event: { kind: 'expense' }, frequency: 'monthly', next_on: '2026-09-01', anchor_day: 1, end_on: null, auto: false, active: true, last_done_on: null, created_by: null });
  }
  const r0 = await get('/recurring');
  ok('recurring: nothing asked = ONE page of 200, and `more` says another follows', r0.status === 200 && r0.body.recurring.length === 200 && r0.body.more === true && r0.body.next === 2 && r0.body.page === 1 && r0.body.limit === 200, JSON.stringify([r0.status, (r0.body.recurring || []).length, r0.body.more, r0.body.next, r0.body.limit]));
  const r2 = await get('/recurring?page=2');
  ok('recurring: page 2 is the last 5 rows and nothing follows', r2.status === 200 && r2.body.recurring.length === 5 && r2.body.more === false && r2.body.next === null, JSON.stringify([r2.body.recurring && r2.body.recurring.length, r2.body.more, r2.body.next]));
  const rBig = await get('/recurring?limit=100000');
  ok('recurring: ?limit= above the maximum is answered at 500 (all 205 here), nothing more', rBig.status === 200 && rBig.body.limit === 500 && rBig.body.recurring.length === 205 && rBig.body.more === false, JSON.stringify([rBig.body.limit, rBig.body.recurring && rBig.body.recurring.length, rBig.body.more]));
  const rAll = await readAll('/recurring', 'recurring', 'limit=60');
  ok('recurring: a caller that needs every row follows the pages: 205 rows, each once', rAll.rows.length === 205 && distinct(rAll.rows, 'recurring_id') === 205, JSON.stringify([rAll.rows.length, distinct(rAll.rows, 'recurring_id')]));
  const sweepSees = (await R.dueOn(SHOP, '2026-09-01')).length;
  ok('the sweep still reads EVERY template (dueOn asks no page): 205 due', sweepSees === 205, 'saw ' + sweepSees);

  /* ── PG-3 · GET /fx-rates: 505 rates, the default page is 500 ── */
  for (let n = 1; n <= 505; n++) {
    X.T.fxRates.push({ rate_id: n, entity_id: SHOP, rate_date: dayOf(n), from_ccy: 'USD', to_ccy: 'INR', rate: '83.25', source: 'manual', source_ref: null, entered_by: null, created_at: '2026-12-04T00:00:00Z' });
  }
  const f0 = await get('/fx-rates');
  ok('fx-rates: nothing asked = ONE page of 500, newest first, and `more` says another follows', f0.status === 200 && f0.body.rates.length === 500 && f0.body.more === true && f0.body.next === 2 && f0.body.rates[0].date === dayOf(505), JSON.stringify([f0.status, (f0.body.rates || []).length, f0.body.more, f0.body.next]));
  const f2 = await get('/fx-rates?page=2');
  ok('fx-rates: page 2 is the last 5 rows and nothing follows', f2.status === 200 && f2.body.rates.length === 5 && f2.body.more === false && f2.body.rates[0].date === dayOf(5), JSON.stringify([f2.body.rates && f2.body.rates.length, f2.body.more]));
  const fAll = await readAll('/fx-rates', 'rates', 'limit=120');
  ok('fx-rates: a caller that needs every row follows the pages: 505 rates, each once', fAll.rows.length === 505 && distinct(fAll.rows, 'rate_id') === 505, JSON.stringify([fAll.rows.length, distinct(fAll.rows, 'rate_id')]));
  const fSmall = await get('/fx-rates?limit=2&page=3');
  ok('fx-rates: ?limit=2&page=3 is rows 5 and 6 of the newest-first list', fSmall.status === 200 && fSmall.body.rates.length === 2 && fSmall.body.rates[0].date === dayOf(501) && fSmall.body.more === true, JSON.stringify(fSmall.body.rates && fSmall.body.rates.map((x) => x.date)));

  srv.close();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.error(err); process.exitCode = 1; });
