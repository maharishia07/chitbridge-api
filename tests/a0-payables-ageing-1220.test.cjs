// @guard
/**
 * a0-payables-ageing-1220.test.cjs — A0-5 / A0-6: the ageing total names what the old books left unnamed (so it ties to the books' creditors), and the Finance card says 0, never missing.
 * Offline units: agedTotals (both sides alike) · the blind reader's cut · cardFigures. Both directions each; the MUTATION line proves the guard goes red when the fix is undone. Run: node tests/a0-payables-ageing-1220.test.cjs
 * CARD 16-finance/receivables-and-payables
 */
'use strict';
process.env.SHOP_CLOCK_ALLOW = '1';
const path = require('path');
const assert = require('assert');
const Dues = require(path.join(__dirname, '..', 'lib', 'books-dues'));
const View = require(path.join(__dirname, '..', 'lib', 'dues-view'));
const Card = require(path.join(__dirname, '..', 'lib', 'home-facts-finance'));
let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('   ok   ' + name); };
const row = (side, minor) => ({ side, balance_minor: minor, follow_up: { not_due: Math.abs(minor), d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, no_terms_minor: 0 } });
/* hand run: a bill of 100.00 part-paid 40.00 = 60.00 still owed (a supplier row is negative) + an opening balance of 500.00 no party was named for (Dr+ signed: -50000) */
const rows = [row('supplier', -6000)];
const unnamed = { creditors: -50000, debtors: 0 };
const noFacts = { dueList: [], late: [], held: [] };

ok('supplier ageing: named 60.00, not itemised 500.00, books 560.00 (the card and the trial balance say 560.00)', () => {
  const total = Dues.agedTotals(rows, ['creditors'], 'AUD', unnamed).supplier;
  assert.deepStrictEqual([total.balance_minor, total.not_itemised_minor, total.books_minor], [-6000, -50000, -56000]);
});
ok('the buckets keep the named bills only (additive keys, the Total column ties to its rows)', () => assert.strictEqual(Dues.agedTotals(rows, ['creditors'], 'AUD', unnamed).supplier.not_due, 6000));
ok('both sides alike: a customer side with nothing unnamed is 0, never missing', () => {
  const total = Dues.agedTotals([row('customer', 7000)], ['debtors'], 'AUD', unnamed).customer;
  assert.deepStrictEqual([total.balance_minor, total.not_itemised_minor, total.books_minor], [7000, 0, 7000]);
});
ok('no unnamed read (an older caller) is 0 beside the rows, and a side not asked for stays null', () => {
  const out = Dues.agedTotals(rows, ['creditors'], 'AUD');
  assert.deepStrictEqual([out.supplier.not_itemised_minor, out.supplier.books_minor, out.customer], [0, -6000, null]);
});
ok('a shop with ONLY an opening balance (the A0 shape): the ageing total is the books figure, not 0', () => assert.strictEqual(Dues.agedTotals([], ['creditors'], 'AUD', unnamed).supplier.books_minor, -50000));
ok('MUTATION: an agedTotals that is not given the unnamed read is red against the hand run', () => assert.notStrictEqual(Dues.agedTotals(rows, ['creditors'], 'AUD', undefined).supplier.books_minor, -56000));
ok('a seat that may not see purchases gets the new supplier keys nulled, the keys stay', () => {
  const supplier = Dues.agedTotals(rows, ['creditors'], 'AUD', unnamed).supplier;
  const blind = View.blindDuesAnswer({ parties: [{ party_id: 'p1', side: 'supplier', balance_minor: -6000, follow_up: rows[0].follow_up }], total_minor: -6000, aged_totals: { customer: null, supplier } });
  assert.strictEqual(blind.cost_hidden, true);
  assert.ok('not_itemised_minor' in blind.aged_totals.supplier && 'books_minor' in blind.aged_totals.supplier);
  assert.strictEqual(blind.aged_totals.supplier.not_itemised_minor, null);
  assert.strictEqual(blind.aged_totals.supplier.books_minor, null);
});
ok('A0-6: nothing owed reads 0 on all three card figures, never null; an amount owed stands', () => {
  const zero = Card.cardFigures({ toCollect: 0, toPay: 0, lateDues: 0, remind: null, shopDay: '2026-12-20' }, noFacts);
  assert.deepStrictEqual([zero.to_collect_minor, zero.to_pay_minor, zero.late_minor], [0, 0, 0]);
  const some = Card.cardFigures({ toCollect: 5, toPay: 3467500, lateDues: 2, remind: null, shopDay: '2026-12-20' }, noFacts);
  assert.deepStrictEqual([some.to_collect_minor, some.to_pay_minor, some.late_minor], [5, 3467500, 2]);
});
ok('a creditor net paid ahead (negative) reads 0 on the card, as its line logic does', () => assert.strictEqual(Card.cardFigures({ toCollect: 0, toPay: -900, lateDues: 0, remind: null, shopDay: '2026-12-20' }, noFacts).to_pay_minor, 0));
console.log(pass + ' passed');
