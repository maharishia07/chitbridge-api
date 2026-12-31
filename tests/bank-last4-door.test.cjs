/**
 * bank-last4-door.test.cjs — POST /api/books/bank/last4 (routes/books-bank-last4.js) over lib/bank-last4.js: the last four digits of a bank account's number.
 * HAND  4417 on the shop's bank account: 200 { account_id, last4: '4417', saved: true } and one history row; the same again: saved false, no second row;
 *       9999 with only_if_empty: the kept 4417 stands; five digits: 400 LAST4_INVALID; no sign-in: 401; an unknown account: 404; a ledger that is no bank: 409 (the books' own status for it);
 *       before the database update: 503 and nothing written; a database failure: its own words never reach the caller.
 * Run: node tests/bank-last4-door.test.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
// @guard
'use strict';
const path = require('path'), http = require('http');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = '11111111-1111-4111-8111-111111111111', NONE = '22222222-2222-4222-8222-222222222222';
let WHO = { identity_id: SHOP, identity_type: 'entity', display_name: 'Mayur Bhavan' };
const authStub = Object.assign((req, res, next) => { if (!WHO) return res.status(401).json({ error: 'Sign in first.' }); req.identity = WHO; next(); }, { entityOf: (req) => req.identity.identity_id, requireScope: () => (req, res, next) => next() });
const send = (port, p, body) => new Promise((done) => {
  const data = JSON.stringify(body || {});
  const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => { let raw = ''; res.on('data', (c) => raw += c); res.on('end', () => { let j = {}; try { j = JSON.parse(raw || '{}'); } catch (_) {} done({ status: res.statusCode, body: j, raw }); }); });
  req.end(data);
});
(async () => {
  console.log('\n══ the door that keeps the last four digits ══');
  if (!H.enginesSrc().dir) { console.log('\n   SKIP: ' + H.enginesSrc().why + '\n'); process.exit(1); }
  const X = H.load({ auth: authStub });
  const express = require('express');
  const app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  /* the two statements the write makes, answered from a map; the books' own store (in memory) gives the chart */
  const kept = new Map(), history = [];
  let ready = true, broken = false;
  const handle = { query: async (text, values) => {
    if (broken) throw new Error('relation ledger_account: password=secret');
    if (/^SELECT bank_last4/.test(text)) return { rows: [{ bank_last4: kept.get(values[1]) || null }] };
    if (/^UPDATE ledger_account SET bank_last4/.test(text)) kept.set(values[1], values[2]);
    if (/FROM books_change_log/.test(text)) return { rows: history.map((row) => ({ row_id: row.row_id, new: row.new, grant_id: null })).reverse().slice(0, 1) }; /* the newest row this door wrote, by the owner's side */
    return { rows: [] };
  } };
  const schema = require(path.join(H.API, 'lib', 'schema'));
  schema.hasColumn = async () => ready;
  X.store.logChange = async (db, e, row) => { if (row.field === 'bank_last4') history.push(row); }; /* this door's rows only: switching the books on writes its own */
  const DB = require(path.join(H.API, 'db')), own = DB.withEntity;
  DB.withEntity = async (e, work) => work(handle);
  app.use('/api/books', require(path.join(H.API, 'routes', 'books-bank-last4')));
  DB.withEntity = own;
  const srv = app.listen(0), port = srv.address().port, keep = (body) => send(port, '/api/books/bank/last4', body);
  await send(port, '/api/books/enable', {});
  const chart = await X.store.accounts(X.db, SHOP);
  const bank = chart.find((item) => item.role === 'bank' && !item.is_group), other = chart.find((item) => !item.is_group && item.nature === 'expense');

  const first = await keep({ account_id: bank.account_id, last4: '4417' });
  ok('four digits are kept', first.status === 200 && first.body.saved === true && first.body.last4 === '4417', JSON.stringify([first.status, first.body]));
  ok('the answer keeps the contract: exactly account_id, last4, saved',Object.keys(first.body).sort().join() === 'account_id,last4,saved', Object.keys(first.body).join());
  ok('one history row, old and new', history.length === 1 && history[0].old === null && history[0].new === '4417', JSON.stringify(history));
  const again = await keep({ account_id: bank.account_id, last4: '4417' });
  ok('the same request sent twice (a replay) changes nothing',again.status === 200 && again.body.saved === false && history.length === 1, JSON.stringify(again.body));
  const file = await keep({ account_id: bank.account_id, last4: '9999', only_if_empty: true });
  ok('a value from a file never replaces a kept one', file.body.saved === false && file.body.last4 === '4417', JSON.stringify(file.body));
  const long = await keep({ account_id: bank.account_id, last4: '12345' });
  ok('a longer number is refused in words', long.status === 400 && long.body.code === 'LAST4_INVALID', JSON.stringify([long.status, long.body.code]));
  const unknown = await keep({ account_id: NONE, last4: '1111' });
  ok('an account this shop has not is 404', unknown.status === 404, String(unknown.status));
  const notBank = await keep({ account_id: other.account_id, last4: '1111' });
  ok('a ledger that is not a bank account is refused', notBank.status === 409 &&notBank.body.code === 'NOT_A_BANK_ACCOUNT', JSON.stringify([notBank.status, notBank.body.code]));
  ready = false;
  const early = await keep({ account_id: bank.account_id, last4: '2222' });
  ok('before the database update: 503, nothing written', early.status === 503 && kept.get(bank.account_id) === '4417', String(early.status));
  ready = true; broken = true;
  const failed = await keep({ account_id: bank.account_id, last4: '3333' });
  ok('a failure never carries the database\'s words', failed.status >= 500 && !/secret|relation/.test(failed.raw), failed.raw.slice(0, 200));
  broken = false; WHO = null;
  const nobody = await keep({ account_id: bank.account_id, last4: '4444' });
  ok('without a sign-in: 401, nothing written', nobody.status === 401 && kept.get(bank.account_id) === '4417', String(nobody.status));
  srv.close();
  console.log('\n' + (fail ? '  ✗ ' + fail + ' failed' : '  ✓ ' + pass + ' passed') + ' · ' + (pass + fail) + ' checks\n');
  process.exitCode = fail ? 1 : 0;
})();
