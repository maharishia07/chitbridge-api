// @guard
// @type: contract
/**
 * api-problem-books-may.test.cjs — API-4 proof for GET /api/books/may (REQ-ACTION-GRANT): every refusal is a Problem body, the success answer holds only its closed keys, and this route's rows of the proof files.
 *
 * OWNS      the proof that each refusal of routes/books-may.js is a Problem (401 signed out, 403 a key, 422 a bad scope, 500 a fault that says nothing of its cause), this route's row of
 *           docs/contracts/api-error-tests.json (the statuses it is tested for: the register's error_tests column) and of docs/contracts/api-hardening-evidence-areas.json (output_allowlist).
 * CALLED BY scripts/guards.cjs · CI. No database, no network: the real routes/books-may.js over a database that fails if touched.
 * FLOW      scenarios (signed out · a key · the owner reads · a bad screen · a fault) → real route over HTTP → body → Problem fields · no leak on a 5xx · statuses → manifest · success → allow-list evidence
 * CARD      28-platform-and-operations/api-standard
 *
 *   node tests/api-problem-books-may.test.cjs            check
 *   node tests/api-problem-books-may.test.cjs --write    rewrite this route's rows of docs/contracts/api-error-tests.json and api-hardening-evidence-areas.json
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const ROUTE = 'GET /api/books/may';
const TESTED_FILE = path.join(root, 'docs', 'contracts', 'api-error-tests.json');
const EVIDENCE_FILE = path.join(root, 'docs', 'contracts', 'api-hardening-evidence-areas.json');
const SECRET = 'select * from books_entry where pw = 1';

const stub = (rel, exports) => { const file = require.resolve(path.join(root, rel)); require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
let dbCalls = 0;
stub('db/index.js', new Proxy({}, { get: (_t, name) => (name === '__esModule' || typeof name === 'symbol' ? undefined : () => { dbCalls++; throw new Error('db touched: ' + String(name)); }) }));
const realAuth = require('../middleware/auth');
let who = { identity: { identity_type: 'entity' }, api_key: null };
let signedOut = false;
stub('middleware/auth.js', Object.assign((req, res, next) => (signedOut ? realAuth(req, res, next) : (Object.assign(req, who), next())), realAuth));

const express = require('express');
const allowlistWorld = require('./lib/allowlist-world.cjs');
const booksMay = require('../lib/books-may');
const contract = require('../lib/books-may-contract');
const router = require('../routes/books-may');
let failed = 0, passed = 0;
const check = (ok, text, detail) => { if (ok) passed++; else { failed++; console.log('  FAIL ' + text + (detail ? ' ' + JSON.stringify(detail).slice(0, 300) : '')); } };

const app = express();
app.use('/api/books', router);
const server = app.listen(0, async () => {
  const base = 'http://127.0.0.1:' + server.address().port + '/api/books/may';
  const recording = {};
  const ask = async (id, query, options) => {
    signedOut = !!(options && options.signedOut);
    who = (options && options.who) || { identity: { identity_type: 'entity' }, api_key: null };
    const res = await fetch(base + query);
    const body = await res.json().catch(() => null);
    recording[id] = { route: ROUTE, status: res.status, body };
    return recording[id];
  };
  const realAnswer = booksMay.answer;
  try {
    await ask('signed-out', '?screen=assets', { signedOut: true });
    await ask('a-key-asks', '?screen=assets', { who: { api_key: 'till-key', identity: null } });
    await ask('owner-reads', '?screen=assets');
    await ask('no-scope', '');
    await ask('unknown-screen', '?screen=nope');
    await ask('unknown-key', '?keys=POST%20/nothing');
    await ask('unknown-query-key', '?screen=assets&extra=1');
    booksMay.answer = () => { throw new Error(SECRET); };
    await ask('fault', '?screen=assets');
    booksMay.answer = realAnswer;
    const problem = (one) => one.body && one.body.type && one.body.title && one.body.status === one.status && one.body.code && one.body.detail;
    check(recording['signed-out'].status === 401, 'a caller who is not signed in is refused 401');
    check(recording['a-key-asks'].status === 403 && recording['a-key-asks'].body.code === 'SIGN_IN_FOR_LEDGER' && problem(recording['a-key-asks']), 'a key is refused 403 SIGN_IN_FOR_LEDGER in the Problem shape');
    ['no-scope', 'unknown-screen', 'unknown-key', 'unknown-query-key'].forEach((id) => check(recording[id].status === 422 && recording[id].body.code === 'INVALID_INPUT' && problem(recording[id]), id + ': 422 INVALID_INPUT in the Problem shape'));
    check(recording.fault.status === 500 && problem(recording.fault) && !JSON.stringify(recording.fault.body).includes('books_entry'), 'a fault is a 500 Problem that says nothing of its cause');
    check(recording['owner-reads'].status === 200 && Object.keys(recording['owner-reads'].body).join() === 'may', 'the owner reading a screen gets only the may map');
    const known = new Set(JSON.parse(fs.readFileSync(path.join(root, 'docs', 'error-codes.json'), 'utf8')).codes.filter((row) => row.shopkeeper !== 'PENDING').map((row) => row.code));
    const seen = [...new Set(Object.values(recording).filter((one) => one.status >= 400 && one.body && one.body.code).map((one) => one.body.code))];
    check(seen.every((code) => known.has(code)), 'every code answered (' + seen.join(' ') + ') is a register row with its sentence written', seen.filter((code) => !known.has(code)));
    const declared = Object.keys(contract.OPERATIONS[ROUTE].responses).map(Number);
    const answered = [...new Set(Object.values(recording).map((one) => one.status))];
    check(answered.every((status) => declared.includes(status) || status === 401), 'no answer is outside the statuses the contract declares (' + declared.join(',') + ')', answered.filter((status) => !declared.includes(status)));
    check(dbCalls === 0, 'the database was not touched (' + dbCalls + ' calls)');
    const proved = allowlistWorld.checkAllowList(recording, { [ROUTE]: contract.OPERATIONS[ROUTE] }, check);
    const covered = { [ROUTE]: [...new Set(Object.values(recording).map((one) => one.status).filter((status) => status >= 400))].sort((a, b) => a - b) };
    const onDisk = JSON.parse(fs.readFileSync(TESTED_FILE, 'utf8'));
    if (process.argv.includes('--write')) {
      onDisk[ROUTE] = covered[ROUTE];
      fs.writeFileSync(TESTED_FILE, JSON.stringify(Object.fromEntries(Object.keys(onDisk).sort().map((route) => [route, onDisk[route]])), null, 1) + '\n');
      allowlistWorld.writeEvidence(EVIDENCE_FILE, (route) => route === ROUTE, proved);
    } else {
      check(JSON.stringify(onDisk[ROUTE]) === JSON.stringify(covered[ROUTE]), 'docs/contracts/api-error-tests.json lists exactly the statuses these scenarios cover for ' + ROUTE, { onDisk: onDisk[ROUTE], covered: covered[ROUTE] });
      check(JSON.stringify(allowlistWorld.evidenceOf(EVIDENCE_FILE, (route) => route === ROUTE)) === JSON.stringify(proved), 'docs/contracts/api-hardening-evidence-areas.json says output_allowlist for this route', { proved });
    }
  } catch (error) {
    failed++;
    console.log('  FAIL the test itself failed: ' + (error && error.stack ? error.stack.split('\n').slice(0, 3).join(' | ') : error));
  } finally {
    booksMay.answer = realAnswer;
    server.close();
  }
  console.log('\n  ' + (passed + failed) + ' checks, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
});
