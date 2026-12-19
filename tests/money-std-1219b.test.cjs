'use strict';
// @guard
/**
 * tests/money-std-1219b.test.cjs — the day book's sales, party Dr/Cr/net sums go through the books' money door (money-std 1219b, books, api)
 *
 * OWNS      books-daybook salesOf (Cr less Dr of a sales line via diffMinor) · entriesOf sales_minor (added per entry via addMinor) · partyEntries dr/cr/net (the statement's own sign, via addMinor/diffMinor)
 * CALLED BY CI (the api test run)
 * CARD      14-accounting/README
 * UNIT      lib/books-daybook.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
const assert = require('assert');
let checks = 0;
const check = (what, fn) => { fn(); checks++; console.log('   ok   ' + what); };
const Daybook = require('../lib/books-daybook');

const sale = (dr, cr, extra) => Object.assign({ account_sales: true, dr_minor: dr, cr_minor: cr, currency: 'AUD' }, extra);
check('salesOf is Cr less Dr: 1100 Cr, 0 Dr = 1100; a refund line 0 Cr, 250 Dr = -250; a non-sales line is 0', () => {
  assert.strictEqual(Daybook.salesOf(sale(0, 1100)), 1100);
  assert.strictEqual(Daybook.salesOf(sale(250, 0)), -250);
  assert.strictEqual(Daybook.salesOf({ account_sales: false, account_role: 'bank', dr_minor: 5, cr_minor: 0, currency: 'AUD' }), 0);
});
check('salesOf reads a bigint text figure as the number it is, and refuses a figure that is not a number', () => {
  assert.strictEqual(Daybook.salesOf(sale('0', '1100')), 1100);
  assert.throws(() => Daybook.salesOf(sale(0, 'abc')), (e) => e.code === 'MONEY_AMOUNT_INVALID');
});
const jl = (entry, code, dr, cr, role, extra) => Object.assign({ entry_id: entry, code, dr_minor: dr, cr_minor: cr, currency: 'AUD', party_id: 'P1', account_role: role }, extra);
check('partyEntries: one entry with Dr 11000 and Cr 4000 nets +7000 (a debtor bill is +); a second entry paying 7000 nets -7000', () => {
  const out = Daybook.partyEntries([jl('e1', '1100', 11000, 0, 'receivable'), jl('e1', '1100', 0, 4000, 'receivable'), jl('e2', '1100', 0, 7000, 'receivable')], []);
  assert.deepStrictEqual(out.map((one) => [one.dr_minor, one.cr_minor, one.net_minor]), [[11000, 4000, 7000], [0, 7000, -7000]]);
});
check('partyEntries refuses a line with no currency instead of summing it as the shop\'s (journal_line.currency is NOT NULL, so no live row lacks one)', () => {
  assert.throws(() => Daybook.partyEntries([jl('e1', '1100', 100, 0, 'receivable', { currency: null })], []), (e) => e.code === 'MONEY_CURRENCY_MISSING');
});
console.log('\nmoney-std-1219b: ' + checks + ' checks passed');
