// @guard
// tests/movein-by-hand-1217.test.cjs - P1-CLOSE-1217 (realbooks row 10, the owner 16 Dec option 2: "a BAS sentence"): the BAS names the moved-in journals that carry GST with no bank, debtors or creditors line,
// so a gap against the old package's GST account has its cause on the page. The figures are CARRIED by the one reader (books-movedin-tax relabel), never a second sum; the sentence holds the count only.
// Made-up fixture (AU, all A$, one GST input ledger 2210 role gst_paid, imported ledgers carry NO role). Hand figures:
//   H1 Dr stock 400.00 · Dr GST 40.00 · Cr contractor 440.00      between ledgers, input GST 40.00
//   H2 Dr contractor 100.00 · Dr GST 10.00 · Cr wages 110.00      between ledgers, input GST 10.00
//   H3 Dr stock 55.00 · Cr sales 50.00 · Cr GST 5.00              between ledgers, output GST 5.00
//   N1 Dr contractor 100.00 · Dr GST 10.00 · Cr card liability    NOT counted (a liability leg: a card spend)
//   N2 Dr debtors 110.00 · Cr sales 100.00 · Cr GST 10.00         NOT counted (a debtors leg: an accrual invoice)
//   N3 Dr contractor 100.00 · Dr GST 10.00 · Cr bank 110.00       NOT counted (a bank spend)
// Expected: count 3 · input tax 50.00 (5000 minor) · output tax 5.00 (500 minor); with only N1..N3 the count is 0 and no sentence is said.
const assert = require('assert');
const Store = require('../lib/books-store');
const MovedIn = require('../lib/books-movedin-tax');
const AU = require('../lib/reg-au');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const A = {
  bank: ['1100', 'Bank', 'bank', 'asset', null], gst: ['2210', 'GST paid', 'gst_paid', 'liability', null], contractor: ['6100', 'Contractor Expenses', null, 'expense', null], wages: ['6200', 'Wages', null, 'expense', null],
  stock: ['1400', 'Stock', null, 'asset', null], sales: ['4000', 'Sales', null, 'income', null], card: ['2100', 'Card', null, 'liability', null], debtors: ['1200', 'Debtors', 'debtors', 'asset', null]
};
const L = (entry, key, dr, cr) => ({ entry_id: entry, code: A[key][0], name: A[key][1], role: A[key][2], nature: A[key][3], group_code: A[key][4], dr_minor: Math.round(dr * 100), cr_minor: Math.round(cr * 100), is_money: key === 'bank' });
const HAND = [
  L('H1', 'stock', 400, 0), L('H1', 'gst', 40, 0), L('H1', 'contractor', 0, 440),
  L('H2', 'contractor', 100, 0), L('H2', 'gst', 10, 0), L('H2', 'wages', 0, 110),
  L('H3', 'stock', 55, 0), L('H3', 'sales', 0, 50), L('H3', 'gst', 0, 5)
];
const NOT = [
  L('N1', 'contractor', 100, 0), L('N1', 'gst', 10, 0), L('N1', 'card', 0, 110),
  L('N2', 'debtors', 110, 0), L('N2', 'sales', 0, 100), L('N2', 'gst', 0, 10),
  L('N3', 'contractor', 100, 0), L('N3', 'gst', 10, 0), L('N3', 'bank', 0, 110)
];
const handle = { query: async () => ({ rows: [{ tax_registration: { asked: {} } }] }) };
const run = async (lines) => {
  const real = Store.movedInLines; Store.movedInLines = async () => lines;
  try { return await MovedIn.relabel(handle, 'shop', { pack: AU, chart: [] }, '2025-10-01', '2025-12-31', []); } finally { Store.movedInLines = real; }
};
(async () => {
  const mixed = (await run(HAND.concat(NOT))).moved_in;
  eq([mixed.by_hand.count, mixed.by_hand.input_tax_minor, mixed.by_hand.output_tax_minor], [3, 5000, 500], 'the three between-ledger journals: input 50.00, output 5.00; the card spend, the invoice and the bank spend are not counted');
  const said = mixed.words.filter((text) => /carry tax with no bank, debtors or creditors line/.test(text));
  eq(said.length, 1, 'ONE sentence, with the count and no amounts');
  assert.ok(/^3 moved-in journals carry tax/.test(said[0]) && !/\d\.\d\d/.test(said[0]), said[0]); n++;
  eq(mixed.needs_answer, false, 'the sentence asks nothing: those entries are already counted in the boxes');
  const none = (await run(NOT)).moved_in;
  eq([none.by_hand.count, none.by_hand.input_tax_minor, none.by_hand.output_tax_minor], [0, 0, 0], 'only card, invoice and bank journals: nothing counted');
  eq(none.words.some((text) => /carry tax with no bank/.test(text)), false, 'and no sentence');
  console.log('movein-by-hand-1217: ' + n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
