// @guard
'use strict';
/**
 * tests/movein-not-loaded-1219.test.cjs — A MOVE-IN FILE THAT DID NOT LOAD SAYS SO, AND AN IMPORT PLANS ONLY THE CONTACTS IT TOUCHED (lane movein-import-p1-1219; PM/verify/BOOKS-RERUN-2026-12-19.md P1).
 *   A  a statement timeout (57014) at the import is 503 MOVE_IN_NOT_LOADED with the register's words (books incomplete), no driver text; a deadlock and a lost connection too
 *   B  an unknown fault stays the logged 500 INTERNAL (a bug is not dressed as a retry); a refusal on purpose keeps its own status and code (refusal path, fail-closed)
 *   C  the import route's catch reads the helper; the code is in the register
 *   D  worldOf with a contact list asks the database for those contacts only; no list = the whole book (null); an empty list reads nothing; a non-uuid id is dropped
 *   E  applyAssumed plans only ctx.touchedParties; an import that touched none reads nothing
 * It goes red when: the route answers refusalOf directly (C) · the code is dropped from the register (A) · worldOf ignores its list (D) · applyAssumed stops passing the list (E).
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const { importFailure, CODE } = require('../lib/move-in-not-loaded');
const registry = require('../docs/error-codes.json');
const assumed = require('../lib/move-in-assumed-links');
let n = 0;
const ok = (cond, what) => { assert.ok(cond, what); n++; };
const req = { id: 'rq-test', path: '/api/books/move-in/import' };

for (const raised of [Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }), Object.assign(new Error('x'), { code: '40P01' }), Object.assign(new Error('x'), { code: '08006' })]) {
  const spec = importFailure(raised, req);
  ok(spec.status === 503 && spec.code === CODE, 'A: ' + raised.code + ' is 503 ' + CODE + ' got ' + spec.status + ' ' + spec.code);
  ok(/books are incomplete/.test(spec.detail) && !/statement|canceling|57014/i.test(JSON.stringify(spec)), 'A: the words say incomplete, no driver text');
}
ok(registry.codes.some((row) => row.code === CODE && String(row.status) === '503'), 'A: registered');

const bug = importFailure(new TypeError('x is not a function'), req);
ok(bug.status === 500 && bug.code === 'INTERNAL', 'B: a bug stays 500 INTERNAL, got ' + bug.status + ' ' + bug.code);
const locked = importFailure(Object.assign(new Error('That month is locked.'), { code: 'PERIOD_LOCKED' }), req);
ok(locked.status === 409 && locked.code === 'PERIOD_LOCKED', 'B: a refusal keeps its code');

const route = fs.readFileSync(path.join(root, 'routes', 'books.js'), 'utf8');
const at = route.indexOf("router.post('/move-in/import'");
ok(/importFailure\(failure, req\)/.test(route.slice(at, at + 2000)), 'C: the import route catch reads importFailure');

(async () => {
  const calls = [];
  const handle = { query: async (sql, args) => { calls.push({ sql, args }); return { rows: [] }; } };
  const chart = [{ role: 'debtors', account_id: 'acc-1' }];
  const A = '11111111-1111-1111-1111-111111111111', B = '22222222-2222-2222-2222-222222222222';
  await assumed.worldOf(handle, 'ent', chart, 'AUD', [A, 'not-a-uuid', B]);
  ok(calls.length === 2, 'D: two reads');
  ok(JSON.stringify(calls[0].args[1]) === JSON.stringify([A, B]) && JSON.stringify(calls[1].args[3]) === JSON.stringify([A, B]), 'D: the non-uuid is dropped, the two contacts kept, in both reads');
  calls.length = 0;
  await assumed.worldOf(handle, 'ent', chart, 'AUD');
  ok(calls.length === 2 && calls[0].args[1] === null && calls[1].args[3] === null, 'D: no list = the whole book');
  calls.length = 0;
  await assumed.worldOf(handle, 'ent', chart, 'AUD', []);
  ok(calls.length === 0, 'D: an empty list reads nothing');

  const basis = require('../lib/books-return-tax-basis');
  const real = basis.isCashNow;
  basis.isCashNow = async () => true;
  try {
    calls.length = 0;
    await assumed.applyAssumed(handle, 'ent', { world: { chart }, currency: 'AUD', touchedParties: new Set([A]) }, { rows: [], notes: [] });
    ok(calls.length === 2 && JSON.stringify(calls[0].args[1]) === JSON.stringify([A]), 'E: only the touched contact is read');
    calls.length = 0;
    await assumed.applyAssumed(handle, 'ent', { world: { chart }, currency: 'AUD', touchedParties: new Set() }, { rows: [], notes: [] });
    ok(calls.length === 0, 'E: nothing touched, nothing read');
  } finally { basis.isCashNow = real; }
  console.log(n + ' passed, 0 failed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
