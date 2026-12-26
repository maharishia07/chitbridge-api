#!/usr/bin/env node
// @guard
// @type: unit
/**
 * list-bounded-behind-lib-1133.test.cjs — REQ-1133a: GET /loans and GET /move-in/imports are bounded when nothing is asked, behind a lib the paged-read scan cannot follow; each claim carries the text that proves it.
 * HAND CASES: loans -> default 100, max 500, bounded, no causes; move-in imports -> default 20, max 20, bounded, no causes; each lib file still holds its proof text (undo the paging in the lib and this fails, so the claim cannot outlive it);
 *   a route that is NOT in the map is not called proven (refused as unproven).
 * MIN fail-closed: the proof text is read from the lib at test time, never trusted.
 * MIN refusal-path: an unlisted list behind a lib is refused as unproven.
 * OWNS    the proof of the two lists the register used to count as unproven.
 * CALLED BY scripts/guards.cjs · CI. Pure: no database.
 * FLOW    list-allowance.BOUNDED_BEHIND_A_LIB ──▶ paged-read.factsOf ──▶ { kind: list, unasked: bounded } · the lib file ──▶ its proof text
 * CARD    28-platform-and-operations/api-standard
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { BOUNDED_BEHIND_A_LIB } = require('../lib/list-allowance');
const { factsOf, causesOf } = require('../lib/paged-read');
let pass = 0, fail = 0;
const check = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { fail++; console.log('  FAIL ' + what + '\n      ' + e.message); } };
const facts = (routePath, file) => factsOf({ method: 'GET', file: file || 'routes/books.js', path: routePath, text: 'res.json(await X.y(req));', treeText: 'res.json(await X.y(req));', fileText: '', urlSchema: null, root: path.join(__dirname, '..') });

check('loans: bounded, default 100, max 500, no causes', () => {
  const f = facts('/api/books/loans');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 100, 500, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
});
check('move-in imports: bounded, default 20, max 20, no causes', () => {
  const f = facts('/api/books/move-in/imports');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 20, 20, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
});
check('overview: a fixed-shape summary, bounded at the 12 month bars (lib/books-mis BARS), no causes (3 Dec)', () => {
  const f = facts('/api/books/overview');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 12, 12, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
});
check('cashflow: one row per day of the horizon, 7 unasked and 90 at most (lib/books-cashflow HORIZONS), no causes (3 Dec)', () => {
  const f = facts('/api/books/cashflow');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 7, 90, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
});
check('every claim still holds its proof text in the lib (the claim cannot outlive the paging)', () => {
  for (const [key, claim] of Object.entries(BOUNDED_BEHIND_A_LIB)) {
    const text = fs.readFileSync(path.join(__dirname, '..', claim.file), 'utf8');
    assert.ok(text.includes(claim.proof), key + ': ' + claim.file + ' no longer holds "' + claim.proof + '"');
  }
});
check('dues: one page of parties, 100 unasked and 200 at most (routes/books.js firstPageOf), no causes (FIN paged reads 13 Dec)', () => {
  const f = facts('/api/books/dues');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 100, 200, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
});
check('statement-files: one page of kept files, 50 unasked and 200 at most (lib/bank-statement-page), no causes (FIN paged reads 13 Dec)', () => {
  const f = facts('/api/books/bank/statement-files');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 50, 200, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
});
check('books-actions: one page, 25 unasked and 100 at most (R6, 19 Dec), no causes', () => {
  const f = facts('/api/books-actions', 'routes/books-actions.js');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 25, 100, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
});
check('flags: one page, 50 unasked and 200 at most (R6, 19 Dec), no causes', () => {
  const f = facts('/api/flags', 'routes/flags.js');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 50, 200, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
});
check('books-grants log: one page, 50 unasked and 200 at most (R6, 19 Dec), no causes', () => {
  const f = facts('/api/books-grants/log', 'routes/books-grants.js');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 50, 200, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
});
check('bank rules: one page, 200 unasked and 500 at most (R6, 19 Dec), no causes', () => {
  const f = facts('/api/books/bank/rules');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 200, 500, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
});
check('entities search: one page, 10 unasked and 20 at most (R6, 19 Dec), no causes', () => {
  const f = facts('/api/entities/search', 'routes/entities.js');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 10, 20, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
});
check('till invoice-lease report: one page, 20 unasked and 100 at most (R6, 19 Dec), no causes', () => {
  const f = facts('/api/till/invoice-lease/report', 'routes/till.js');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 20, 100, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
});
check('work list: one page, 50 unasked and 100 at most (R6, 19 Dec), no causes', () => {
  const f = facts('/api/work/list', 'routes/work.js');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 50, 100, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
});
check('books ledger: one keyset page, 500 unasked and 500 at most (lib/books-daybook pageQ), no causes (R6, 23 Dec)', () => {
  const f = facts('/api/books/ledger/:account');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 500, 500, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
});
check('books-grants practice: one page of clients, 200 unasked and 200 at most (lib/books-practice firstPage), no causes (R6, 24 Dec)', () => {
  const f = facts('/api/books-grants/practice', 'routes/books-grants.js');
  assert.deepStrictEqual([f.kind, f.default, f.max, f.unasked], ['list', 200, 200, 'bounded']);
  assert.deepStrictEqual(causesOf(f), []);
  const text = fs.readFileSync(path.join(__dirname, '..', 'lib/books-practice.js'), 'utf8');
  assert.ok(text.includes('firstPageOf(query, PAGE_MAX, PAGE_MAX)'), 'firstPage no longer reads one page of PAGE_MAX');
  assert.ok(text.includes("PAGE_MAX = require('./bounds').LIMIT_MAX"), 'PAGE_MAX is no longer the contract maximum');
  assert.strictEqual(require('../lib/bounds').LIMIT_MAX, 200);
});
check('a route that is NOT in the map is never called proven', () => {
  assert.strictEqual(require('../lib/list-allowance').boundedBehindLib('routes/books.js', '/api/books/not-listed'), null);
});
console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exitCode = 1;
