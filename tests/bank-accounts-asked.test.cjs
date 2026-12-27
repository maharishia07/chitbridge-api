/**
 * bank-accounts-asked.test.cjs — the Bank page's statement list answers for EVERY bank account asked, not only the first 60.
 * Found 27 Dec 2026: a business with 79 bank accounts saw 59 on its Bank page and a total that left the rest out, without a word.
 * HAND  79 codes asked (one bank group holds about that many): 79 reach the reader, and the route answers 200.
 * Run: node tests/bank-accounts-asked.test.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
// @guard
'use strict';
const path = require('path'), http = require('http');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = '11111111-1111-4111-8111-111111111111';
const authStub = Object.assign((req, res, next) => { req.identity = { identity_id: SHOP, identity_type: 'entity', display_name: 'Mayur Bhavan' }; next(); }, { entityOf: (req) => req.identity.identity_id, requireScope: () => (req, res, next) => next() });
const call = (port, p, method) => new Promise((done) => { http.request({ host: '127.0.0.1', port, path: p, method: method || 'GET' }, (res) => { let raw = ''; res.on('data', (c) => raw += c); res.on('end', () => { let j = {}; try { j = JSON.parse(raw || '{}'); } catch (_) {} done({ status: res.statusCode, body: j }); }); }).end(); });
(async () => {
  console.log('\n══ the statement list answers for every bank account asked ══');
  if (!H.enginesSrc().dir) { console.log('\n   SKIP: ' + H.enginesSrc().why + '\n'); process.exit(1); }
  const X = H.load({ auth: authStub });
  const BSF = require(path.join(H.API, 'lib', 'bank-statement-file')), PAGE = require(path.join(H.API, 'lib', 'bank-statement-page'));
  let seen = null;
  const BL = require(path.join(H.API, 'lib', 'bank-rec-log'));
  PAGE.list = async (handle, entity, asked) => { seen = asked.accounts; return { months: [], accounts: [], cells: [], files: [], older: 0 }; };
  BSF.withStarts = async (handle, entity, accounts) => accounts;
  BL.accountIn = (chart, key) => ({ account_id: key, code: key, name: 'Account ' + key });
  BL.unexplained = async () => [];
  const express = require('express');
  const app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0), port = srv.address().port;
  await call(port, '/api/books/enable', 'POST');
  const codes = Array.from({ length: 79 }, (_, at) => String(1501 + at));
  const reply = await call(port, '/api/books/bank/statement-files?accounts=' + codes.join(','));
  ok('the route answers 200', reply.status === 200, JSON.stringify([reply.status, reply.body.code, reply.body.message]));
  ok('all 79 accounts asked reach the reader', Array.isArray(seen) && seen.length === 79, 'reached: ' + (Array.isArray(seen) ? seen.length : JSON.stringify(seen)));
  srv.close();
  console.log('\n' + (fail ? '  ✗ ' + fail + ' failed' : '  ✓ ' + pass + ' passed') + ' · ' + (pass + fail) + ' checks\n');
  process.exitCode = fail ? 1 : 0;
})();
