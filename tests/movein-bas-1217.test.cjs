// @guard
'use strict';
/**
 * tests/movein-bas-1217.test.cjs — THE BAS FROM MOVED-IN HISTORY, FIVE CAUSES (lane movein-bas-1217, REQ-MOVEIN-TAX-CODE-2026-12-17): made-up lines, hand figures, the adopted AU pack.
 *   A  an income line with NO GST line counts by its own tax code (journal_line.tax_code, b945): GST-free → G1 + G3, input-taxed → G1 + G4, BAS excluded / out of scope → no supply, never asked, no code → HELD and asked as before.
 *      HAND (period 2026-Q1; the sales ledger 4290 "Gross Receipts" has no role; 4020 is the pack's GST-free sales ledger, role sales_gst_free):
 *        S1 Dr bank 500.00 / Cr 4290 (gst_free)        counted: sales_gst_free +500.00
 *        S2 Dr bank 200.00 / Cr 4290 (input_taxed)     counted: sales_input_taxed +200.00
 *        S3 Dr bank  90.00 / Cr 4290 (not_reported)    no supply: left out of G1, NOT held
 *        S4 Dr bank  70.00 / Cr 4290 (no code)         HELD and asked (no_tax_line = 1), not in G1
 *        S5 Dr bank  40.00 / Cr 4020 (gst_free, role)  already in its role row: G1 +40.00 (not twice)
 *        G1 = 500 + 200 + 40 = 740.00 · G3 = 500 + 40 = 540.00 · G4 = 200.00 · 1A 0
 *   the side of a document's GST (cash basis): one GST account in the old books holds sales and purchase GST; a purchase document's GST line is read on the INPUT role, a sale's on the OUTPUT role, the others untouched.
 * It goes red when: the tax_code read is lost (S1/S2 not counted) · a not_reported line is held or counted · an uncoded line is guessed · a role ledger line is counted twice · the document GST keeps the ledger's role.
 */
const assert = require('assert');
const Store = require('../lib/books-store'), MovedIn = require('../lib/books-movedin-tax'), CashDocs = require('../lib/books-cash-docs');
const AU = require('../lib/reg-au');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const A = { bank: ['1100', 'Bank', 'bank', 'asset'], gross: ['4290', 'Gross Receipts', null, 'income'], free: ['4020', 'GST-free sales', 'sales_gst_free', 'income'] };
const L = (entry, key, dr, cr, tax_code) => ({ entry_id: entry, code: A[key][0], name: A[key][1], role: A[key][2], nature: A[key][3], group_code: null, dr_minor: Math.round(dr * 100), cr_minor: Math.round(cr * 100), is_money: key === 'bank', is_document: false, tax_rate: null, tax_code: tax_code || null });
const MOVED = [
  L('S1', 'bank', 500, 0), L('S1', 'gross', 0, 500, 'gst_free'),
  L('S2', 'bank', 200, 0), L('S2', 'gross', 0, 200, 'input_taxed'),
  L('S3', 'bank', 90, 0), L('S3', 'gross', 0, 90, 'not_reported'),
  L('S4', 'bank', 70, 0), L('S4', 'gross', 0, 70),
  L('S5', 'bank', 40, 0), L('S5', 'free', 0, 40, 'gst_free')
];
const plainRows = (lines) => { const by = new Map(); lines.forEach((l) => { const r = by.get(l.code) || { code: l.code, role: l.role, name: l.name, dr_minor: 0, cr_minor: 0 }; r.dr_minor += l.dr_minor; r.cr_minor += l.cr_minor; by.set(l.code, r); }); return Array.from(by.values()); };
const handle = { query: async () => ({ rows: [{ tax_registration: { asked: {} } }] }) };
(async () => {
  const realM = Store.movedInLines, realP = Store.postedPurchaseLines;
  Store.movedInLines = async () => MOVED; Store.postedPurchaseLines = async () => [];
  try {
    const rows = plainRows(MOVED), out = await MovedIn.relabel(handle, 'shop', { pack: AU, chart: [] }, '2026-07-01', '2026-09-30', rows);
    const labels = AU.returns.bas({ period: '2026-Q1', simpler: false }, rows.filter((row) => row.role)).labels;
    eq([labels.G1.minor, labels.G3.minor, labels.G4.minor, labels['1A'].minor], [74000, 54000, 20000, 0], 'A: G1 740.00 = 500 + 200 + 40, G3 540.00, G4 200.00, 1A nil');
    eq(out.moved_in.no_tax_line.count, 1, 'A: only S4 (no code) is held and asked; S3 (not reported) is no supply and is not asked');
    eq(rows.filter((r) => r.role === 'sales_gst_free').map((r) => [r.code, r.cr_minor - r.dr_minor]).sort(), [['4020', 4000], ['4290', 50000]], 'A: S1 went back on its own ledger code as a sales_gst_free row; S5 stays on its role ledger once');
    eq(rows.filter((r) => r.role === 'sales_input_taxed').map((r) => r.cr_minor - r.dr_minor), [20000], 'A: S2 is a sales_input_taxed row');
  } finally { Store.movedInLines = realM; Store.postedPurchaseLines = realP; }
  const kit = MovedIn.kitOf(AU);
  eq([CashDocs.taxSideRole(kit, kit.outputRole, 'payable'), CashDocs.taxSideRole(kit, kit.outputRole, 'receivable'), CashDocs.taxSideRole(kit, kit.inputRole, 'receivable')], [kit.inputRole, kit.outputRole, kit.outputRole], 'a purchase document\'s GST is input tax and a sale\'s output tax, whichever of the two ledgers the old books posted it on');
  eq([CashDocs.taxSideRole(kit, 'sales', 'receivable'), CashDocs.taxSideRole(kit, null, 'payable'), CashDocs.taxSideRole(null, kit.outputRole, 'payable')], ['sales', null, kit.outputRole], 'other roles, no role, and a pack with no single tax head are untouched');
  console.log('movein-bas-1217: ' + n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
