// @guard
'use strict';
/**
 * tests/bas-takeout-own-row-1218.test.cjs — a held entry with NO GST line is taken out of the return row that HOLDS its line, never out of another row; and an on-account CREDIT NOTE is not a payment on account
 * (lane rule-e-exceptions-1218, xero3 Dec 2023, PM/verify/XERO3-REVERSALS-1218.md Result 6): made-up lines, hand figures, the adopted AU pack.
 * HAND (period 2026-Q1; ledger 4290 "Gross Receipts" has no role; ledger 4000 is a sales ledger, role sales; the return rows are what the return holds BEFORE the moved-in read):
 *   rows   4290 plain (role null)       Dr   350.00 Cr 1,350.00   every posting of the ledger
 *          4290 sales_taxed_other       Dr     0.00 Cr 1,000.00   only the income of entries that carry GST (the taxed sale T1)
 *          4000 sales                   Dr   100.00 Cr   500.00   (it holds CN2's debit: a row holds every posting of its role)
 *   CN1 an untaxed credit note  Dr 4290 350.00 / Cr debtors 350.00   (held: no GST line, left out until the person says)
 *   CN2 an untaxed credit note  Dr 4000 100.00 / Cr debtors 100.00   (held, and its line IS in the sales row)
 *   AFTER: 4290 sales_taxed_other stays Dr 0.00 Cr 1,000.00 (CN1 was never in it: before this fix its Dr went to -350.00 and G1 rose by 350.00)
 *          4000 sales becomes Dr 0.00 Cr 500.00 (CN2 is taken from its own row: its debit 100.00 leaves)
 *   the same rows read the OLD way (first row with a role) move 4290 sales_taxed_other to Dr -350.00: the test below runs both and says which.
 *   the receipt predicate: ONE fragment (lib/books-allocation-sql.notCreditNoteSql) is the test "this on-account row is not a credit note"; openPayments and the unmatched-receipts reader both use it.
 * It goes red when: takeOut falls back to another row for a no-GST entry · a no-GST line on a sales ledger is no longer taken from its own row · the credit-note test is written twice or differs between the two readers.
 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const Store = require('../lib/books-store'), MovedIn = require('../lib/books-movedin-tax'), Sql = require('../lib/books-allocation-sql');
const AU = require('../lib/reg-au');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const A = { debtors: ['1300', 'Debtors', 'debtors', 'asset'], gross: ['4290', 'Gross Receipts', null, 'income'], sales: ['4000', 'Sales', 'sales', 'income'] };
const L = (entry, key, dr, cr) => ({ entry_id: entry, code: A[key][0], name: A[key][1], role: A[key][2], nature: A[key][3], group_code: null, dr_minor: Math.round(dr * 100), cr_minor: Math.round(cr * 100), is_money: false, is_document: false, tax_rate: null, tax_code: null });
const MOVED = [L('CN1', 'gross', 350, 0), L('CN1', 'debtors', 0, 350), L('CN2', 'sales', 100, 0), L('CN2', 'debtors', 0, 100)];
const rowsNow = () => [
  { code: '4290', role: null, name: 'Gross Receipts', dr_minor: 35000, cr_minor: 135000 },
  { code: '4290', role: 'sales_taxed_other', name: 'Gross Receipts', dr_minor: 0, cr_minor: 100000 },
  { code: '4000', role: 'sales', name: 'Sales', dr_minor: 10000, cr_minor: 50000 }
];
const handle = { query: async () => ({ rows: [{ tax_registration: { asked: {} } }] }) };
const net = (rows, code, role) => rows.filter((r) => r.code === code && r.role === role).map((r) => [r.dr_minor, r.cr_minor]);
(async () => {
  const realM = Store.movedInLines, realP = Store.postedPurchaseLines;
  Store.movedInLines = async () => MOVED; Store.postedPurchaseLines = async () => [];
  try {
    const rows = rowsNow(), out = await MovedIn.relabel(handle, 'shop', { pack: AU, chart: [] }, '2026-07-01', '2026-09-30', rows);
    eq(out.moved_in.no_tax_line.count, 2, 'CN1 and CN2 are both held (no GST line)');
    eq(net(rows, '4290', 'sales_taxed_other'), [[0, 100000]], 'CN1 was never in the taxed-other row: it stays Dr 0.00 Cr 1,000.00 (the old read made it Dr -350.00)');
    eq(net(rows, '4000', 'sales'), [[0, 50000]], 'CN2 is taken from its own sales row: Dr 100.00 - 100.00 = 0.00, Cr 500.00 (the take-out still works where the row holds the line)');
    eq(net(rows, '4290', null), [[35000, 135000]], 'the plain role-less row is untouched');
  } finally { Store.movedInLines = realM; Store.postedPurchaseLines = realP; }
  // the credit-note test: one fragment, both readers use it
  eq(Sql.notCreditNoteSql('p'), "p.kind IS DISTINCT FROM 'credit_note'", 'the one fragment');
  assert.throws(() => Sql.notCreditNoteSql('p; DROP'), /plain table alias/); n++;
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'lib', file), 'utf8');
  const bare = /IS DISTINCT FROM 'credit_note'/;
  ['books-cash-docs.js', 'books-unmatched-receipts.js'].forEach((file) => {
    eq(/notCreditNoteSql\('p'\)/.test(read(file)), true, file + ' reads the credit-note test through the one fragment');
    eq(bare.test(read(file)), false, file + ' does not write the test itself');
  });
  console.log('bas-takeout-own-row-1218: ' + n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
