#!/usr/bin/env node
// @type: contract
// @guard
/**
 * error-raise-proof.test.cjs — the codes no request can reach from outside, each raised by its own function and answered as a Problem (lane error-capture-1217, 18 Dec 2026).
 *
 * OWNS      the proof for the circle codes marked api-only whose only door is internal: the function that raises the code is called with the input that raises it, the thrown error goes
 *           through the same mapper its route uses, and the body that would be logged carries the code in the one error shape. Hand figures: none (no money moves).
 * CALLED BY scripts/guards.cjs · CI. No database, no network, no sign-in: the real modules lib/books-store.js, lib/books-debit-check.js and lib/list-controls.js with the real lib/problem.js.
 * FLOW      input that raises → the module's own throw → refusalOf (books routes) or fromError (the rest) → problem body → code, status and request_id present
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { problem, fromError } = require(path.join(ROOT, 'lib', 'problem.js'));
const { refusalOf } = require(path.join(ROOT, 'lib', 'books-contract.js'));
const register = require(path.join(ROOT, 'docs', 'error-codes.json'));

let pass = 0;
let fail = 0;
const ok = (name, cond, why) => {
  if (cond) pass++;
  else {
    fail++;
    console.log('   FAIL ' + name + (why ? '\n          ' + why : ''));
    process.exitCode = 1;
  }
};
/** the least of a response that problem() writes to */
const fakeRes = () => {
  const res = { locals: {}, headers: {}, statusCode: 200, body: null };
  res.set = res.setHeader = (key, value) => ((res.headers[String(key).toLowerCase()] = value), res);
  res.getHeader = (key) => res.headers[String(key).toLowerCase()];
  res.status = (code) => ((res.statusCode = code), res);
  res.type = res.contentType = () => res;
  res.json = (body) => ((res.body = body), res);
  res.send = (body) => ((res.body = typeof body === 'string' ? JSON.parse(body) : body), res);
  res.end = () => res;
  return res;
};
const REQ = { id: 'raise-proof', headers: {}, path: '/x', method: 'GET', originalUrl: '/x', query: {}, params: {}, body: {} };
/** raise (a function that throws), map it with the mapper its route uses, answer → { thrown, status, body } */
async function answerOf(raise, mapper) {
  let thrown = null;
  try {
    await raise();
  } catch (error) {
    thrown = error;
  }
  if (!thrown) return { thrown: false };
  const res = fakeRes();
  if (mapper === 'books') problem(REQ, res, refusalOf(thrown, REQ));
  else if (mapper === 'words') problem(REQ, res, { status: thrown.status, code: thrown.code, detail: thrown.words }); /* routes/books-grants.js answer() */
  else fromError(REQ, res, thrown);
  return { thrown: true, status: res.statusCode, body: res.body };
}
const PROOFS = [
  ['NO_MONEY', 'books', () => require(path.join(ROOT, 'lib', 'books-store.js')).saveSetting({}, 'e', {})], /* a ledger with no stated money or year: lib/books-store.js saveSetting */
  ['DEBIT_NOTE_NO_TOTAL', 'books', () => require(path.join(ROOT, 'lib', 'books-debit-check.js')).holds('e', { against_ref: 'x', total_minor: NaN })], /* a debit note with no total: lib/books-debit-check.js holds */
  ['TOO_MANY_TO_SELECT', 'books', () => require(path.join(ROOT, 'lib', 'list-controls.js')).idsOf('x', new Array(5001).fill({ id: 1 }))], /* more ids than ID_LIST_MAX: lib/list-controls.js idsOf */
  ['BOOKS_RULE_MISSING', 'books', () => require(path.join(ROOT, 'lib', 'books-overpay.js')).overpayOf({ returns: { overpay: [{ from: '2030-01-01', value: 'allow' }] } }, '2026-12-01', require(path.join(ROOT, 'lib', 'books-period.js')).refuse)], /* no overpay rule on the payment's day: lib/books-overpay.js overpayOf */
  ['INTERNAL', 'rest', () => { throw new Error('boom'); }], /* any failure no route names: the 500 INTERNAL answer carries no message (S8): lib/problem.js fromError */
  ['BOOKS_NOT_ON', 'books', () => require(path.join(ROOT, 'lib', 'books-pack-pin.js')).restamp({}, 'e', { enabled: false }, {})], /* a restamp on a shop whose books are off: lib/books-pack-pin.js requireRestampReady */
  ['CREDIT_CLAIMS_TOO_MANY', 'books', () => require(path.join(ROOT, 'lib', 'books-credit-waits.js')).recordClose({}, 'e', 'u', 'src', '2026-07', { entries: new Array(5001).fill(0).map((_, at) => ({ id: at, claimed_in: '2026-07', state: 'claimed' })) })], /* a close that claims more than MAX_CLAIMED purchases: lib/books-credit-waits.js record */
  ['BOOKS_GRANT_PRESET_INVALID', 'words', () => require(path.join(ROOT, 'lib', 'books-grant.js')).give('g', 'b', { grantee: 'x', preset: 'zz' })] /* a preset that is neither auditor nor adviser: lib/books-grant.js give */
];

(async () => {
  for (const [code, mapper, raise] of PROOFS) {
    const out = await answerOf(raise, mapper);
    ok(code + ' is raised by its own function', out.thrown === true);
    ok(code + ' is answered under its own code in the one error shape', !!out.body && out.body.code === code && !!out.body.request_id && !!out.body.type, JSON.stringify(out.body || {}).slice(0, 200));
    ok(code + ' is a registered code', register.codes.some((row) => row.code === code));
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(process.exitCode || 0);
})();
