/**
 * tests/acc418-bad-debt.test.cjs — ACC-418: lib/books-bad-debt reads the GST ACTUALLY charged on the invoice a write-off (or its recovery) names, from the invoice's own posted tax lines.
 * OWNS      the hand figures: invoice 90.00 + GST 9.00 = 99.00 → { gross 9900, tax 900 }; a mixed invoice 120.00 with GST 5.00 → { 12000, 500 } (never 1/11); no ref, a ref with no tax line, or a pack with no badDebt row leaves the event as it was
 * CALLED BY scripts/guards.cjs · CI. No database: a stand-in handle answers the one statement.
 * FLOW      (handle, entity, pack, event) → { event, note }
 * CARD      14-accounting/README
 * MIN unit-per-rule · MIN fail-closed
 */
'use strict';
const assert = require('assert');
const bad = require('../lib/books-bad-debt');
let checks = 0;
const ok = (name, got, want) => { assert.deepStrictEqual(got, want, name); checks++; console.log('   ok   ' + name); };
const CHIT = '0a1b2c3d-0000-4000-8000-000000000001';
const handle = (rows) => ({ query: async () => ({ rows }) });
const PACK = { tax: { badDebt: { head: 'gst' } }, taxLedgers: { gst: { output: 'gst_collected', input: 'gst_paid' } } };
const NO_ROW = { tax: {}, taxLedgers: PACK.taxLedgers };
(async () => {
  const h99 = handle([{ chit_id: CHIT, role: 'gst_collected', minor: '-900' }, { chit_id: CHIT, role: 'debtors', minor: '9900' }]);
  ok('invoice 90.00 + GST 9.00: gross 99.00, tax 9.00', await bad.invoiceOf(h99, 'E1', PACK, CHIT), { gross_minor: 9900, tax_minor: 900 });
  const mixed = handle([{ chit_id: CHIT, role: 'gst_collected', minor: '-500' }, { chit_id: CHIT, role: 'debtors', minor: '12000' }]);
  ok('mixed invoice 120.00 with GST 5.00: tax 5.00, not 1/11', await bad.invoiceOf(mixed, 'E1', PACK, CHIT), { gross_minor: 12000, tax_minor: 500 });
  const realOpen = bad.openOn, openIs = (minor) => { bad.openOn = async () => minor; };
  openIs(9900);
  const got = await bad.withInvoice(h99, 'E1', PACK, { type: 'write_off', party: 'P1', against_ref: CHIT, amount: 99 });
  ok('the event gains invoice with what is still open on the sale (99.00), no note', [got.event.invoice, got.note], [{ gross_minor: 9900, tax_minor: 900, open_minor: 9900 }, null]);
  /* cold walk 29 Nov row 9 + critic point 1: s.21-5(1)(b), only consideration NOT received carries GST back */
  openIs(0);
  const twice = await bad.withInvoice(h99, 'E1', PACK, { type: 'write_off', party: 'P1', against_ref: CHIT, amount: 99 });
  ok('a sale already paid or written off (open 0): open_minor 0 reaches the engine and the one sentence says no GST was adjusted', [twice.event.invoice.open_minor, twice.note], [0, bad.notAdjusted(PACK)]);
  openIs(null);
  const gone = await bad.withInvoice(h99, 'E1', PACK, { type: 'write_off', party: 'P1', against_ref: CHIT, amount: 99 });
  ok('a sale the customer does not hold (open null): read as nothing open, never as the whole bill', [gone.event.invoice.open_minor, gone.note], [0, bad.notAdjusted(PACK)]);
  openIs(4950);
  const part = await bad.withInvoice(h99, 'E1', PACK, { type: 'write_off', party: 'P1', against_ref: CHIT, amount: 99 });
  ok('half still open (49.50): carried as is, the engine caps the taxed amount there', part.event.invoice.open_minor, 4950);
  bad.openOn = realOpen;
  const E = require('../lib/posting-bad-debt'), ctx = { pack: Object.assign({}, PACK) };
  ok('end to end with the engine: row 9, 594.00 of a sale 500.00 + GST 50.00 + 44.00 GST-free, open 594.00: GST 50.00 (never 54.00)', E.badDebtTax({ invoice: { gross_minor: 59400, tax_minor: 5000, open_minor: 59400 } }, 59400, ctx, true).tax, 5000);
  ok('end to end with the engine: the same sale written off a second time (open 0): no GST', E.badDebtTax({ invoice: { gross_minor: 59400, tax_minor: 5000, open_minor: 0 } }, 59400, ctx, true).tax, 0);
  ok('end to end with the engine: a RECOVERY of that sale (open 0) gives the GST back whole (s.21-10), never capped', E.badDebtTax({ invoice: { gross_minor: 59400, tax_minor: 5000, open_minor: 0 } }, 59400, ctx, false).tax, 5000);
  const none = await bad.withInvoice(handle([]), 'E1', PACK, { type: 'write_off', against_ref: CHIT, amount: 99 });
  ok('an invoice with no tax line: the event is as it was and the note says so', [none.event.invoice, none.note === bad.notAdjusted(PACK)], [undefined, true]);
  const noRef = await bad.withInvoice(h99, 'E1', PACK, { type: 'write_off', amount: 99 });
  ok('no against_ref: nothing read, the note says so', [noRef.event.invoice, noRef.note === bad.notAdjusted(PACK)], [undefined, true]);
  const notId = await bad.invoiceOf(h99, 'E1', PACK, 'not-a-chit');
  ok('a ref that is not a chit id reads nothing', notId, null);
  const noRow = await bad.withInvoice(h99, 'E1', NO_ROW, { type: 'write_off', against_ref: CHIT, amount: 99 });
  ok('a pack without the badDebt row (IN, AE, AU 1.0.0): no read, no note, the event untouched', [noRow.event.invoice, noRow.note], [undefined, null]);
  const credit = handle([{ chit_id: CHIT, role: 'gst_collected', minor: '0' }, { chit_id: CHIT, role: 'debtors', minor: '0' }]);
  ok('a bill fully credit-noted (nets to nothing) reads as none', await bad.invoiceOf(credit, 'E1', PACK, CHIT), null);
  /* critic 29 Nov point 5, GST Act s.21-5(2): no bad-debt adjustment on a cash basis. Today no door stores a shop's GST basis (CTRY-87 c: every AU book is read on accrual), so
     the engine's basis 'cash' check is never fed. The day a door reads or stores gst_basis, this fails until books-bad-debt hands the shop's basis to the event. */
  const fsx = require('fs'), path = require('path'), ADOPTED = /^(reg-[a-z-]+|tax-engine\.browser|tax-packs)\.js$/;
  const readers = ['lib', 'routes']
    .flatMap((dir) => fsx.readdirSync(path.join(__dirname, '..', dir)).filter((n) => /\.js$/.test(n) && !ADOPTED.test(n)).map((n) => path.join(dir, n)))
    .filter((p) => /gst_basis/.test(fsx.readFileSync(path.join(__dirname, '..', p), 'utf8')));
  const passesBasis = /\bbasis\b/.test(fsx.readFileSync(path.join(__dirname, '..', 'lib', 'books-bad-debt.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''));
  ok('no door reads a GST basis yet (' + readers.join(', ') + '), or books-bad-debt passes it to the write-off (s.21-5(2) guard)', readers.length === 0 || passesBasis, true);
  console.log('\n' + checks + ' checks');
})().catch((e) => { console.log('   FAIL ' + e.message); process.exit(1); });
