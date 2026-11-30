/**
 * acc290-g3-by-kind.test.cjs — ACC-290 (2026-11-29): BAS G3 (and G4) follow the LINE'S stated kind, as G2 follows a stated export (RW1-08). One reader (books-period-taxed.moveStatedExports).
 * Hand case (A$, AU, Q2 2026-10-01..12-31): a bill of ONE 0% line, stated gst_free, A$100.00, posted on 4000 Sales (an old posting, or a chart that had no 4020 then). Dr Customers 100.00 / Cr 4000 100.00.
 *   before: G1 100.00 · G2 0 · G3 0 · G4 0 · 1A 0 · taxable base 100.00 (the GST-free sale is read as taxable: the bug).   after: G1 100.00 · G3 100.00 · G4 0 · 1A 0 (G1 does not move).
 * Guards (critic a0ecb40f): a 0% line with NO kind is never guessed into G3; a chit with a kinded and a kindless 0% item stays on 4000; a multi-chit entry (day close) stays; a stated export is G2 only (never twice);
 * a reversal nets to 0; a chart with no sales_gst_free ledger reads as before. Moonee/Banksia-shaped movement (0% already on 4020, nothing 0% on 4000) reads the same with the reader on.
 * Run: node tests/acc290-g3-by-kind.test.cjs      CARD 14-accounting/README
 */
