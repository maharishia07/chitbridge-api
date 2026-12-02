// @guard
'use strict';
/**
 * tests/w40-g1-drill-taxed-other.test.cjs — W-40 (sit-au cb-business run, 2 Dec 2026): the BAS G1 drill-down summed to 200.00 less than the box. GST-taxed income on a non-sales ledger (4290 Sundry income)
 * is in G1 by the synthetic role sales_taxed_other (books-period-taxed.addTaxedRows) but boxesOf listed ledgers by chart role only, so 4290 was missing from the drill.
 * OWNS      both directions: a line in G1 is in the drill (drill sum = G1, split_ok true); a 4290 line with no GST (not read by taxedIncomeLines) is in neither. MUTATION: boxesOf without its rows argument → split_ok false, drill 200.00 short.
 * CALLED BY scripts/guards.cjs · CI. No database: a handle answering taxedIncomeLines by its SQL, zero for every other read.
 * ⭐ A mismatch is reported, never recomputed: two CARRIED totals (the box, its ledgers' sum).
 * TRACE     docs/one-figure/bas-g1-drill.json (the figure record that names this test)
 * CARD      14-accounting/README
 */
const assert = require('assert');
const AU = require('../lib/reg-au'), Taxed = require('../lib/books-period-taxed'), Split = require('../lib/books-return-split'), Period = require('../lib/books-period'), GR = require('../lib/gst-returns');
const code = (role) => String(AU.ledgers.find((a) => a.role === role).code);
const chart = (AU.ledgers || []).map((a) => ({ code: String(a.code), name: a.name, role: a.role, is_group: !!a.is_group }));
const handleWith = (taxedLines) => ({ query: async (sql) => ({ rows: /nature = 'income'/.test(sql) ? taxedLines : [{ dr_minor: 0, cr_minor: 0 }] }) });
const sundry = '4290';
async function run(taxedLines, withRows) {
  const rows = [
    { code: code('sales'), role: 'sales', dr_minor: 0, cr_minor: 100000 }, /* sale 1,100.00 incl GST: sales 1,000.00 + GST 100.00 */
    { code: code('gst_collected'), role: 'gst_collected', dr_minor: 0, cr_minor: 10000 },
    { code: sundry, role: 'other_income', dr_minor: 0, cr_minor: 20000 } /* the plain Sundry income movement: in no G1 role */
  ];
  if (taxedLines.length) rows.push({ code: code('gst_collected'), role: 'gst_collected', dr_minor: 0, cr_minor: 2000 });
  await Taxed.addTaxedRows(handleWith(taxedLines), 'E1', { pack: AU, chart: [] }, '2026-11-01', '2026-11-30', rows);
  const filed = GR.returnFor(AU, '2026-11', rows, { simpler: false });
  const listed = withRows ? Period.boxesOf(chart, filed.boxes, rows) : Period.boxesOf(chart, filed.boxes);
  const boxes = Split.splitBoxes(GR.returnFor, AU, '2026-11', rows, { simpler: false }, listed, 'AUD');
  return { g1: filed.boxes.find((b) => b.code === 'G1'), drill: boxes.find((b) => b.code === 'G1') };
}
const sumOf = (box) => box.accounts.reduce((t, x) => t + (x.amount_minor || 0), 0);
(async () => {
  const taxed = [{ code: sundry, dr_minor: 0, cr_minor: 20000 }];
  const withGst = await run(taxed, true), noGst = await run([], true), undone = await run(taxed, false);
  assert.ok(withGst.drill.accounts.some((x) => x.code === sundry), 'a line in G1 appears in the drill');
  assert.strictEqual(sumOf(withGst.drill), withGst.g1.amount_minor, 'drill sum = G1');
  assert.strictEqual(withGst.drill.split_ok, true);
  assert.strictEqual(withGst.g1.amount_minor - noGst.g1.amount_minor, 22000, 'the taxed 200.00 and its 20.00 GST are in G1');
  assert.ok(!noGst.drill.accounts.some((x) => x.code === sundry), 'a line not in G1 does not appear in the drill');
  assert.strictEqual(noGst.drill.split_ok, true);
  assert.strictEqual(undone.drill.split_ok, false, 'MUTATION: without the rows argument the drill is short and says so');
  console.log('   ok  w40: G1 ' + withGst.g1.amount_minor + ' = drill ' + sumOf(withGst.drill) + '; no-GST line in neither; mutation red');
})().catch((e) => { console.error('   FAIL ' + (e && e.stack)); process.exitCode = 1; });
