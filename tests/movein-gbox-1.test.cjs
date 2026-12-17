// @guard
// tests/movein-gbox-1.test.cjs — MOVEIN-GBOX-1 (16 Dec 2026): the BAS reads the purchases a practice MOVED IN. An imported expense ledger has no role, so G11 read none of it; an imported fixed asset has none, so G10 read none.
// The key is the posted GST input line of the entry (never the ledger's name or group): wages, depreciation and bank fees carry none and never enter. The pack's dated row `returns.movedin_purchases` (AU 1.0.12) switches it on and names the roles.
// Hand case (AU, all A$, one GST input ledger 2210 role gst_paid, imported ledgers carry NO role):
//   G1 contractor     Dr 6100 1,000.00 · Dr GST 100.00 · Cr bank                  read: G11 +1,000.00, 1B +100.00
//   G2 refund         Dr bank 55.00 · Cr 6100 50.00 · Cr GST 5.00                  read: G11 -50.00 (a credit nets), 1B -5.00
//   G3 wages          Dr 6200 500.00 · Cr bank · a GST line at 0.00 (QuickBooks payroll) out (a zero GST line is no GST line: never G11)
//   G4 depreciation   Dr 6300 80.00 · Cr 1590 accumulated depreciation 80.00       out (no GST line)
//   G5 equipment      Dr 1500 2,000.00 (group non_current_assets) · Dr GST 200.00  read: G10 +2,000.00, its GST tagged capital
//   G6 stock          Dr 1400 300.00 (group current_assets) · Dr GST 30.00         base in neither G10 nor G11 (counted: asset_unread), its GST in 1B
//   G7 mixed          Dr 6100 40.00 · Dr 1500 400.00 · Dr GST 44.00                one GST line, capital: the 40.00 expense is NOT put back (counted), G10 +400.00
//   G8 plain purchase Dr 5000 (role purchases) 100.00 · Dr GST 10.00               read by its own role (not twice)
// EXCLUSIVE period (2025-Q2, FY25-26, before the 1 Oct 2026 inclusive row): G11 = 950.00 + 100.00 = 1,050.00 · G10 = 2,000.00 + 400.00 = 2,400.00 · 1B = 100 - 5 + 200 + 30 + 44 + 10 = 379.00
// INCLUSIVE period (2026-Q2): capital GST = 200 + 44 = 244.00 · G10 = 2,400.00 + 244.00 = 2,644.00 · G11 = 1,050.00 + (379.00 - 244.00) = 1,185.00 · G10 + G11 = 3,829.00 = purchases 3,450.00 + 1B 379.00
// EXPENSE TIE (carried totals): all expense lines 1,670.00 = read 1,050.00 + not read 40.00 + other 580.00 (wages 500 + depreciation 80).
const assert = require('assert');
const Store = require('../lib/books-store');
const MovedIn = require('../lib/books-movedin-tax');
const AU = require('../lib/reg-au').previous.find((pack) => pack.version === '1.0.12') /* AU 1.0.12 as released: the gst_line row, exclusive before 1 Oct 2026; 1.0.13 reads GST-free by code (g11-gst-free-1217.test.cjs) */;
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const GROUP = (key) => require('../lib/books-engines').groupCode(AU.groups.find((item) => item.code === key)); // the code a real AU chart holds the group under (G1000), never the pack's key
const A = {
  bank: ['1100', 'Bank', 'bank', 'asset', null], gst: ['2210', 'GST paid', 'gst_paid', 'liability', null], contractor: ['6100', 'Contractor Expenses', null, 'expense', null], wages: ['6200', 'Wages', null, 'expense', null],
  deprec: ['6300', 'Depreciation', null, 'expense', null], accdep: ['1590', 'Accumulated depreciation', null, 'asset', GROUP('non_current_assets')], equip: ['1500', 'Equipment', null, 'asset', GROUP('non_current_assets')],
  stock: ['1400', 'Stock', null, 'asset', GROUP('current_assets')], purch: ['5000', 'Purchases', 'purchases', 'expense', null]
};
const L = (entry, key, dr, cr) => ({ entry_id: entry, code: A[key][0], name: A[key][1], role: A[key][2], nature: A[key][3], group_code: A[key][4], dr_minor: Math.round(dr * 100), cr_minor: Math.round(cr * 100), is_money: key === 'bank' });
const LINES = [
  L('G1', 'contractor', 1000, 0), L('G1', 'gst', 100, 0), L('G1', 'bank', 0, 1100),
  L('G2', 'bank', 55, 0), L('G2', 'contractor', 0, 50), L('G2', 'gst', 0, 5),
  L('G3', 'wages', 500, 0), L('G3', 'gst', 0, 0), L('G3', 'bank', 0, 500),
  L('G4', 'deprec', 80, 0), L('G4', 'accdep', 0, 80),
  L('G5', 'equip', 2000, 0), L('G5', 'gst', 200, 0), L('G5', 'bank', 0, 2200),
  L('G6', 'stock', 300, 0), L('G6', 'gst', 30, 0), L('G6', 'bank', 0, 330),
  L('G7', 'contractor', 40, 0), L('G7', 'equip', 400, 0), L('G7', 'gst', 44, 0), L('G7', 'bank', 0, 484),
  L('G8', 'purch', 100, 0), L('G8', 'gst', 10, 0), L('G8', 'bank', 0, 110)
];
/** the return's plain rows: the movement of every ledger by code, the role-less ones with role null (exactly what movementsBetween leaves) */
const plainRows = () => {
  const by = new Map();
  LINES.forEach((line) => { const row = by.get(line.code) || { code: line.code, role: line.role, name: line.name, dr_minor: 0, cr_minor: 0 }; row.dr_minor += line.dr_minor; row.cr_minor += line.cr_minor; by.set(line.code, row); });
  return Array.from(by.values());
};
const handleOf = (cash) => ({ query: async () => ({ rows: [{ tax_registration: { asked: cash ? { basis: 'cash' } : {} } }] }) });
const handle = handleOf(false);
const minorsOf = (labels) => Object.fromEntries(Object.keys(labels).map((code) => [code, labels[code].minor]));
const run = async (pack, period, start, cash) => {
  const real = Store.movedInLines; Store.movedInLines = async () => LINES; Store.postedPurchaseLines = async () => [];
  try {
    const rows = plainRows(), out = await MovedIn.relabel(cash ? handleOf(true) : handle, 'shop', { pack, chart: [] }, start, start.slice(0, 4) + '-12-31', rows);
    return { rows, out, labels: minorsOf(pack.returns.bas({ period, simpler: false }, rows).labels) };
  } finally { Store.movedInLines = real; }
};
(async () => {
  assert.ok(AU.returns.movedin_purchases, 'the AU pack names the dated row (adopt engines 1.0.12)'); n++;
  const exclusive = await run(AU, '2025-Q2', '2025-10-01');
  eq([exclusive.labels.G11, exclusive.labels.G10, exclusive.labels['1B']], [105000, 240000, 37900], 'exclusive: G11 1,050.00 · G10 2,400.00 · 1B 379.00');
  const inclusive = await run(AU, '2026-Q2', '2026-10-01');
  eq([inclusive.labels.G11, inclusive.labels.G10, inclusive.labels['1B']], [118500, 264400, 37900], 'inclusive: G11 1,185.00 · G10 2,644.00 · 1B 379.00');
  eq(inclusive.labels.G10 + inclusive.labels.G11, 345000 + inclusive.labels['1B'], 'G10 + G11 = purchases 3,450.00 + 1B: nothing read twice, nothing dropped');
  // both directions: what never enters
  const codesOf = (role) => exclusive.rows.filter((row) => row.role === role).map((row) => row.code).sort();
  eq([codesOf('purchases_other'), codesOf('ppe_other')], [['6100'], ['1500']], 'only the ledgers that carry a GST line are put back: wages 6200, depreciation 6300 and the stock ledger 1400 are not rows');
  eq(codesOf('purchases_other').filter((code) => codesOf('ppe_other').includes(code)), [], 'no ledger code is read into both G10 and G11');
  // the Ledger page's reconciling view sums every row of a code: the debit shows ONCE (the plain role-less row gave its line up)
  const sumOf = (code) => exclusive.rows.filter((row) => row.code === code).reduce((sum, row) => sum + row.dr_minor - row.cr_minor, 0);
  eq([sumOf('6100'), sumOf('1500')], [99000, 240000], 'one row per ledger sums to its movement (6100: 1,000 - 50 + 40 = 990.00 with the mixed 40.00 left in its plain row; 1500: 2,400.00)');
  // the expense tie: one total over every moved-in expense line against its three carried parts
  const tie = exclusive.out.moved_in.expense;
  eq([tie.total_minor, tie.read_minor, tie.not_read_minor, tie.other_minor, tie.ties], [167000, 105000, 4000, 58000, true], 'expense: 1,670.00 = read 1,050.00 + not read 40.00 + other 580.00');
  eq([exclusive.out.moved_in.asset_unread.count, exclusive.out.moved_in.asset_unread.net_minor, exclusive.out.moved_in.asset_unread.tax_minor], [2, 34000, -7400], 'unread, said in words: the stock (300.00) and the mixed entry\'s expense (40.00), their GST 74.00');
  eq(exclusive.out.moved_in.words.some((text) => /no purchase box/.test(text)), true, 'the words say it');
  // the pack row off (1.0.11, or a period before the row): read as before, nothing put back, nothing tagged capital
  const old = AU.previous.find((pack) => pack.version === '1.0.11');
  const off = await run(old, '2025-Q2', '2025-10-01');
  eq([off.labels.G11, off.labels.G10, off.rows.some((row) => row.role === 'purchases_other' || row.role === 'ppe_other')], [10000, 0, false], '1.0.11: G11 is the plain purchases ledger only (100.00), G10 0, no new row');
  eq([off.out.moved_in.expense.read_minor, off.out.moved_in.expense.ties], [0, true], 'row off: nothing read, and the tie still holds');
  const before = await run(AU, '2025-Q4', '2025-04-01');
  eq([before.labels.G11, before.labels.G10], [10000, 0], 'a period before the row (Apr-Jun 2025) is read as before');
  // the sentence a period before the row carries, once, in words
  eq(before.out.moved_in.words.filter((text) => /from 2025-07-01 on/.test(text)).length, 1, 'before the row: one plain sentence says moved-in purchases read from 2025-07-01 on');
  eq(exclusive.out.moved_in.words.some((text) => /from 2025-07-01 on/.test(text)), false, 'inside the row: no such sentence');
  // the cash basis: an entry paid directly (no debtors or creditors line) is read exactly as on accrual; nothing here is a document or a waiting bill
  const cash = await run(AU, '2025-Q2', '2025-10-01', true);
  eq([cash.labels.G11, cash.labels.G10, cash.labels['1B']], [exclusive.labels.G11, exclusive.labels.G10, exclusive.labels['1B']], 'cash basis: directly paid moved-in purchases read the same G11, G10 and 1B (no row carries a credit-wait role)');
  eq(exclusive.rows.filter((row) => ['purchases_other', 'ppe_other'].includes(row.role)).every((row) => row.account_role === undefined && row.adj === undefined), true, 'the new rows carry no account_role and no adjustment tag: the credit-wait re-tag cannot touch them');
  // the classifier: an imported fixed asset is capital only under the row
  const kit = MovedIn.kitOf(AU);
  eq(MovedIn.classify(LINES.filter((line) => line.entry_id === 'G5'), kit, false), { kind: 'input', capital: false }, 'row off for the kit: an imported asset is a plain asset');
  kit.capitalGroup = GROUP('non_current_assets');
  eq(MovedIn.classify(LINES.filter((line) => line.entry_id === 'G5'), kit, false), { kind: 'input', capital: true }, 'row on: the group the pack names makes it capital');
  console.log('movein-gbox-1: ' + n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
