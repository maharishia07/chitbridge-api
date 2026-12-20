'use strict';
// @guard
/**
 * tests/money-std-1220e.test.cjs — payment advice "on account" reads its difference through diffMinor, no whole figure moves (money-std5, books, api)
 *
 * OWNS      old-versus-new on random whole-minor cases (AUD, JPY, KWD, INR, odd cents, part payments, over-payments): the on-account figure is EXACTLY the old subtraction ·
 *           the intended changes pinned (an absent amount was NaN, now 0 less applied; a fraction or text now refuses MONEY_AMOUNT_INVALID) · no currency already refused one line earlier (sumMinor) ·
 *           the sum-ok notes sit on the counts, dates and rates they name
 * CALLED BY CI (the api test run)
 * CARD      14-accounting/README
 * UNIT      lib/books-payment-advice.js · lib/books-money-ops.js
 * MIN unit-per-rule
 * MIN two-direction
 * MIN fail-closed
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const moneyOps = require('../lib/books-money-ops');
const { scanJs } = require('../tools/money-std-report.cjs');
let checks = 0;
const check = (what, fn) => { fn(); checks++; console.log('   ok   ' + what); };
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const oldOf = (amount, applied) => Math.max(0, Number(amount - applied));
const newOf = (amount, applied, currency) => Math.max(0, Number(moneyOps.diffMinor(amount, applied, currency)));

let seed = 20261220;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
for (const currency of ['AUD', 'JPY', 'KWD', 'INR']) {
  check(currency + ': 500 random whole-minor cases (odd cents, part and over payments, bigint text) are EXACTLY the old figure', () => {
    for (let i = 0; i < 500; i++) {
      const amount = Math.floor(rnd() * 5000000) + (i % 7), applied = Math.floor(rnd() * amount * 1.3) + (i % 3);
      const given = i % 5 === 0 ? String(amount) : amount;
      assert.strictEqual(newOf(given, applied, currency), oldOf(given, applied), currency + ' ' + amount + ' - ' + applied);
    }
  });
}
check('part payment 333 of 1000 and an over-payment both match', () => {
  assert.strictEqual(newOf(1000, 333, 'AUD'), 667);
  assert.strictEqual(newOf(1000, 1500, 'AUD'), 0);
});
check('a blank amount (null) is 0 less applied, as before', () => assert.strictEqual(newOf(null, 100, 'AUD'), oldOf(null, 100)));
check('an absent amount was NaN, now reads as a blank: 0 (intended change, no whole figure moves)', () => {
  assert.ok(Number.isNaN(oldOf(undefined, 100)));
  assert.strictEqual(newOf(undefined, 100, 'AUD'), 0);
});
check('a fraction or text now refuses MONEY_AMOUNT_INVALID (a bigint column never holds one)', () => {
  for (const bad of [12.5, 1.5, 'abc', '12.5']) assert.throws(() => newOf(bad, 100, 'AUD'), (e) => e.code === 'MONEY_AMOUNT_INVALID');
});
check('no currency: refused already one line earlier by sumMinor, so the swap adds no new refusal', () => {
  assert.throws(() => moneyOps.sumMinor([], null, (item) => item.amount_minor), (e) => e.code === 'MONEY_CURRENCY_MISSING');
  assert.ok(/moneyOps\.sumMinor\(settled, currency/.test(read('lib/books-payment-advice.js')));
});
check('the file reads the difference through diffMinor', () => assert.ok(/moneyOps\.diffMinor\(payment\.amount_minor, applied, currency\)/.test(read('lib/books-payment-advice.js'))));
check('payment advice on-account line holds no bare subtraction hit', () => assert.deepStrictEqual(scanJs(read('lib/books-payment-advice.js')).hits.filter((h) => h.std === 'STD-FIX' && /on_account =/.test(h.text)), []));

for (const [file, word] of [['lib/books-bill-bands.js', 'due-date'], ['lib/books-reconcile.js', 'pool connection'], ['lib/books-needs.js', 'evidence gaps'], ['lib/books-todo.js', 'evidence gaps'], ['lib/books-party-bills.js', 'display order'], ['lib/books-opening.js', 'bill-date'], ['lib/books-cashflow-return.js', 'zero-or-more'], ['lib/books-engines.js', 'interest rate']]) {
  check(file + ' carries its sum-ok note (' + word + ')', () => assert.ok(new RegExp('sum-ok: [^*]*' + word).test(read(file))));
}
console.log(checks + ' checks');
