#!/usr/bin/env node
// @guard
// @type: unit
/**
 * one-pager-no-hand-clamp-1203.test.cjs — REQ-1133a (3 Dec): a list's page size is read through the ONE pager (lib/page-limit limitOf / pageArgs / firstPageOf), never a hand clamp
 * `Math.min(Math.max(parseInt(<limit>…) || N, 1), MAX)` spelled in a lib or a route. The circle's last two (the books-actions queue, the grant look log) moved onto limitOf.
 * HAND CASES: the books-actions queue answers 25 when nothing is asked and 100 at most; the grant look log reads limitOf(limit, 50, 200); no file outside the allow-list hand-clamps a limit.
 * MIN fail-closed: a new hand clamp in lib/ or routes/ fails until it reads the pager (the allow-list may only shrink).
 * OWNS    the "one pager, no second clamp" rule for list sizes.
 * CALLED BY scripts/guards.cjs · CI. Pure: no database.
 * CARD    28-platform-and-operations/page-limit
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
const check = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { fail++; console.log('  FAIL ' + what + '\n      ' + e.message); } };
const HAND_CLAMP = /Math\.min\(\s*Math\.max\(\s*parseInt\([^)]*limit/;
/* known, outside the auditor circle; the list may only shrink */
const ALLOWED = ['lib/page-limit.js', 'lib/private-flag.js'];

check('no lib or route hand-clamps a list size outside the one pager (allow-list may only shrink)', () => {
  const found = [];
  for (const dir of ['lib', 'routes']) {
    for (const name of fs.readdirSync(path.join(ROOT, dir)).filter((file) => file.endsWith('.js'))) {
      const rel = dir + '/' + name;
      if (HAND_CLAMP.test(fs.readFileSync(path.join(ROOT, rel), 'utf8')) && !ALLOWED.includes(rel)) found.push(rel);
    }
  }
  assert.deepStrictEqual(found, [], 'hand clamps outside lib/page-limit: ' + found.join(', '));
});
check('the books-actions queue reads its page size through limitOf: 25 unasked, 100 at most', () => {
  const text = fs.readFileSync(path.join(ROOT, 'lib/books-action-queue.js'), 'utf8');
  assert.ok(/pageLimit\.limitOf\(query\.limit, 25, MAX_PAGE\)/.test(text), 'lib/books-action-queue.js no longer reads limitOf');
  assert.ok(/const MAX_PAGE = 100;/.test(text));
});
check('the grant look log reads its row cap through limitOf(limit, 50, 200)', () => {
  const text = fs.readFileSync(path.join(ROOT, 'lib/books-grant-looks.js'), 'utf8'); /* the looks' own module (the 500-line cap moved it out of books-grant.js) */
  assert.ok(/limitOf\(limit, 50, 200\)/.test(text), 'lib/books-grant-looks.js looksPage() no longer reads limitOf');
});
check('limitOf answers the same sizes the hand clamps did (asked, absent, junk, over the max)', () => {
  const { limitOf } = require('../lib/page-limit');
  assert.deepStrictEqual([limitOf(undefined, 25, 100), limitOf('10', 25, 100), limitOf('x', 25, 100), limitOf('9999', 25, 100)], [25, 10, 25, 100]);
  assert.deepStrictEqual([limitOf(undefined, 50, 200), limitOf('500', 50, 200)], [50, 200]);
});
console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exitCode = 1;
