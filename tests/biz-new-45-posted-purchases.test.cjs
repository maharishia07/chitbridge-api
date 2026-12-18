// @guard
'use strict';
/**
 * tests/biz-new-45-posted-purchases.test.cjs — BIZ-new-5 (16 Dec 2026, business re-run on a made-up AU shop): a purchase POSTED AFTER the move-in on a role-less (moved-in) expense ledger reaches G11 / G10,
 * by the SAME reading as a moved-in one (books-movedin-tax.putPurchasesBack, keyed on the entry's GST input line) — and BIZ-new-4: GET /pl and the Overview tag the gross-profit rows through ONE helper.
 * HAND (AU, A$, period 2026-Q1 = Jul-Sep 2026, before the 1 Oct 2026 inclusive row so G10 / G11 are GST-EXCLUSIVE, reg-au G10_G11_ROWS):
 *   N1 Dr Rent 6000 (no role) 400.00 + Dr GST paid 40.00 / Cr bank 440.00      -> G11 400.00, 1B 40.00
 *   N2 Dr Equipment 1500 (no role, group non_current_assets) 2,000.00 + GST 200.00 -> G10 2,000.00, 1B +200.00
 *   N3 a BILL on the creditors control (cash basis): Dr Rent 300.00 + GST 30.00 / Cr Trade payables -> accrual G11 +300.00; on cash it is the cash reader's (left out here)
 *   M1 a moved-in contractor Dr 6100 100.00 + GST 10.00 / Cr bank                -> G11 +100.00 (the moved-in path, unchanged)
 *   accrual: G11 = 400 + 300 + 100 = 800.00 · G10 = 2,000.00 · 1B = 40 + 200 + 30 + 10 = 280.00 ; cash: G11 = 400 + 100 = 500.00
 * The SQL selector (no GST line = not selected; a wages-named ledger without GST is not selected) runs in tests/biz-new-45.realstack.cjs on a real Postgres through the real routes.
 * It goes red when: readPostedPurchases is unwired · the creditors skip is lost · a GST row is put back a second time · the gross-profit rows are tagged by a second helper.
 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const Store = require('../lib/books-store'), MovedIn = require('../lib/books-movedin-tax'), AU = require('../lib/reg-au').previous.find((pack) => pack.version === '1.0.12') /* AU 1.0.12 as released: the gst_line row, exclusive before 1 Oct 2026; 1.0.13 reads GST-free by code (g11-gst-free-1217.test.cjs) */;
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const GROUP = (key) => require('../lib/books-engines').groupCode(AU.groups.find((item) => item.code === key));
const A = {
  bank: ['1100', 'Bank', 'bank', 'asset', null], gst: ['2210', 'GST paid', 'gst_paid', 'liability', null], rent: ['6000', 'Rent or Lease', null, 'expense', null], equip: ['1500', 'Equipment', null, 'asset', GROUP('non_current_assets')],
  ap: ['2000', 'Trade payables', 'creditors', 'liability', null], contractor: ['6100', 'Contractor', null, 'expense', null]
};
const L = (entry, key, dr, cr, extra) => Object.assign({ entry_id: entry, code: A[key][0], name: A[key][1], role: A[key][2], nature: A[key][3], group_code: A[key][4], dr_minor: Math.round(dr * 100), cr_minor: Math.round(cr * 100), is_money: key === 'bank', is_document: false }, extra || {});
const POSTED = [
  L('N1', 'rent', 400, 0), L('N1', 'gst', 40, 0), L('N1', 'bank', 0, 440),
  L('N2', 'equip', 2000, 0), L('N2', 'gst', 200, 0), L('N2', 'bank', 0, 2200),
  L('N3', 'rent', 300, 0, { is_document: true }), L('N3', 'gst', 30, 0, { is_document: true }), L('N3', 'ap', 0, 330, { is_document: true })
];
const MOVED = [L('M1', 'contractor', 100, 0), L('M1', 'gst', 10, 0), L('M1', 'bank', 0, 110)];
/** the return's plain rows by ledger code (what movementsBetween leaves before the relabel): the role-less ledgers carry role null */
const plainRows = (lines) => { const by = new Map(); lines.forEach((l) => { const r = by.get(l.code) || { code: l.code, role: l.role, name: l.name, dr_minor: 0, cr_minor: 0 }; r.dr_minor += l.dr_minor; r.cr_minor += l.cr_minor; by.set(l.code, r); }); return Array.from(by.values()); };
const handleOf = (cash) => ({ query: async () => ({ rows: [{ tax_registration: { asked: cash ? { basis: 'cash' } : {} } }] }) });
const minorsOf = (labels) => Object.fromEntries(Object.keys(labels).map((code) => [code, labels[code].minor]));
const run = async (pack, period, start, cash, moved, posted) => {
  const realM = Store.movedInLines, realP = Store.postedPurchaseLines; let asked = 0;
  Store.movedInLines = async () => moved; Store.postedPurchaseLines = async () => { asked++; return posted; };
  try {
    const rows = plainRows(moved.concat(posted)), out = await MovedIn.relabel(cash ? handleOf(true) : handleOf(false), 'shop', { pack, chart: [] }, start, start.slice(0, 4) + '-12-31', rows);
    return { rows, out, asked, labels: minorsOf(pack.returns.bas({ period, simpler: false }, rows.filter((row) => row.role)).labels) };
  } finally { Store.movedInLines = realM; Store.postedPurchaseLines = realP; }
};
(async () => {
  const acc = await run(AU, '2026-Q1', '2026-07-01', false, MOVED, POSTED);
  eq([acc.labels.G11, acc.labels.G10, acc.labels['1B']], [80000, 200000, 28000], 'accrual: G11 800.00 · G10 2,000.00 · 1B 280.00 (the GST rows are read once, by their own role)');
  const cash = await run(AU, '2026-Q1', '2026-07-01', true, MOVED, POSTED);
  eq([cash.labels.G11, cash.labels.G10], [50000, 200000], 'cash: the open bill N3 is not read at its date (G11 500.00)');
  const sumOf = (code) => acc.rows.filter((row) => row.code === code).reduce((sum, row) => sum + row.dr_minor - row.cr_minor, 0);
  eq([sumOf('6000'), sumOf('1500')], [70000, 200000], 'the Ledger page reads one row per code: the role-less debit is shown once');
  eq(acc.out.moved_in.expense.ties, true, 'the moved-in expense tie is on moved-in lines only and still holds');
  const only = await run(AU, '2026-Q1', '2026-07-01', false, [], POSTED);
  eq([only.out, only.labels.G11], [null, 70000], 'no moved-in entry: no moved_in block, the posted purchases are still read (G11 400 + 300)');
  const before = await run(AU, '2025-Q2', '2025-04-01', false, [], POSTED);
  eq([before.asked, before.labels.G11], [0, 0], 'a period before the pack row (Apr-Jun 2025): the posted reader is not asked, read as before');
  /* the CURRENT pack (AU 1.0.13) stays guarded: N1 alone (rent 400.00 + GST 40.00) reads G11 400.00 GST-exclusive under 1.0.12 and 440.00 GST-inclusive under 1.0.13; G10 0; 1B 40.00 */
  const CURRENT = require('../lib/reg-au'), N1 = POSTED.filter((line) => line.entry_id === 'N1');
  const old = await run(AU, '2026-Q1', '2026-07-01', false, [], N1), now = await run(CURRENT, '2026-Q1', '2026-07-01', false, [], N1);
  eq([CURRENT.version, old.labels.G11, old.labels.G10, old.labels['1B']], ['1.0.14', 40000, 0, 4000], 'AU 1.0.12 as released: G11 400.00 exclusive, G10 0, 1B 40.00');
  eq([now.labels.G11, now.labels.G10, now.labels['1B']], [44000, 0, 4000], 'AU 1.0.13: G11 440.00 inclusive (400.00 + 40.00), G10 0, 1B 40.00');
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-movedin-tax.js'), 'utf8');
  assert.ok(/readPostedPurchases\(state, posted, cash\)/.test(src) && /putPurchasesBack\(\{ \.\.\.state/.test(src), 'the posted reader runs the ONE purchase reader'); n++;
  // BIZ-new-4: the P&L route and the Overview tag the gross-profit rows through ONE helper
  const routes = fs.readFileSync(path.join(__dirname, '..', 'routes', 'books.js'), 'utf8'), mis = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-mis.js'), 'utf8');
  assert.ok(routes.includes('taggedFlat(profitLoss.income, out.classCodes)') && mis.includes('taggedFlat(lines, classCodes)'), 'both readers use taggedFlat'); n++;
  const { taggedFlat } = require('../lib/books-bs-shape'), Period = require('../lib/books-report-period');
  const codes = { sales: new Set(['4000', '4010']), cost: new Set(['5000']) };
  const inc = [{ label: 'Revenue', accounts: [{ code: '4000', name: 'Sales', role: 'sales', amount_minor: 60000 }, { code: '4010', name: 'Gross Receipts', role: null, amount_minor: 830000 }, { code: '4900', name: 'Interest', role: null, amount_minor: 5000 }] }];
  const exp = [{ label: 'Cost of sales', accounts: [{ code: '5000', name: 'Cost of sales', role: null, amount_minor: 70000 }, { code: '6000', name: 'Rent', role: null, amount_minor: 40000 }] }];
  const g = Period.grossOf(taggedFlat(inc, codes), taggedFlat(exp, codes), 'AUD');
  eq([g.sales_minor, g.cost_of_sales_minor, g.gross_profit_minor], [890000, 70000, 820000], 'gross profit: sales 8,900.00 (Sales 600 + Gross Receipts 8,300) less cost 700.00 = 8,200.00; interest and rent left out');
  const bare = Period.grossOf(taggedFlat(inc, { sales: new Set(), cost: new Set() }), taggedFlat(exp, { sales: new Set(), cost: new Set() }), 'AUD');
  eq([bare.sales_minor, bare.cost_of_sales_minor, bare.gross_profit_minor], [60000, 0, 60000], 'untagged (the bug): by role alone sales 600.00 only, the 8,300.00 and the cost are missed');
  eq(Period.grossOf(taggedFlat([inc[0] && { accounts: [{ code: '4900', role: null, amount_minor: 5 }] }], codes), [], 'AUD'), null, 'no Sales-class ledger at all: no gross profit');
  console.log('biz-new-45: ' + n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
