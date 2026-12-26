'use strict';
/** SPD-68: a books read the database stopped at its time limit says to try again (503 STATEMENT_TIMEOUT), not "something went wrong"; any other unknown error still says nothing of its cause.
 *  MIN unit-per-rule · refusal-path */
// @guard
const assert = require('node:assert');
const { refusalOf } = require('../lib/books-contract.js');

let failed = 0;
const check = (name, run) => { try { run(); console.log('  ok    ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + ' :: ' + error.message.split('\n')[0]); } };
const req = { id: 'r1', path: '/trial-balance' };

check('the time limit answers 503 STATEMENT_TIMEOUT with the sentence to try again', () => {
  const out = refusalOf(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }), req);
  assert.strictEqual(out.status, 503);
  assert.strictEqual(out.code, 'STATEMENT_TIMEOUT');
  assert.match(out.detail, /Try again/);
});
check('an unknown error is still a plain 500', () => {
  const out = refusalOf(new Error('something inside'), req);
  assert.strictEqual(out.status, 500);
  assert.doesNotMatch(JSON.stringify(out), /something inside/);
});
console.log(failed ? failed + ' failed' : 'all passed');
process.exitCode = failed ? 1 : 0;
