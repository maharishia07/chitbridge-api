// @guard
'use strict';
/**
 * tests/g11-gst-free-1217.test.cjs — G11 counts GST-free and input-taxed purchases, on ROLE-LESS (moved-in or imported) ledgers too (AU pack 1.0.14, Athi 17 Dec 2026: "follow your recommendation on both G11 questions";
 * spec docs/country/AU-G11-GST-FREE-PURCHASES-2026-12-17.md). Each line is decided by its tax code: the line's own `tax_rate` (journal_line.tax_rate: a rate = taxable, '0' = stated with no GST = GST-free or input-taxed,
 * null = no code). GST-free / input-taxed COUNT; no code = HELD and ASKED, never guessed. G10 / G11 are GST-INCLUSIVE for every period (the 1 Oct 2026 exclusive row is withdrawn).
 * HAND (AU, A$, period 2026-Q1 = Jul-Sep 2026; imported ledgers carry NO role; GST paid ledger 2210 role gst_paid):
 *   C1 contractor   Dr 6100 1,000.00 + GST 100.00 / Cr bank 1,100.00             counted: G11 purchases 1,000.00 · 1B +100.00
 *   R1 refund       Dr bank 55.00 / Cr 6100 50.00 + GST 5.00                       a credit NETS: 6100 = 950.00 · 1B = 95.00
 *   W1 wages        Dr 6200 500.00 / Cr bank 500.00 + a GST line at 0.00          NOT counted (a zero GST line is no GST line; the wages line has no code: held)
 *   M1 mixed        Dr 6000 200.00 (expense) + Cr 4290 300.00 (income) + GST 20.00 held whole (undecided): its GST leaves 1B too
 *   X1 Rent, equity Dr 6900 "Rent" 150.00 nature EQUITY (an excluded group) + GST 15.00 / Cr bank: not a purchase, not counted, its GST leaves the box (a settlement)
 *   A1 asset        Dr 1500 Equipment 800.00 (group non_current_assets) / Cr bank, NO GST line: in neither G10 nor G11 (held and asked, like W1 and U1: three held entries)
 *   F1 GST-free     Dr 6300 Fresh food 300.00, tax_rate '0' / Cr bank 300.00      COUNTED: purchases_other +300.00 (GST-free, no GST line)
 *   U1 no code      Dr 6400 Subscriptions 120.00, tax_rate null / Cr bank          HELD and asked (no code): not counted
 *   P1 posted later Dr 6300 Fresh food 80.00, tax_rate '0' / Cr bank (an ordinary posting after the move-in on the same ledger)   COUNTED: +80.00
 *   P2 posted later Dr 6200 Wages 60.00, tax_rate null / Cr bank                                                                  NOT read (no code, never guessed)
 *   purchases_other = 1,000 - 50 + 300 + 80 = 1,330.00 · 1B = 100 - 5 = 95.00 · G10 = 0
 *   INCLUSIVE (every period): G11 = 1,330.00 + 95.00 = 1,425.00 · the same figure for 2025-Q2 (no exclusive row any more)
 *   EXPENSE TIE (carried totals, moved-in lines): all expense lines 1,000 - 50 + 500 + 200 + 300 + 120 = 2,070.00 = read 1,250.00 (C1, R1, F1) + not read 0 + other 820.00 (W1 500, M1 200, U1 120)
 * It goes red when: the tax_rate read is lost · wages with a 0.00 GST line count · an uncoded line is guessed · the excluded-group or asset line enters · the basis stays exclusive · the posted reader asks only for GST lines.
 * The pack under test is the adopted lib/reg-au (AU 1.0.14). Before the coordinator adopts engines 1.0.14 this file only says so and exits 0; set CB_G11_ENGINES=<engines>/src to run it against the engines checkout.
 */
