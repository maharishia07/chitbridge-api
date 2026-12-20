'use strict';
// @guard
/**
 * tests/money-std-1220a.test.cjs — six circle sites left the money-standard count without a figure moving (money-std 1220a, books, api)
 *
 * OWNS      books-manual preview: the "balanced" verdict reads the entry's own currency through sameAmount (equal passes, one unit apart or NO currency is not balanced, never thrown) ·
 *           the scan itself: books-manual, books-cashflow-series, books-grant, books-store, books-period hold no STD-FIX hit, and the walk-in bill-ref list in books-hooks is none
 * CALLED BY CI (the api test run)
 * CARD      14-accounting/README
 * UNIT      lib/books-manual.js · lib/books-cashflow-series.js · lib/books-grant.js · lib/books-store.js · lib/books-period.js · lib/books-hooks.js
 * MIN unit-per-rule
 * MIN two-direction
 * MIN fail-closed
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { scanJs } = require('../tools/money-std-report.cjs');
const { sameAmount } = require('../lib/books-same-amount');
let checks = 0;
const check = (what, fn) => { fn(); checks++; console.log('   ok   ' + what); };
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const fixHits = (file) => scanJs(read(file)).hits.filter((hit) => hit.std === 'STD-FIX');

check('balanced: equal debit and credit in the entry currency is balanced', () => assert.strictEqual(sameAmount(11800, 11800, 'AUD'), true));
check('balanced: one minor unit apart is not balanced', () => assert.strictEqual(sameAmount(11800, 11801, 'AUD'), false));
check('balanced: no currency on the entry is not comparable (CUR-1 D0), never thrown', () => assert.strictEqual(sameAmount(11800, 11800, undefined), false));
check('books-manual reads the verdict through sameAmount with the composed entry currency', () => assert.ok(/sameAmount\(out\.totals\.dr_minor, out\.totals\.cr_minor, composed\.posted\.currency\)/.test(read('lib/books-manual.js'))));

for (const file of ['lib/books-manual.js', 'lib/books-cashflow-series.js', 'lib/books-grant.js', 'lib/books-store.js', 'lib/books-period.js']) {
  check(file + ' holds no STD-FIX hit', () => assert.deepStrictEqual(fixHits(file).map((hit) => hit.line + ' ' + hit.text.slice(0, 80)), []));
}
check('books-hooks: the walk-in bill-ref list is no STD-FIX hit', () => assert.deepStrictEqual(fixHits('lib/books-hooks.js').filter((hit) => /walkin-late/.test(hit.text)), []));
check('books-store: the to-do total is still the three buckets added', () => assert.ok(/out\.total = out\.accept \+ out\.add_supplier \+ out\.record;/.test(read('lib/books-store.js'))));

console.log(checks + ' checks');
