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
/* batch 4: typed-sales accumulates through addMinor with the shop currency; hand-worked: sales 1000 + 500 = 1500 taxable, cgst 90 + 45 = 135 */
const Typed = require('../lib/typed-sales');
const wanted = [{ role: 'cgst_out', head: 'cgst' }];
const rowsOf = (extra) => [{ entry_id: 'E1', role: 'sales', is_tax: false, minor: 1000, rate: '18' }, { entry_id: 'E1', role: 'sales', is_tax: false, minor: 500, rate: '18' }, { entry_id: 'E1', role: 'cgst_out', is_tax: true, minor: 90, rate: '18' }, { entry_id: 'E1', role: 'cgst_out', is_tax: true, minor: 45, rate: '18' }].concat(extra || []);
check('typed-sales: 1000 + 500 taxable and 90 + 45 cgst add up through the money door', () => { const [entry] = Typed.entriesFromRows(rowsOf(), wanted, 'INR'); assert.strictEqual(entry.taxable, 1500); assert.strictEqual(entry.heads.cgst, 135); assert.strictEqual(entry.tax, 135); });
check('typed-sales: entries asked with no currency refuse, never guessed', () => assert.throws(() => Typed.entriesFromRows(rowsOf(), wanted), (error) => !!error.code));
check('typed-sales: a fractional minor figure is no figure (the entry is named), never added', () => { const [entry] = Typed.entriesFromRows([{ entry_id: 'E2', role: 'sales', is_tax: false, minor: 10.5, rate: '18' }], wanted, 'INR'); assert.strictEqual(entry.noFigure, true); });
check('typed-sales: the left-out notice figure carries the entries\' own currency sum', () => assert.deepStrictEqual(Typed.figuresOf(Typed.entriesFromRows(rowsOf(), wanted, 'INR')).tax_minor.cgst, 135));
const Dep = require('../lib/books-dep-parts');
check('dep-parts: no currency, no written-down value (refuses, never guessed)', () => assert.notStrictEqual(code(() => Dep.planRowOf({ asset_id: 'A1', cost_minor: 1000, accumulated_minor: 100 }, { rateOf: new Map(), ytdOf: new Map(), needs: new Set(), optionsOf: new Map(), fiscalYear: 'FY2026', chargedIn: () => 0 })), null));
check('dep-parts: with a currency the plan row carries 1000 - 100 - 0 = 900', () => assert.strictEqual(Dep.planRowOf({ asset_id: 'A1', cost_minor: 1000, accumulated_minor: 100 }, { rateOf: new Map(), ytdOf: new Map(), needs: new Set(), optionsOf: new Map(), fiscalYear: 'FY2026', chargedIn: () => 0, currency: 'INR' }).wdv_after_minor, 900));
const { balanceRows } = require('../lib/books-balance-rows');
const journalLine = (extra) => Object.assign({ account_id: 'ACC1', party_key: null, dr_minor: 1000, cr_minor: 0, currency: 'INR' }, extra);
check('balance rows: two lines on one account sum 1000 + 500 = 1500 Dr through the money door', () => assert.strictEqual(balanceRows([journalLine(), journalLine({ dr_minor: 500 })], 'FY2026', 3)[0].dr_minor, 1500));
check('balance rows: a line with no currency refuses, never summed', () => assert.notStrictEqual(code(() => balanceRows([journalLine({ currency: undefined })], 'FY2026', 3)), null));
console.log('\n  ✓ ' + checks + ' passed · ' + checks + ' checks');
