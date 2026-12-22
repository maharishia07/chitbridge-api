// @guard
// tests/bas-from-import-1.test.cjs — BAS-FROM-IMPORT-1 slice A (15 Dec 2026): the BAS reads the GST of moved-in Xero / QuickBooks journals.
// The files carry no tax code, only the line on ONE GST control ledger; each entry is read by its COUNTER lines (never by Dr/Cr side: a credit note and a refund reduce the side they belong to).
// Hand case (AU, 2026-Q2, A$; one merged GST ledger 2200, role gst_collected, exactly as the importer leaves it):
//   E1 sale            Dr bank 110.00 · Cr Sales 100.00 · Cr GST 10.00                      output +10.00
//   E2 supplier refund Dr bank 11.00 · Cr Purchases 10.00 · Cr GST 1.00                     input  -1.00 (a credit on the GST ledger that REDUCES 1B: the QuickBooks -15.67 deposit)
//   E3 expense         Dr Purchases 200.00 · Dr GST 20.00 · Cr bank 220.00                  input  +20.00
//   E4 sales return    Dr Sales 50.00 · Dr GST 5.00 · Cr bank 55.00                         output  -5.00 (a debit on the GST ledger that REDUCES 1A)
//   E5 ATO payment     Dr GST 15.00 · Dr PAYG 30.00 · Cr bank 45.00                         settlement: out (a PAYG line escapes the old "every line on tax or money" shape)
//   E6 stock bought    Dr Inventory 100.00 · Dr GST 10.00 · Cr bank 110.00                  input  +10.00 (stock stays IN: the settlement list is positive)
//   E7 invoice         Dr Debtors 330.00 · Cr Sales 300.00 · Cr GST 30.00                   accrual: output +30.00 · cash: WAITING, every line out
//   E8 no GST line     Dr bank 500.00 · Cr Sales 500.00                                     no_tax_line: out of G1, said in words
//   E9 mixed           Dr bank 66.00 · Dr Purchases 40.00 · Cr Sales 100.00 · Cr GST 6.00   undecided: out whole
//   E10 pure payment   Dr GST 7.00 · Cr bank 7.00                                           already out by settledOf: not taken out twice
// ACCRUAL: 1A = 10 - 5 + 30 = 35.00 · 1B = 20 + 10 - 1 = 29.00 · Sales net = 100 - 50 + 300 = 350.00 · G1 = 350 + 35 = 385.00 · Purchases net = 200 - 10 = 190.00 · G11 = 190 + 29 = 219.00
// CASH: E7 waits: 1A = 5.00 · Sales net 50.00 · G1 = 55.00 · 1B = 29.00. A mixed shop (app GST 40.00 on the same ledger, app input 7.00 on its own) keeps both: 1A 75.00 / 1B 36.00.
const assert = require('assert');
const Store = require('../lib/books-store');
const MovedIn = require('../lib/books-movedin-tax');
const Ledger = require('../lib/move-in-ledger');
const AU = require('../lib/reg-au').previous.find((pack) => pack.version === '1.0.12') /* AU 1.0.12 as released: the gst_line row, exclusive before 1 Oct 2026; 1.0.13 reads GST-free by code (g11-gst-free-1217.test.cjs) */;
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const A = { bank: ['1100', 'bank', 'asset'], sales: ['4000', 'sales', 'income'], purch: ['5000', 'purchases', 'expense'], gst: ['2200', 'gst_collected', 'liability'], payg: ['2220', 'payg_withholding_payable', 'liability'], stock: ['1400', 'inventory', 'asset'], debt: ['1300', 'debtors', 'asset'] };
const L = (entry, key, dr, cr) => ({ entry_id: entry, code: A[key][0], role: A[key][1], nature: A[key][2], dr_minor: dr * 100, cr_minor: cr * 100 });
const LINES = [
  L('E1', 'bank', 110, 0), L('E1', 'sales', 0, 100), L('E1', 'gst', 0, 10),
  L('E2', 'bank', 11, 0), L('E2', 'purch', 0, 10), L('E2', 'gst', 0, 1),
  L('E3', 'purch', 200, 0), L('E3', 'gst', 20, 0), L('E3', 'bank', 0, 220),
  L('E4', 'sales', 50, 0), L('E4', 'gst', 5, 0), L('E4', 'bank', 0, 55),
  L('E5', 'gst', 15, 0), L('E5', 'payg', 30, 0), L('E5', 'bank', 0, 45),
  L('E6', 'stock', 100, 0), L('E6', 'gst', 10, 0), L('E6', 'bank', 0, 110),
  L('E7', 'debt', 330, 0), L('E7', 'sales', 0, 300), L('E7', 'gst', 0, 30),
  L('E8', 'bank', 500, 0), L('E8', 'sales', 0, 500),
  L('E9', 'bank', 66, 0), L('E9', 'purch', 40, 0), L('E9', 'sales', 0, 100), L('E9', 'gst', 0, 6),
  L('E10', 'gst', 7, 0), L('E10', 'bank', 0, 7)
];
const SHAPED_OUT = new Set(['E10']); // settledOf already took E10's GST out of the plain row before this reader runs
/** the return's plain rows: the movement of every ledger, less the entries settledOf took out (the state addTaxedRows leaves) */
const plainRows = (extra) => {
  const by = new Map();
  LINES.filter((line) => !SHAPED_OUT.has(line.entry_id)).forEach((line) => { const row = by.get(line.code) || { code: line.code, role: line.role, name: line.code, dr_minor: 0, cr_minor: 0 }; row.dr_minor += line.dr_minor; row.cr_minor += line.cr_minor; by.set(line.code, row); });
  return Array.from(by.values()).concat(extra || []);
};
const handleOf = (cash) => ({ query: async () => ({ rows: [{ tax_registration: { asked: cash ? { basis: 'cash' } : {} } }] }) });
let PACK = AU; /* the pack under test: 1.0.12 as released, then the current one (1.0.13) for the same hand case */
const CTX = { get pack() { return PACK; }, chart: [] };
/** the BAS labels as { code: minor } (the engine answers { label, minor, roles } per code) */
const minorsOf = (labels) => Object.fromEntries(Object.keys(labels).map((code) => [code, labels[code].minor]));
const run = async (cash, lines, extra) => {
  const real = Store.movedInLines; Store.movedInLines = async () => lines; Store.postedPurchaseLines = async () => [];
  try { const rows = plainRows(extra); const out = await MovedIn.relabel(handleOf(cash), 'shop', CTX, '2026-10-01', '2026-12-31', rows); return { rows, out, labels: minorsOf(PACK.returns.bas({ period: '2026-Q2', simpler: false }, rows).labels) }; } finally { Store.movedInLines = real; }
};
(async () => {
  eq([Ledger.isMovedIn('movein-gl:xero:3071'), Ledger.isMovedIn('chit:9'), Ledger.isMovedIn(null)], [true, false, false], 'isMovedIn: one predicate');
  const kit = MovedIn.kitOf(AU);
  eq([kit.outputRole, kit.inputRole], ['gst_collected', 'gst_paid'], 'the pack names its own tax roles');
  const kindOf = (id, cash) => MovedIn.classify(LINES.filter((line) => line.entry_id === id), kit, cash).kind;
  eq(['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8', 'E9', 'E10'].map((id) => kindOf(id, false)), ['output', 'input', 'input', 'output', 'settlement', 'input', 'output', 'no_tax_line', 'undecided', 'shaped'], 'each entry by its counter lines (accrual)');
  eq(kindOf('E7', true), 'waiting', 'an invoice on the cash basis waits');
  // an imported second bank account has no role of its own: the store marks it money when it sits in the group of a money ledger (is_money), so an ATO payment from it is a settlement, never a stock purchase
  const roleless = (entry, key, dr, cr) => Object.assign(L(entry, key, dr, cr), { role: null, is_money: true });
  eq(MovedIn.classify([L('X1', 'gst', 15, 0), L('X1', 'payg', 30, 0), roleless('X1', 'bank', 0, 45)], kit, false).kind, 'settlement', 'a payment to the tax office from a roleless bank account is a settlement');
  eq(MovedIn.classify([L('X2', 'gst', 15, 0), roleless('X2', 'bank', 0, 15)], kit, false).kind, 'settlement', 'GST and a roleless bank account only: settledOf does not know the account, so this reader takes it out');
  eq(MovedIn.classify([L('X3', 'gst', 0, 5), L('X3', 'sales', 0, 50), roleless('X3', 'bank', 55, 0)], kit, false).kind, 'output', 'a sale into a roleless bank account is output tax');

  let got = await run(false, LINES);
  eq([got.labels['1A'], got.labels['1B']], [3500, 2900], 'accrual 1A 35.00, 1B 29.00');
  eq(got.labels.G1, 38500, 'accrual G1 = sales net 350.00 + 1A 35.00');
  eq(got.labels.G11, 21900, 'accrual G11 = purchases net 190.00 + 1B 29.00 (the stock net is not on a purchases ledger: named in the PR)');
  eq([got.out.moved_in.no_tax_line.count, got.out.moved_in.no_tax_line.net_minor, got.out.moved_in.undecided.count, got.out.moved_in.settled_n, got.out.moved_in.needs_answer], [1, 50000, 1, 1, true], 'held counts carried: 1 no-GST-line (500.00), 1 undecided, 1 settlement');
  const gstNet = (rows) => rows.filter((row) => row.code === '2200').reduce((sum, row) => sum + row.cr_minor - row.dr_minor, 0);
  eq(gstNet(got.rows), gstNet(plainRows()) + 1500 - 600, 'tie: plain + tagged GST rows = the ledger movement less the settlement (-15.00) and the held entry (+6.00)');
  eq(got.labels['1A'] - got.labels['1B'], gstNet(got.rows), 'tie: 1A - 1B = the GST rows net');

  /* the CURRENT pack (AU 1.0.13) reads the same hand case: G11 is inclusive in every period, the GST lines count as before, nothing is held that was not */
  PACK = require('../lib/reg-au');
  eq(PACK.version, '1.0.18', 'the current pack is AU 1.0.18 (it keeps the 1.0.13 BAS reading)');
  const now = await run(false, LINES);
  eq([now.labels['1A'], now.labels['1B'], now.labels.G1, now.labels.G11], [3500, 2900, 38500, 21900], 'AU 1.0.13 accrual: 1A 35.00, 1B 29.00, G1 385.00, G11 219.00 (as 1.0.12)');
  eq([now.out.moved_in.no_tax_line.count, now.out.moved_in.undecided.count, now.out.moved_in.settled_n], [1, 1, 1], 'AU 1.0.13: the same held counts');
  PACK = AU;

  got = await run(true, LINES);
  eq([got.labels['1A'], got.labels['1B'], got.labels.G1], [500, 2900, 5500], 'cash: the invoice waits: 1A 5.00, 1B 29.00, G1 55.00');
  eq([got.out.moved_in.waiting.count, got.out.moved_in.waiting.net_minor, got.out.moved_in.waiting.tax_minor], [1, 30000, 3000], 'waiting carried: 1 entry, sale 300.00, GST 30.00');
  eq(got.out.moved_in.words.some((text) => /waiting for payment/.test(text)), true, 'the words say it');

  // an invoice that opened a bill (a party_item the cash reader, books-cash-docs, reads as a document with its payments) is left exactly as it is: never taken out twice
  const asDocument = LINES.map((line) => (line.entry_id === 'E7' ? Object.assign({}, line, { is_document: true }) : line));
  eq(MovedIn.classify(asDocument.filter((line) => line.entry_id === 'E7'), kit, true).kind, 'document', 'cash: an entry that opened a bill is the cash reader\'s document');
  eq(MovedIn.classify(asDocument.filter((line) => line.entry_id === 'E7'), kit, false).kind, 'output', 'accrual: the same entry counts on its own date');
  got = await run(true, asDocument);
  eq([got.labels['1A'], got.labels['1B'], got.labels.G1, got.out.moved_in.waiting.count], [3500, 2900, 38500, 0], 'cash + document: left to the cash reader (1A 35.00 here: the reader is not in this unit), nothing counted as waiting');

  got = await run(false, LINES, [{ code: '2200', role: 'gst_collected', name: 'app', dr_minor: 0, cr_minor: 4000 }, { code: '2210', role: 'gst_paid', name: 'app', dr_minor: 700, cr_minor: 0 }]);
  eq([got.labels['1A'], got.labels['1B']], [7500, 3600], 'mixed shop: app GST 40.00 + 7.00 kept, moved-in read once (1A 75.00, 1B 36.00)');

  const rows = plainRows(), frozen = JSON.stringify(rows), real = Store.movedInLines;
  Store.movedInLines = async () => []; Store.postedPurchaseLines = async () => [];
  const none = await MovedIn.relabel(handleOf(false), 'shop', CTX, '2026-10-01', '2026-12-31', rows);
  Store.movedInLines = real;
  eq([none, JSON.stringify(rows)], [null, frozen], 'a shop with nothing moved in is read exactly as before');
  // refusal-path: a pack that is not single-head (India reads documents, not these rows) is never read here, the store is not asked
  const IN = require('../lib/reg-in');
  let asked = 0;
  Store.movedInLines = async () => { asked++; return LINES; }; Store.postedPurchaseLines = async () => [];
  const inRows = plainRows(), inFrozen = JSON.stringify(inRows);
  eq([await MovedIn.relabel(handleOf(false), 'shop', { pack: IN, chart: [] }, '2026-10-01', '2026-12-31', inRows), asked, JSON.stringify(inRows)], [null, 0, inFrozen], 'refusal-path: a multi-head pack is left alone and the store is not asked');
  Store.movedInLines = real;
  // fail-closed: a line the reader cannot place holds the whole entry out, it is never counted by a guess
  const odd = [L('Q1', 'bank', 11, 0), Object.assign(L('Q1', 'sales', 0, 10), { nature: 'mystery' }), L('Q1', 'gst', 0, 1)];
  eq(MovedIn.classify(odd, kit, false).kind, 'undecided', 'fail-closed: an unknown ledger nature is held out, not counted');
  // the store reader: one trip, the prefix as a LIKE, openings left out, a % or _ in the prefix escaped (never a wildcard)
  const seen = [], fakeDb = { query: async (sql, params) => { seen.push({ sql, params }); return { rows: [] }; } };
  await require('../lib/books-store-movedin').movedInLines(fakeDb, 'shop', '2026-10-01', '2026-12-31', 'movein-gl:');
  eq([seen.length, seen[0].params[3], /is_opening IS NOT TRUE/.test(seen[0].sql), /source_ref LIKE \$4/.test(seen[0].sql)], [1, 'movein-gl:%', true, true], 'the store reader: one trip, the prefix as a LIKE, openings left out');
  await require('../lib/books-store-movedin').movedInLines(fakeDb, 'shop', '2026-10-01', '2026-12-31', '50%_off');
  eq(seen[1].params[3], '50\\%\\_off%', 'the store reader: a % or _ in the prefix is escaped, never a wildcard');
  console.log('bas-from-import-1: ' + n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
