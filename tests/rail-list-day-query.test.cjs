#!/usr/bin/env node
// @guard
// @type: contract
/**
 * rail-list-day-query.test.cjs — RAIL-135 / API-17 (30 Nov hunt, sit-grund): GET /api/chits/inbox, /sent and /folder answer 400 VALIDATION_FAILED when ?date_from or
 * ?date_to is not one real day (7, -1, abc, 2026-02-30, a value given twice), never a 500 from the ::timestamptz / ::date cast. Empty is "not asked".
 *
 * OWNS      the proof that the three chit lists run the ONE day check (middleware/validate queryDay) before any read; the stand-in db refuses a bad day with Postgres's words (22007).
 * CALLED BY CI (@guard enrolment). No database, no network: the real router over a stand-in sign-in and db.
 * FLOW      stub db + auth → real routes/chits.js on an express app → request over http → status · code · content type · no driver text · queries asked
 * CARD      01-rail-core-the-chit/chits-routes
 *
 * MIN 3 checks
 */
'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';

const ROOT = path.join(__dirname, '..');
const SHOP = '11111111-1111-4111-8111-111111111111';
const queries = [];
/* like Postgres: a day parameter that is not a date is refused with its own words (22007); every other read is an empty list */
const run = async (sql, params) => {
  queries.push(sql);
  if ((params || []).some((p) => ['7', '-1', 'abc', '2026-02-30'].includes(p))) throw Object.assign(new Error('invalid input syntax for type timestamp'), { code: '22007' });
  return { rows: [{ count: '0', total: '0' }] }; /* the count reads row 0; the list reads it as one blank row, which the mappers pass */
};
const stubDb = { query: run };
const dbPath = require.resolve(path.join(ROOT, 'db'));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: run, withEntity: async (id, fn) => fn(stubDb), onEntity: async (id, db, fn) => (typeof db === 'function' ? db(stubDb) : fn(stubDb)), pool: {} } };
const authPath = require.resolve(path.join(ROOT, 'middleware', 'auth'));
const stubAuth = (req, res, next) => {
  req.identity = { identity_id: SHOP, identity_type: 'entity' };
  next();
};
stubAuth.entityOf = (req) => req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: stubAuth };

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.id = 'req-test';
  next();
});
app.use('/api/chits', require(path.join(ROOT, 'routes', 'chits.js')));

let failed = 0;
let total = 0;
const check = (ok, label) => {
  total++;
  if (!ok) failed++;
  console.log((ok ? 'ok   ' : 'FAIL ') + label);
};
const ask = (server, url) =>
  new Promise((resolve) => {
    http.get({ port: server.address().port, path: url }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', text, body: (() => { try { return JSON.parse(text); } catch (e) { return {}; } })() }));
    });
  });

(async () => {
  const server = app.listen(0);
  const bases = ['/api/chits/inbox', '/api/chits/sent', '/api/chits/folder'];
  const bad = ['date_to=7', 'date_from=7', 'date_to=-1', 'date_to=abc', 'date_to=2026-02-30', 'date_from=2026-10-01&date_from=2026-10-02', 'date_to=2026-10-01&date_to=2026-10-02'];
  for (const base of bases) {
    for (const q of bad) {
      queries.length = 0;
      const a = await ask(server, base + '?' + q);
      const label = base + '?' + q;
      check(a.status === 400, label + ' → 400 (got ' + a.status + ')');
      check(a.body.code === 'VALIDATION_FAILED', label + ' → code VALIDATION_FAILED (got ' + a.body.code + ')');
      check(/problem\+json/.test(a.type), label + ' → application/problem+json');
      check(!/invalid input syntax|22007/i.test(a.text), label + ' → no driver text');
      check(queries.length === 0, label + ' → the database was never asked');
    }
    for (const q of ['date_from=&date_to=', 'date_from=2026-10-01&date_to=2026-10-31', 'date_to=2026-10-01T10:00:00Z']) {
      const ok = await ask(server, base + '?' + q);
      check(ok.status === 200, base + '?' + q + ' → 200 (got ' + ok.status + ')');
    }
  }
  server.close();
  console.log(total + ' checks' + (failed ? ', ' + failed + ' FAILED' : ''));
  process.exitCode = failed ? 1 : 0;
})();
