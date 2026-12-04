// @guard
// tests/circle4c-taxed-other-and-payment.test.cjs — circle4c F1 + F3 (4 Dec 2026).
// F1: income with output tax on a non-sales ledger (commission) is in the sales boxes of EVERY single-head pack: NZ GST101A Box 5/7/8 (IR375 p.12: Box 5 = all sales and income incl. GST; Box 8 = Box 7 x 3/23)
//     and AE VAT201 Box 1 (FTA VAT Returns guide Box 1: all standard rated supplies, VAT-exclusive). Hand: sales 1,000.00 + 15% (NZ) / 5% (AE); commission net 250.00 + tax (NZ 37.50 / AE 12.50).
//     NZ  Box 5 = 1,000.00 + 250.00 + 187.50 = 1,437.50 = 143,750 cents; Box 8 = 143,750 x 3 / 23 = 18,750 (= the output GST ledger).   AE  Box 1 amount = 1,250.00 = 125,000 fils; its VAT column 62.50 = 6,250.
// F3: the GSTR-3B payment block reads the same credit as the form and the set-off (expense input tax included).
const assert = require('assert');
const Taxed = require('../lib/books-period-taxed');
const Store = require('../lib/books-store');
const NZ = require('../lib/reg-nz'), AE = require('../lib/reg-ae'), AU = require('../lib/reg-au'), IN = require('../lib/reg-in');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const boxOf = (built, number) => built.boxes.find((item) => String(item.code !== undefined ? item.code : item.box) === String(number));
(async () => {
  const real = Store.taxedIncomeLines;
  let asked = null, calls = 0, lines = [{ code: 4290, dr_minor: '0', cr_minor: '25000' }];
  Store.taxedIncomeLines = async (db, e, from, to, role, skip) => { calls++; asked = { role, skip }; return lines; };
  const CHART = ['sales', 'sales_returns', 'sales_zero_rated', 'sales_exempt', 'sales_unanswered'].map((role) => ({ role, nature: 'income' })).concat([{ role: 'other_income', nature: 'income' }, { role: 'purchases', nature: 'expense' }]);
  const EMPTY_DB = { query: async () => ({ rows: [] }) }; // every other reader of addTaxedRows (stated exports, adjustments, input tax, taxed-only) finds nothing
  const read = async (pack, base) => { const rows = base.slice(); await Taxed.addTaxedRows(EMPTY_DB, 'shop', { pack, chart: CHART }, '2026-10-01', '2026-10-31', rows); return rows; };
  // NZ
  const nzBase = [{ code: '4000', role: 'sales', dr_minor: 0, cr_minor: 100000 }, { code: '2200', role: 'output_gst', dr_minor: 0, cr_minor: 18750 }];
  let rows = await read(NZ, nzBase);
  eq(asked.role, 'output_gst', 'NZ reads the taxed income by its own output role');
  assert.ok(['sales_zero_rated', 'sales_exempt', 'sales_unanswered', 'sales'].every((role) => asked.skip.includes(role)), 'the pack own sales-group roles are skipped (a mixed invoice is never counted twice)'); n++;
  let built = NZ.returns.build(NZ, '2026-10', rows);
  eq([boxOf(built, 5).amount_minor, boxOf(built, 8).amount_minor], [143750, 18750], 'NZ Box 5 and Box 8 count the commission');
  // the other direction: no taxed income -> the old figures; a reversed commission nets away
  built = NZ.returns.build(NZ, '2026-10', nzBase);
  eq([boxOf(built, 5).amount_minor, boxOf(built, 8).amount_minor], [118750, 15489], 'NZ without taxed income: unchanged');
  lines = [{ code: 4290, dr_minor: '25000', cr_minor: '25000' }];
  built = NZ.returns.build(NZ, '2026-10', await read(NZ, nzBase));
  eq(boxOf(built, 5).amount_minor, 118750, 'a reversed commission nets away');
  lines = [{ code: 4290, dr_minor: '0', cr_minor: '25000' }];
  // AE
  const aeBase = [{ code: '4000', role: 'sales', dr_minor: 0, cr_minor: 100000 }, { code: '2200', role: 'output_vat', dr_minor: 0, cr_minor: 6250 }];
  rows = await read(AE, aeBase);
  eq(asked.role, 'output_vat', 'AE reads the taxed income by its own output role');
  const box1 = boxOf(AE.returns.build(AE, '2026-10', rows, { emirate: null }), 1);
  eq([box1.amount_minor, box1.tax_minor !== undefined ? box1.tax_minor : box1.vat_minor], [125000, 6250], 'AE Box 1 counts the commission (VAT-exclusive)');
  eq(boxOf(AE.returns.build(AE, '2026-10', aeBase, { emirate: null }), 1).amount_minor, 100000, 'AE without taxed income: unchanged');
  // AU keeps its own role; IN (four heads) is not read through rows at all
  rows = await read(AU, [{ code: '4000', role: 'sales', dr_minor: 0, cr_minor: 100000 }]);
  eq(rows.filter((row) => row.role === 'sales_taxed_other').length, 1, 'AU row keeps the role its G1 counts');
  calls = 0;
  rows = await read(IN, []);
  eq([rows.length, calls], [0, 0], 'IN: no rows added, the store not asked');
  Store.taxedIncomeLines = real;

  // F3
  const TL = require('../lib/tax-lines');
  const ME = { Gstin: '29AAAAA0000A1Z5', LglNm: 'P Traders', State: '29', Pos: '29', Country: 'IN', RegType: 'regular' };
  const CUSTOMER = { LglNm: 'Walk-in', State: '29', Country: 'IN', RegType: 'unregistered' };
  const made = TL.invoiceFor({ lines: [{ particulars: 'Goods', quantity: 1, price: 2542.38, hsn: '0902', gst_rate: 18 }], seller: ME, buyer: CUSTOMER, currency: 'INR', chit_id: 's1', at: '2026-09-10' });
  const sale = { chit_id: 's1', direction: 'sent', sells: true, purpose: 'invoice', invoice: made.invoice, provisional: false, seller: Object.assign({ entity_id: 'me' }, ME), buyer: Object.assign({ entity_id: 'c1' }, CUSTOMER), at: '2026-09-10T05:00:00Z' };
  const plain = TL.gstr3b(TL.ledger([sale], ME), ME, '092026')._cb;
  eq([plain.payment.cash_total, plain.payment.cash.cgst], [457.62, 228.81], 'no expense bills: the payment block is the engine block, unchanged (cash 228.81 + 228.81)');
  const ledger = TL.ledger([sale], ME);
  ledger.rows.push({ expense_itc: true, side: 'itc', heads: { cgst: 300, sgst: 300, igst: 0, cess: 0 } });
  const withExpense = TL.gstr3b(ledger, ME, '092026')._cb;
  eq(withExpense.setoff.pay_total, 0, 'set-off: nothing to pay');
  eq([withExpense.payment.cash_total, withExpense.payment.cash.cgst, withExpense.payment.cash.sgst], [0, 0, 0], 'payment: 0 cash, as the set-off says (hand: 228.81 + 228.81 against 300 + 300 credit)');
  eq([withExpense.payment.itc_carried.cgst, withExpense.payment.itc_carried.sgst], [withExpense.setoff.carried.cgst, withExpense.setoff.carried.sgst], 'payment carries what the set-off carries');
  eq([withExpense.payment.itc_carried.cgst, withExpense.payment.itc_carried.sgst], [71.19, 71.19], 'hand: 300 - 228.81 carried per head');
  console.log(n + ' checks');
})().catch((error) => { console.error(error); process.exitCode = 1; });