'use strict';
/* the shipped AU pack now reads the books for bad-debt adjustments (ACC-418, engines v1.110.15): an empty book answers zero */
const NO_ADJ = { query: async () => ({ rows: [{ dr_minor: 0, cr_minor: 0 }] }) };
const assert = require('assert');
const M = require('./support/books-memory.cjs');
const Store = require('../lib/books-store');
const Taxed = require('../lib/books-period-taxed');
const E = require('../lib/books-engines');
const au = E.packs().packFor('AU');
const SHOP = 'shop-1', S = M.create(), T = M.fakeDb.T;
const chart = [{ code: '4000', role: 'sales', name: 'Sales' }, { code: '4010', role: 'sales_export', name: 'Export sales' }, { code: '4020', role: 'sales_gst_free', name: 'GST-free sales' }, { code: '4030', role: 'sales_input_taxed', name: 'Input taxed sales' }];
T.accounts.push({ account_id: 'a4000', entity_id: SHOP, code: '4000', role: 'sales', nature: 'income' });
let n = 0;
function post(chit, opts) { /* one entry, one 0% line on 4000, rate 0; opts.cr amount, opts.rev true = a reversal (dr) */
  const id = 'e' + (++n);
  T.entries.push({ entry_id: id, entity_id: SHOP, posting_date: '2026-11-10', is_opening: false, source_chit_id: chit ? chit.chit_id : null, source_chit_ids: (opts && opts.ids) || null });
  T.lines.push({ entry_id: id, entity_id: SHOP, account_id: 'a4000', dr_minor: opts && opts.rev ? opts.cr : 0, cr_minor: opts && opts.rev ? 0 : opts.cr, tax_rate: '0' });
}
const chit = (id, items, cb) => { const c = { chit_id: id, entity_id: SHOP, business_json: { invoice: { ItemList: items, _cb: cb } } }; T.chits.push(c); return c; };
const item = (rate) => ({ GstRt: rate, AssAmt: 100 });
const movement = (extra) => [{ code: '4000', role: 'sales', dr_minor: 0, cr_minor: 10000 }].concat(extra || []);
const bas = (rows) => au.returns.bas({ period: '2026-Q2', simpler: false }, rows).labels;
const read = async (ch) => { const rows = movement(); await Taxed.addTaxedRows(NO_ADJ, SHOP, { pack: au, chart: ch || chart }, '2026-10-01', '2026-12-31', rows); return rows; };
(async () => {
  const real = Store.statedExportLines, realIncome = Store.taxedIncomeLines;
  Store.statedExportLines = S.statedExportLines; Store.taxedIncomeLines = async () => [];
  /* hand case: stated gst_free */
  const a = chit('c1', [item(0)], { kinds: [{ line: 0, kind: 'gst_free' }] }); post(a, { cr: 10000 });
  const before = bas(movement()), rows = await read(), after = bas(rows);
  assert.strictEqual(before.G3.minor, 0, 'before: G3 0 (the bug)');
  assert.strictEqual(after.G3.minor, 10000, 'after: G3 100.00');
  assert.strictEqual(after.G1.minor, before.G1.minor, 'G1 does not move'); assert.strictEqual(after.G4.minor, 0); assert.strictEqual(after['1A'].minor, 0);
  /* a reversal in the same period nets G3 to 0 */
  post(a, { cr: 10000, rev: true });
  const net = movement([{ code: '4000', role: 'sales', dr_minor: 10000, cr_minor: 0 }]); net[0].cr_minor = 0; /* the ledger movement nets to 0 */
  net.length = 1; const rr = [{ code: '4000', role: 'sales', dr_minor: 0, cr_minor: 0 }]; await Taxed.addTaxedRows(NO_ADJ, SHOP, { pack: au, chart }, '2026-10-01', '2026-12-31', rr);
  assert.strictEqual(bas(rr).G3.minor, 0, 'a reversal nets G3 to 0'); assert.strictEqual(bas(rr).G1.minor, 0);
  T.entries.length = 0; T.lines.length = 0; T.chits.length = 0;
  /* no kind: never guessed */
  post(chit('c2', [item(0)], {}), { cr: 10000 });
  assert.strictEqual(bas(await read()).G3.minor, 0, 'a 0% line with no kind is not G3 (needs_answer asks)');
  T.entries.length = 0; T.lines.length = 0; T.chits.length = 0;
  /* kinded + kindless 0% item in one chit: stays */
  post(chit('c3', [item(0), item(0)], { kinds: [{ line: 0, kind: 'gst_free' }] }), { cr: 10000 });
  assert.strictEqual(bas(await read()).G3.minor, 0, 'a chit with a kindless 0% item is not guessed');
  T.entries.length = 0; T.lines.length = 0; T.chits.length = 0;
  /* day close / multi-chit entry: stays */
  post(chit('c4', [item(0)], { kinds: [{ line: 0, kind: 'gst_free' }] }), { cr: 10000, ids: ['c4', 'c9'] });
  assert.strictEqual(bas(await read()).G3.minor, 0, 'an entry covering two chits is not read by one chit');
  T.entries.length = 0; T.lines.length = 0; T.chits.length = 0;
  /* stated export plus a gst_free line: the export reader owns it, never twice (G2 only) */
  post(chit('c5', [item(0), item(0)], { export: 'stated', kinds: [{ line: 0, kind: 'gst_free' }, { line: 1, kind: 'gst_free' }] }), { cr: 10000 });
  const both = bas(await read()); assert.strictEqual(both.G3.minor, 0, 'an export is not also G3'); assert.strictEqual(both.G2.minor, 10000, 'it is G2 once');
  T.entries.length = 0; T.lines.length = 0; T.chits.length = 0;
  /* input taxed → G4 */
  post(chit('c6', [item(0)], { kinds: [{ line: 0, kind: 'input_taxed' }] }), { cr: 10000 });
  const it = bas(await read()); assert.strictEqual(it.G4.minor, 10000, 'input_taxed reads G4'); assert.strictEqual(it.G3.minor, 0);
  /* a chart with no sales_gst_free ledger reads as before */
  T.entries.length = 0; T.lines.length = 0; T.chits.length = 0;
  post(chit('c7', [item(0)], { kinds: [{ line: 0, kind: 'gst_free' }] }), { cr: 10000 });
  const plain = await read(chart.filter((x) => x.role !== 'sales_gst_free')); assert.strictEqual(plain.length, 1, 'no ledger, no move');
  /* Banksia / Moonee shape: nothing 0% on 4000 → rows and boxes identical */
  T.entries.length = 0; T.lines.length = 0; T.chits.length = 0;
  const moonee = [{ code: '4000', role: 'sales', dr_minor: 0, cr_minor: 3895000 }, { code: '4020', role: 'sales_gst_free', dr_minor: 0, cr_minor: 693000 }, { code: '2200', role: 'gst_collected', dr_minor: 4000, cr_minor: 390000 }];
  const copy = JSON.parse(JSON.stringify(moonee)); await Taxed.addTaxedRows(NO_ADJ, SHOP, { pack: au, chart }, '2026-10-01', '2026-12-31', copy);
  assert.deepStrictEqual(bas(copy), bas(moonee), 'Moonee/Banksia-shaped figures do not change'); assert.strictEqual(bas(copy).G3.minor, 693000);
  Store.statedExportLines = real; Store.taxedIncomeLines = realIncome;
  console.log('acc290-g3-by-kind: passed'); console.log('4 checks'); /* the guards runner reads the last "<n> checks" line */
})().catch((e) => { console.error(e); process.exit(1); });
