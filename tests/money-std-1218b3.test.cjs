'use strict';
// @guard
/**
 * tests/money-std-1218b3.test.cjs — money-std batch 3: the Suspense balance tie, the control-account difference and the GST earlier-than-the-period leftover go through the books' money door
 *
 * OWNS      the pin that these four figures are worked by books-money-ops (diffMinor / isZeroMinor / signMinor), never by a bare operator: lib/books-suspense.js (itemOf cleared, itemsAsAt balanced) · lib/books-dues.js (controlOf tb and differs) · lib/books-cashflow.js (gstLine leftOver)
 * CALLED BY CI (the api test run); fails if a bare operator comes back on those lines
 * CARD      14-accounting/README
 * UNIT      lib/books-suspense.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');
let checks = 0;
const check = (what, fn) => { fn(); checks++; console.log('   ok   ' + what); };
const lib = (name) => fs.readFileSync(path.join(__dirname, '..', 'lib', name), 'utf8');

const suspense = lib('books-suspense.js');
check('suspense: the cleared amount takes the open part off through diffMinor', () => assert.match(suspense, /MoneyOps\.diffMinor\(Math\.abs\(signed\), Math\.abs\(netMinor\), currency\)/));
check('suspense: the balance tie compares two carried totals through diffMinor + isZeroMinor', () => assert.match(suspense, /balanced: MoneyOps\.isZeroMinor\(MoneyOps\.diffMinor\(balance, out\.total_minor, currency\)\)/));
const dues = lib('books-dues.js');
check('dues: the trial-balance side and the list-less-ledger difference go through diffMinor with the shop currency', () => {
  assert.match(dues, /tbMinor = MoneyOps\.diffMinor\(row\.debit_minor, row\.credit_minor, ctx\.currency\)/);
  assert.match(dues, /differs_minor: MoneyOps\.diffMinor\(listMinor, tbMinor, ctx\.currency\)/);
});
const cash = lib('books-cashflow.js');
check('cashflow: the tax owed from before the return period is one diffMinor, tested with signMinor', () => {
  assert.match(cash, /const leftOver = moneyOps\.diffMinor\(owed, payable, currency\)/);
  assert.match(cash, /moneyOps\.signMinor\(leftOver\) > 0/);
});

/* behaviour, hand-worked: a park of 100.00 cleared by 40.00 leaves 60.00 open; a junk figure refuses (MONEY_AMOUNT_INVALID), never reads as NaN */
const Ops = require('../lib/books-money-ops');
check('hand-worked: 10000 less 4000 is 6000 open (the cleared part)', () => assert.strictEqual(Ops.diffMinor(Math.abs(-10000), Math.abs(4000), 'AUD'), 6000));
check('a figure that is not a number refuses with its code', () => assert.throws(() => Ops.diffMinor('abc', 1, 'AUD'), (error) => error.code === 'MONEY_AMOUNT_INVALID'));
console.log('\n  ✓ ' + checks + ' passed · ' + checks + ' checks');
