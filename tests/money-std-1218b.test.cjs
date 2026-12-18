'use strict';
// @guard
/**
 * tests/money-std-1218b.test.cjs — the minor-unit compares and the tax-head words moved onto the books' money door (money-std 1218b)
 *
 * OWNS      refuseTaxOverNet (lib/books-bank-tax.js: tax above the net is refused, equal is fine, a non-number REFUSES with MONEY_AMOUNT_INVALID) · taxHeadWords (lib/tax-copy-words.js: heads with tax, a head not sent is none)
 * CALLED BY CI (the api test run)
 * CARD      14-accounting/README
 * UNIT      lib/books-bank-tax.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
const assert = require('assert');
let checks = 0;
const check = (what, fn) => { fn(); checks++; console.log('   ok   ' + what); };
const { refuseTaxOverNet } = require('../lib/books-bank-tax');
const { taxHeadWords } = require('../lib/tax-copy-words');
const code = (fn) => { try { fn(); return null; } catch (error) { return error.code || error.refused || 'refused'; } };

check('tax equal to the net passes (2.00 inside 2.00)', () => assert.strictEqual(code(() => refuseTaxOverNet(200, 200, 'AUD')), null));
check('tax below the net passes', () => assert.strictEqual(code(() => refuseTaxOverNet(199, 200, 'AUD')), null));
check('one minor unit above the net is refused', () => assert.notStrictEqual(code(() => refuseTaxOverNet(201, 200, 'AUD')), null));
check('a figure that is not a number refuses with its code, never compares', () => assert.strictEqual(code(() => refuseTaxOverNet('abc', 200, 'AUD')), 'MONEY_AMOUNT_INVALID'));
const words = (minor) => 'M' + minor;
check('heads with tax, in order, zero heads left out', () => assert.deepStrictEqual(taxHeadWords({ cgst: 100, sgst: 100, igst: 0, cess: 0 }, words), ['CGST M100', 'SGST M100']));
check('a head not sent is none, not "undefined"', () => assert.deepStrictEqual(taxHeadWords({ igst: 50 }, words), ['IGST M50']));
console.log('\n  ✓ ' + checks + ' passed · ' + checks + ' checks');
