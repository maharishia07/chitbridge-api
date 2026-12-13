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
const CHIT = '0a1b2c3d-0000-4000-8000-000000000001', ENTRY = '0a1b2c3d-0000-4000-8000-0000000000e1'; /* a chit sale · a KEYED sale invoice (no chit: its entry id names it) */
const handle = (rows) => ({ query: async () => ({ rows }) });
const realSale = bad.saleOfParty;
/* the ONE sale reader (saleOfParty, shared with the refund door) answered here: the ref the rows hold, the entry that posted it, what is open; its own SQL is the SIT run's */
const saleIs = (ref, entryId, open) => { bad.saleOfParty = async () => ({ ref, entry_id: entryId, open }); };
const PACK = { tax: { badDebt: { head: 'gst' } }, taxLedgers: { gst: { output: 'gst_collected', input: 'gst_paid' } } };
const NO_ROW = { tax: {}, taxLedgers: PACK.taxLedgers };
(async () => {
  saleIs(CHIT, null, 9900);
  const h99 = handle([{ chit_id: CHIT, role: 'gst_collected', minor: '-900' }, { chit_id: CHIT, role: 'debtors', minor: '9900' }]);
  ok('invoice 90.00 + GST 9.00: gross 99.00, tax 9.00', await bad.invoiceOf(h99, 'E1', PACK, 'P1', CHIT), { gross_minor: 9900, tax_minor: 900, open_minor: 9900 });
  saleIs(CHIT, null, 12000);
  const mixed = handle([{ chit_id: CHIT, role: 'gst_collected', minor: '-500' }, { chit_id: CHIT, role: 'debtors', minor: '12000' }]);
  ok('mixed invoice 120.00 with GST 5.00: tax 5.00, not 1/11', await bad.invoiceOf(mixed, 'E1', PACK, 'P1', CHIT), { gross_minor: 12000, tax_minor: 500, open_minor: 12000 });
  const openIs = (minor) => saleIs(CHIT, null, minor);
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
  const E = require('../lib/posting-bad-debt'), ctx = { pack: Object.assign({}, PACK) };
  ok('end to end with the engine: row 9, 594.00 of a sale 500.00 + GST 50.00 + 44.00 GST-free, open 594.00: GST 50.00 (never 54.00)', E.badDebtTax({ invoice: { gross_minor: 59400, tax_minor: 5000, open_minor: 59400 } }, 59400, ctx, true).tax, 5000);
  ok('end to end with the engine: the same sale written off a second time (open 0): no GST', E.badDebtTax({ invoice: { gross_minor: 59400, tax_minor: 5000, open_minor: 0 } }, 59400, ctx, true).tax, 0);
  ok('end to end with the engine: a RECOVERY of that sale (open 0) gives the GST back whole (s.21-10), never capped', E.badDebtTax({ invoice: { gross_minor: 59400, tax_minor: 5000, open_minor: 0 } }, 59400, ctx, false).tax, 5000);
  const none = await bad.withInvoice(handle([]), 'E1', PACK, { type: 'write_off', against_ref: CHIT, amount: 99 });
  ok('an invoice with no tax line: the event is as it was and the note says so', [none.event.invoice, none.note === bad.notAdjusted(PACK)], [undefined, true]);
  const noRef = await bad.withInvoice(h99, 'E1', PACK, { type: 'write_off', amount: 99 });
  ok('no against_ref: nothing read, the note says so', [noRef.event.invoice, noRef.note === bad.notAdjusted(PACK)], [undefined, true]);
  saleIs('INV-9', null, null);
  ok('a number the customer holds no sale under (no chit, no entry) reads nothing, never another sale', await bad.invoiceOf(h99, 'E1', PACK, 'P1', 'INV-9'), null);
  const noRow = await bad.withInvoice(h99, 'E1', NO_ROW, { type: 'write_off', against_ref: CHIT, amount: 99 });
  ok('a pack without the badDebt row (IN, AE, AU 1.0.0): no read, no note, the event untouched', [noRow.event.invoice, noRow.note], [undefined, null]);
  const credit = handle([{ chit_id: CHIT, role: 'gst_collected', minor: '0' }, { chit_id: CHIT, role: 'debtors', minor: '0' }]);
  ok('a bill fully credit-noted (nets to nothing) reads as none', await bad.invoiceOf(credit, 'E1', PACK, 'P1', CHIT), null);
  /* LANE L1-BD (13 Dec): the bad-debt door reads the sale through the ONE reader the refund door uses (saleOfParty), so a sale with no chit is found too */
  const E2 = require('../lib/posting-bad-debt'), AU = { pack: Object.assign({}, PACK) };
  const au = handle([{ chit_id: CHIT, role: 'gst_collected', minor: '-500000' }, { chit_id: CHIT, role: 'debtors', minor: '5500000' }]);
  saleIs(CHIT, '0a1b2c3d-0000-4000-8000-0000000000a1', 5500000);
  const auSale = await bad.withInvoice(au, 'E1', PACK, { type: 'write_off', party: 'P1', against_ref: CHIT, amount: 55000 });
  ok('AU chit sale 55,000.00 (50,000.00 + GST 5,000.00), all open: the same legs as before { 5500000, 500000 }, no note', [auSale.event.invoice, auSale.note], [{ gross_minor: 5500000, tax_minor: 500000, open_minor: 5500000 }, null]);
  ok('…the engine takes GST 5,000.00 of the 55,000.00 written off', E2.badDebtTax(auSale.event, 5500000, AU, true).tax, 500000);
  /* a KEYED sale posted no chit: only the by-entry statement (it filters ev:sale_invoice:) answers; every statement asked is recorded, so the entry path cannot be skipped unseen */
  const asked = [], keyedRows = [{ chit_id: ENTRY, role: 'gst_collected', minor: '-9000' }, { chit_id: ENTRY, role: 'debtors', minor: '59000' }];
  const keyed = { query: async (sql) => { const by = /ev:sale_invoice:/.test(sql) ? 'entry' : 'chit'; asked.push(by); return { rows: by === 'entry' ? keyedRows : [] }; } };
  saleIs('INV-C1', ENTRY, 59000);
  const keyedSale = await bad.withInvoice(keyed, 'E1', PACK, { type: 'write_off', party: 'P1', against_ref: ENTRY, amount: 590 });
  ok('KEYED sale 590.00 (500.00 + tax 90.00), no chit, named by its entry id, all open: found by its entry, { 59000, 9000 } (was: not found, the whole 590.00 to bad debts)', [keyedSale.event.invoice, keyedSale.note], [{ gross_minor: 59000, tax_minor: 9000, open_minor: 59000 }, null]);
  ok('…it was read by its ENTRY, never by a chit (a number is no chit: one statement, by entry)', asked, ['entry']);
  asked.length = 0;
  saleIs(ENTRY, ENTRY, 59000);
  ok('an entry id is uuid-shaped, so the chit read is tried first, finds no debtor line, and the entry read answers', [(await bad.invoiceOf(keyed, 'E1', PACK, 'P1', ENTRY)).tax_minor, asked], [9000, ['chit', 'entry']]);
  ok('…the engine takes tax 90.00 of the 590.00', E2.badDebtTax(keyedSale.event, 59000, AU, true).tax, 9000);
  saleIs('INV-C1', ENTRY, 0);
  const keyedPaid = await bad.withInvoice(keyed, 'E1', PACK, { type: 'write_off', party: 'P1', against_ref: ENTRY, amount: 590 });
  ok('a KEYED sale already paid or written off (open 0): open_minor 0 and the one sentence, as for a chit sale', [keyedPaid.event.invoice.open_minor, keyedPaid.note], [0, bad.notAdjusted(PACK)]);
  saleIs(ENTRY, null, null);
  ok('a keyed sale of ANOTHER customer (no entry of this one, no chit lines): nothing read', await bad.invoiceOf(handle([]), 'E1', PACK, 'P1', ENTRY), null);
  const IN = require('../lib/country').packFor('IN');
  saleIs('INV-C1', ENTRY, 59000);
  const inKeyed = await bad.withInvoice(keyed, 'E1', IN, { type: 'write_off', party: 'P1', against_ref: ENTRY, amount: 590 });
  ok('IN keyed sale 590.00: the India pack has no badDebt row, so no read, no note, the whole 590.00 to bad debts (unchanged)', [inKeyed.event.invoice, inKeyed.note], [undefined, null]);
  /* the critic's three money paths: part-paid, no customer, cash basis */
  saleIs(CHIT, null, 4950);
  const half = await bad.withInvoice(h99, 'E1', PACK, { type: 'write_off', party: 'P1', against_ref: CHIT, amount: 99 });
  ok('part-paid sale 99.00 (GST 9.00), 49.50 still open, whole 99.00 written off: the engine takes GST on the open 49.50 only = 4.50 (4950 x 900 / 9900), never 9.00', E2.badDebtTax(half.event, 9900, AU, true).tax, 450);
  const trap = async () => { throw new Error('the sale was read although it cannot be named'); };
  bad.saleOfParty = trap;
  const noParty = await bad.withInvoice(h99, 'E1', PACK, { type: 'write_off', against_ref: CHIT, amount: 99 });
  ok('a write-off with no customer: nothing is read (no throw), no invoice, the one sentence', [noParty.event.invoice, noParty.note === bad.notAdjusted(PACK)], [undefined, true]);
  const Basis = require('../lib/books-return-tax-basis'), realCash = Basis.isCashNow;
  Basis.isCashNow = async () => true;
  const cash = await bad.withInvoice(h99, 'E1', PACK, { type: 'write_off', party: 'P1', against_ref: CHIT, amount: 99 });
  Basis.isCashNow = realCash;
  ok('cash basis is judged BEFORE any sale is read (s.21-5(2)): basis cash on the event, no invoice, the cash sentence, the trap never sprung', [cash.event.basis, cash.event.invoice, /cash basis/.test(cash.note)], ['cash', undefined, true]);
  ok('…and the engine then posts no GST on it', E2.badDebtTax(cash.event, 9900, AU, true).tax, 0);
  bad.saleOfParty = realSale;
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