const assert = require('assert'), path = require('path');
const Store = require('../lib/books-store'), MovedIn = require('../lib/books-movedin-tax');
const AU = process.env.CB_G11_ENGINES ? require(path.resolve(process.env.CB_G11_ENGINES, 'reg-au')) : require('../lib/reg-au');
if (AU.version < '1.0.14') { console.log('g11-gst-free-1217: DORMANT, AU ' + AU.version + ' is adopted (needs engines 1.0.14); set CB_G11_ENGINES to run'); process.exit(0); }
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const GROUP = (key) => require('../lib/books-engines').groupCode(AU.groups.find((item) => item.code === key));
const A = {
  bank: ['1100', 'Bank', 'bank', 'asset', null], gst: ['2210', 'GST paid', 'gst_paid', 'liability', null], contractor: ['6100', 'Contractor Expenses', null, 'expense', null], wages: ['6200', 'Wages', null, 'expense', null],
  rent: ['6000', 'Rent', null, 'expense', null], other: ['4290', 'Other income', null, 'income', null], rentEq: ['6900', 'Rent', null, 'equity', null], equip: ['1500', 'Equipment', null, 'asset', GROUP('non_current_assets')],
  food: ['6300', 'Fresh food', null, 'expense', null], subs: ['6400', 'Subscriptions', null, 'expense', null]
};
const L = (entry, key, dr, cr, rate) => ({ entry_id: entry, code: A[key][0], name: A[key][1], role: A[key][2], nature: A[key][3], group_code: A[key][4], dr_minor: Math.round(dr * 100), cr_minor: Math.round(cr * 100), is_money: key === 'bank', is_document: false, tax_rate: rate === undefined ? null : rate });
const MOVED = [
  L('C1', 'contractor', 1000, 0), L('C1', 'gst', 100, 0), L('C1', 'bank', 0, 1100),
  L('R1', 'bank', 55, 0), L('R1', 'contractor', 0, 50), L('R1', 'gst', 0, 5),
  L('W1', 'wages', 500, 0), L('W1', 'gst', 0, 0), L('W1', 'bank', 0, 500),
  L('M1', 'rent', 200, 0), L('M1', 'other', 0, 300), L('M1', 'gst', 20, 0), L('M1', 'bank', 80, 0),
  L('X1', 'rentEq', 150, 0), L('X1', 'gst', 15, 0), L('X1', 'bank', 0, 165),
  L('A1', 'equip', 800, 0), L('A1', 'bank', 0, 800),
  L('F1', 'food', 300, 0, '0'), L('F1', 'bank', 0, 300),
  L('U1', 'subs', 120, 0), L('U1', 'bank', 0, 120)
];
const POSTED = [L('P1', 'food', 80, 0, '0'), L('P1', 'bank', 0, 80), L('P2', 'wages', 60, 0), L('P2', 'bank', 0, 60)];
const plainRows = (lines) => { const by = new Map(); lines.filter((l) => !(l.dr_minor === 0 && l.cr_minor === 0)).forEach((l) => { const r = by.get(l.code) || { code: l.code, role: l.role, name: l.name, dr_minor: 0, cr_minor: 0 }; r.dr_minor += l.dr_minor; r.cr_minor += l.cr_minor; by.set(l.code, r); }); return Array.from(by.values()); };
const handle = { query: async () => ({ rows: [{ tax_registration: { asked: {} } }] }) };
const minorsOf = (labels) => Object.fromEntries(Object.keys(labels).map((code) => [code, labels[code].minor]));
const run = async (pack, period, start) => {
  const realM = Store.movedInLines, realP = Store.postedPurchaseLines;
  Store.movedInLines = async () => MOVED; Store.postedPurchaseLines = async () => POSTED;
  try {
    const rows = plainRows(MOVED.concat(POSTED)), out = await MovedIn.relabel(handle, 'shop', { pack, chart: [] }, start, start.slice(0, 4) + '-12-31', rows);
    return { rows, out, labels: minorsOf(pack.returns.bas({ period, simpler: false }, rows.filter((row) => row.role)).labels) };
  } finally { Store.movedInLines = realM; Store.postedPurchaseLines = realP; }
};
(async () => {
  const row = AU.returns.movedin_purchases[0];
  eq([row.value, row.status], ['tax_code', 'unconfirmed'], 'the pack row switches the tax-code reading on, unconfirmed (the ATO pages answered 403)');
  const now = await run(AU, '2026-Q1', '2026-07-01');
  eq([now.labels.G11, now.labels.G10, now.labels['1B']], [142500, 0, 9500], 'inclusive: G11 1,425.00 = purchases 1,330.00 + 1B 95.00 · G10 0 · 1B 95.00');
  const other = now.rows.filter((r) => r.role === 'purchases_other');
  eq(other.map((r) => [r.code, r.dr_minor - r.cr_minor]).sort(), [['6100', 95000], ['6300', 38000]], 'only 6100 (1,000 - 50) and 6300 (300 + 80) are rows: wages, rent-in-equity, asset, subscriptions are not');
  const old = await run(AU, '2025-Q2', '2025-10-01');
  eq(old.labels.G11, now.labels.G11, 'the same G11 for a period before 1 Oct 2026: the exclusive row is withdrawn, one basis for every period');
  // both directions: the counted and the held are named in the carried totals
  const tie = now.out.moved_in.expense;
  eq([tie.total_minor, tie.read_minor, tie.not_read_minor, tie.other_minor, tie.ties], [207000, 125000, 0, 82000, true], 'moved-in expense 2,070.00 = read 1,250.00 + not read 0 + other 820.00 (two carried totals tie)');
  eq(now.out.moved_in.no_tax_line.count, 3, 'W1 wages, U1 (no code) and A1 (an asset with no GST line) are held and asked: three entries in the held list, said in words');
  eq(now.out.moved_in.words.some((text) => /no GST line/.test(text)), true, 'the words say what is left out and why');
  eq([now.out.moved_in.undecided.count], [1], 'M1 (income and expense) stays held whole');
  // the same lines with the row on the old value (1.0.12 reading): the GST-free lines are not read
  const gstLine = Object.assign({}, AU, { returns: Object.assign({}, AU.returns, { movedin_purchases: [Object.assign({}, row, { value: 'gst_line' })] }) });
  const before = await run(gstLine, '2026-Q1', '2026-07-01');
  eq(before.rows.filter((r) => r.role === 'purchases_other').map((r) => [r.code, r.dr_minor - r.cr_minor]).sort(), [['6100', 95000]], 'row value gst_line: only the GST-line entries are read; F1 and P1 are not (the change is the pack row, not the reader)');
  console.log('g11-gst-free-1217: ' + n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
