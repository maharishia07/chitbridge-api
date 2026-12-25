'use strict';
// @guard
/**
 * tests/tomajor-adopt-1220.test.cjs — books-cashflow fromMinor now reads the engine's money.toMajor (engines v1.163.0), and no figure moved
 *
 * OWNS      the old-vs-new proof: the old hand conversion (money.round of minor / 10^decimals) against fromMinor, exact equality (===), on random whole minors
 *           in AUD JPY KWD INR BHD USD (odd cents, negatives, string minors, null) up to 1e13 minor, plus the tolerant branch (no currency, a non-whole minor) unchanged
 * CALLED BY CI (the api test run)
 * CARD      14-accounting/README
 * UNIT      lib/books-cashflow.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 * RANGE     equal up to 2e14 minor; above ~1e15 the old toPrecision(15) dropped a digit and toMajor is the exact one (a stated, intended difference)
 */
const assert = require('assert');
const money = require('../lib/money');
const { fromMinor, toMinor } = require('../lib/books-cashflow');
let checks = 0;
const check = (what, fn) => { fn(); checks++; console.log('   ok   ' + what); };
/* the OLD books-cashflow.fromMinor, frozen here as the reference */
const oldFromMinor = (minor, currency) => money.round(Number(minor) / Math.pow(10, money.decimals(currency)), currency);
let seed = 20261220;
const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const sameFigure = (a, b) => a === b || (Number.isNaN(a) && Number.isNaN(b));

for (const currency of ['AUD', 'JPY', 'KWD', 'INR', 'BHD', 'USD']) {
  check(currency + ': 20000 random whole minors (positive, negative, odd cents) equal the old figure exactly', () => {
    for (let i = 0; i < 20000; i++) {
      const minor = Math.round((rand() - 0.5) * Math.pow(10, 1 + Math.floor(rand() * 13)));
      assert.ok(sameFigure(fromMinor(minor, currency), oldFromMinor(minor, currency)), currency + ' ' + minor);
    }
  });
}
check('hand cases: 1234 INR 12.34 · 1234 JPY 1234 · 528 KWD 0.528 · -5 AUD -0.05 · 1 AUD 0.01', () => {
  assert.strictEqual(fromMinor(1234, 'INR'), 12.34);
  assert.strictEqual(fromMinor(1234, 'JPY'), 1234);
  assert.strictEqual(fromMinor(528, 'KWD'), 0.528);
  assert.strictEqual(fromMinor(-5, 'AUD'), -0.05);
  assert.strictEqual(fromMinor(1, 'AUD'), 0.01);
});
check('a pg bigint string reads as its number: "1234" AUD = old', () => assert.strictEqual(fromMinor('1234', 'AUD'), oldFromMinor('1234', 'AUD')));
check('lowercase and spaced currency read as before', () => assert.strictEqual(fromMinor(1234, ' aud '), oldFromMinor(1234, ' aud ')));
check('zero stays zero', () => assert.strictEqual(fromMinor(-0, 'AUD'), 0));
check('TOLERANT branch kept: no currency reads 2 decimals; null minor reads 0; a non-whole minor is rounded, all as before', () => {
  for (const [minor, currency] of [[1234, null], [1234, undefined], [1234, ''], [1234.5, 'AUD'], [-1234.5, 'AUD'], [null, 'AUD'], [1234.4, 'JPY']]) {
    assert.ok(sameFigure(fromMinor(minor, currency), oldFromMinor(minor, currency)), String(minor) + ' ' + String(currency));
  }
  assert.ok(Number.isNaN(fromMinor(undefined, 'AUD')) && Number.isNaN(oldFromMinor(undefined, 'AUD')));
});
check('XXX (no currency) is refused in words by both functions, on today\'s engine and the next (CUR-10)', () => {
  const refused = (e) => e.code === 'MONEY_CURRENCY_UNKNOWN' && e.status === 422 && /XXX/.test(e.message) && /currency/.test(e.message);
  for (const code of ['XXX', ' xxx ']) {
    assert.throws(() => fromMinor(1234, code), refused);
    assert.throws(() => fromMinor(1234.5, code), refused);
    assert.throws(() => toMinor(12.34, code), refused);
  }
});
check('an unlisted currency still refuses (MONEY_CURRENCY_UNKNOWN), as the old one did', () => {
  assert.throws(() => oldFromMinor(1234, 'ZZZ'), (e) => e.code === 'MONEY_CURRENCY_UNKNOWN');
  assert.throws(() => fromMinor(1234, 'ZZZ'), (e) => e.code === 'MONEY_CURRENCY_UNKNOWN');
});
check('the engine function is the path for a known currency (fails if fromMinor stops calling money.toMajor)', () => {
  const real = money.toMajor; let called = 0;
  money.toMajor = (m, c) => { called++; return real(m, c); };
  try { fromMinor(1234, 'AUD'); } finally { money.toMajor = real; }
  assert.strictEqual(called, 1);
});
console.log('tomajor-adopt-1220: ' + checks + ' checks passed');
