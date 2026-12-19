'use strict';
// @guard
/**
 * tests/money-std-1219c.test.cjs — the below-zero test of the cash walk reads each balance's sign through the books' money door (money-std 1219c, finance, api)
 *
 * OWNS      books-cash-negative belowZeroOf (first day below zero, lowest balance and its day; the compare is signMinor, the lowest-compare is signMinor of diffMinor)
 * CALLED BY CI (the api test run)
 * CARD      16-finance/README
 * UNIT      lib/books-cash-negative.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
const assert = require('assert');
let checks = 0;
const check = (what, fn) => { fn(); checks++; console.log('   ok   ' + what); };
const { belowZeroOf } = require('../lib/books-cash-negative');
const day = (date, dr, cr) => ({ date, dr_minor: dr, cr_minor: cr });

check('opening 1000, out 1500 on the 2nd (-500), out 700 on the 3rd (-1200), in 2000 on the 4th (+800): first below zero the 2nd, lowest -1200 on the 3rd, closing 800', () => {
  const out = belowZeroOf(1000, [day('2026-12-02', 0, 1500), day('2026-12-03', 0, 700), day('2026-12-04', 2000, 0)], null, 'AUD');
  assert.deepStrictEqual(out, { date: '2026-12-02', carried: false, balance_minor: -500, lowest_minor: -1200, lowest_date: '2026-12-03', closing_minor: 800 });
});
check('a balance that never goes below zero answers null; exactly zero is not below', () => {
  assert.strictEqual(belowZeroOf(1000, [day('2026-12-02', 0, 1000)], null, 'AUD'), null);
});
check('already below zero when the year began: first day is the year start, carried', () => {
  const out = belowZeroOf(-300, [day('2026-12-02', 100, 0)], '2026-07-01', 'AUD');
  assert.strictEqual(out.date, '2026-07-01'); assert.strictEqual(out.carried, true); assert.strictEqual(out.lowest_minor, -300); assert.strictEqual(out.closing_minor, -200);
});
check('a balance that is not a whole number refuses (never guessed)', () => {
  assert.throws(() => belowZeroOf(1.5, [], null, 'AUD'), (e) => e.code === 'MONEY_AMOUNT_INVALID');
});
console.log('\nmoney-std-1219c: ' + checks + ' checks passed');
