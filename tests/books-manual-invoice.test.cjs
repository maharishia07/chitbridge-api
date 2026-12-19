/**
 * books-manual-invoice.test.cjs — W-17 (the owner YES 5 Dec 2026): a sales invoice and a supplier bill keyed by hand (POST /api/books/events, kinds sale_invoice and supplier_bill),
 * real express + the in-memory ledger. Requirement: docs/14-accounting/REQUIREMENT-books-past-start-invoice-bill.md.
 * HAND FIGURES (AU, 10% GST inclusive, AUD): invoice A$1,100.00 = 1,000.00 + GST 100.00 -> Dr Debtors 1,100.00 · Cr Sales 1,000.00 · Cr GST collected 100.00 (BAS 1A 100.00);
 * bill A$330.00 = 300.00 + GST 30.00 -> Dr the expense 300.00 · Dr GST paid 30.00 · Cr Creditors 330.00 (1B 30.00); trial balance Dr 1,430.00 = Cr 1,430.00.
 * NZ (15%): invoice NZ$1,150.00 = 1,000.00 + 150.00.
 * Proves, both directions: the figures above · the party item is open on the customer / supplier with the typed number and due date · a replay posts once · a customer on the rail is refused
 * (PARTY_ON_RAIL, nothing posted) and the same customer off the rail posts · a supplier on the rail is not refused (the buyer must be able to book a bill the supplier never sent).
 * Run: the api test runner on a SIT box or CI (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-manual-invoice.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const { rig, counter, CUST, SUPP, SHOP } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();

const AU = { country: 'AU', currency_code: 'AUD', gstn: '88100000028', timezone: 'Australia/Sydney', policy_flags: { gst_registration: 'regular' } };
const NZ = { country: 'NZ', currency_code: 'NZD', gstn: null, timezone: 'Pacific/Auckland', policy_flags: { gst_registration: 'regular' } };

/** the shop and the customer as the identities reads would give them (the in-memory db answers neither) */
function standIn(row) {
  const services = require('../lib/services'), taxLines = require('../lib/tax-lines'), setup = require('../lib/country-setup');
  setup.registrationOfShop = async () => 'regular';
  services.askedShopOf = async () => ({ party: taxLines.partyOf(Object.assign({ display_name: 'Shop', registration: 'regular' }, row), { entity_id: SHOP }), priceIncludesTax: false });
  services.partyOfEntity = async () => taxLines.partyOf({ display_name: 'Customer', country: row.country });
}

async function runSale(row, figures) {
  const R = await rig(row);
  if (!R) return;
  const { X, q } = R, T = X.T;
  standIn(row);
  const inv = require('../lib/books-manual-invoice');
  const D = '2026-10-05';
  const entryOf = (ref) => T.entries.find((e) => e.source_ref === ref);
  const linesOf = (e) => T.lines.filter((l) => l.entry_id === e.entry_id).sort((a, b) => a.line_no - b.line_no).map((l) => [l.code, l.dr_minor, l.cr_minor]);
  const sum = (ls, i) => ls.reduce((t, l) => t + l[i], 0);
  const label = row.country + ' ';

  inv.onRail = async () => false;
  T.parties.push({ owner: SHOP, party_id: CUST, party_no: 'C-00001', name: 'Harbour Walk Trading', customer: true, credit_days: 30 }); /* the rig holds a supplier only */
  const sale = { kind: 'sale_invoice', customer: CUST, doc_no: 'INV-1', date: D, due_date: '2026-11-04', price_includes_tax: true, lines: [{ name: 'Fee', qty: 1, unit_price: figures.gross, gst_rate: figures.rate }], client_ref: 'si-1' };
  const first = await q('POST', '/events', sale);
  ok(label + 'sale_invoice posts (200)', first.status === 200 && first.body.ok && first.body.kind === 'sale_invoice' && !first.body.duplicate, JSON.stringify(first.body));
  const entry = entryOf('ev:sale_invoice:si-1');
  ok(label + 'the entry exists under the keyed source ref', !!entry);
  if (entry) {
    const ls = linesOf(entry);
    eq(label + 'Dr = the gross, once', ls.filter((l) => l[1]).map((l) => l[1]), [figures.gross * 100]);
    eq(label + 'Cr sales and the tax, hand figures', ls.filter((l) => l[2]).map((l) => l[2]).sort((a, b) => b - a), [figures.net * 100, figures.tax * 100]);
    ok(label + 'Dr = Cr', sum(ls, 1) === sum(ls, 2));
  }
  const item = T.items.find((i) => String(i.party_id) === CUST);
  ok(label + 'open on the customer: the gross, the typed number and due date', !!item && Number(item.amount_minor) === figures.gross * 100 && item.ref === 'INV-1' && String(item.due_date).slice(0, 10) === '2026-11-04', JSON.stringify(item));

  const count = T.entries.length;
  const again = await q('POST', '/events', sale);
  ok(label + 'a replay answers duplicate:true and posts nothing more', again.status === 200 && again.body.duplicate === true && T.entries.length === count, JSON.stringify(again.body));

  /* one door per party */
  inv.onRail = async () => true;
  const railed = await q('POST', '/events', Object.assign({}, sale, { client_ref: 'si-rail', doc_no: 'INV-2' }));
  ok(label + 'a customer on the rail is refused 422 PARTY_ON_RAIL and nothing is posted', railed.status === 422 && !entryOf('ev:sale_invoice:si-rail') && JSON.stringify(railed.body).indexOf('PARTY_ON_RAIL') >= 0, JSON.stringify(railed.body));
  inv.onRail = async () => false;
  const off = await q('POST', '/events', Object.assign({}, sale, { client_ref: 'si-off', doc_no: 'INV-3' }));
  ok(label + 'the same customer off the rail posts', off.status === 200 && !!entryOf('ev:sale_invoice:si-off'), JSON.stringify(off.body));

  const none = await q('POST', '/events', { kind: 'sale_invoice', customer: CUST, date: D, client_ref: 'si-none' });
  ok(label + 'no lines is a question, not a post', (none.status === 400 || none.status === 422) && !entryOf('ev:sale_invoice:si-none'), JSON.stringify(none.body));
  R.close();
}

async function runBill() {
  const R = await rig(AU);
  if (!R) return;
  const { X, q } = R, T = X.T;
  standIn(AU);
  const inv = require('../lib/books-manual-invoice');
  inv.onRail = async () => true; /* a rail supplier who never sent a chit is NOT refused */
  const klass = ((await q('GET', '/events')).body.picks.expense_class[0] || {}).role;
  const bill = { kind: 'supplier_bill', supplier: SUPP, class: klass, doc_no: 'B-77', date: '2026-10-06', due_date: '2026-11-05', price_includes_tax: true, supplier_gstin: '88100000109', tax_invoice: 'held', lines: [{ name: 'Accounting fee', qty: 1, unit_price: 330, gst_rate: 10 }], client_ref: 'sb-1' };
  const r = await q('POST', '/events', bill);
  ok('supplier_bill posts (2xx) even for a supplier on the rail', r.status >= 200 && r.status < 300 && !!r.body.entry_no, r.status + ' ' + JSON.stringify(r.body));
  const e = T.entries.find((x) => x.source_ref === 'ev:expense:sb-1' || x.source_ref === 'ev:supplier_bill:sb-1');
  const ls = e ? T.lines.filter((l) => l.entry_id === e.entry_id).map((l) => [l.dr_minor, l.cr_minor]) : [];
  eq('Dr 300.00 + Dr GST 30.00 · Cr creditors 330.00', ls.filter((l) => l[0]).map((l) => l[0]).sort((a, b) => b - a).concat(ls.filter((l) => l[1]).map((l) => -l[1])), [30000, 3000, -33000]);
  const junk = await q('POST', '/events', Object.assign({}, bill, { client_ref: 'sb-junk', tax_invoice: 'maybe' }));
  ok('a tax_invoice word other than held or none is refused in words', junk.status === 422 && !T.entries.some((e) => e.source_ref === 'ev:expense:sb-junk'), JSON.stringify(junk.body));
  const item = T.items.find((i) => String(i.party_id) === SUPP);
  ok('open on the supplier: 330.00, number B-77, due 2026-11-05', !!item && Number(item.amount_minor) === 33000 && item.ref === 'B-77' && String(item.due_date).slice(0, 10) === '2026-11-05', JSON.stringify(item));
  R.close();
}

/** ACC-488 path test: the same bill then debit note on a shop with NO tax number on file; the note takes its place of supply from the shop's country (as the supplier bill does) and posts */
async function runNoteUnregistered() {
  const R = await rig(Object.assign({}, AU, { gstn: null }));
  if (!R) return;
  const { X, q } = R, T = X.T;
  standIn(Object.assign({}, AU, { gstn: null }));
  const inv = require('../lib/books-manual-invoice');
  inv.onRail = async () => false;
  const klass = ((await q('GET', '/events')).body.picks.expense_class[0] || {}).role;
  const bill = await q('POST', '/events', { kind: 'supplier_bill', supplier: SUPP, class: klass, doc_no: 'B-78', date: '2026-10-06', price_includes_tax: true, supplier_gstin: '88100000109', tax_invoice: 'held', lines: [{ name: 'Accounting fee', qty: 1, unit_price: 330, gst_rate: 10 }], client_ref: 'sb-2' });
  const note = await q('POST', '/events', { kind: 'debit_note', supplier: SUPP, against_ref: 'B-78', reason: 'rate', date: '2026-10-07', client_ref: 'dn-488u', supplier_gstin: '88100000109', lines: [{ name: 'Price difference', qty: 1, unit_price: 110, gst_rate: 10 }] });
  ok('ACC-488: on a shop with no number on file the bill posts and so does its debit note (same place-of-supply rule)', bill.status === 200 && note.status === 200 && T.entries.some((e) => /dn-488u/.test(e.source_ref || '')), bill.status + ' ' + note.status + ' ' + JSON.stringify(note.body));
  R.close();
}

/** ACC-488 body-wins: a debit note sent WITHOUT my_gstin reads the shop's number from the one reader; one sent WITH it never asks (the person's own value stands, so the place of supply is not overridden) */
async function runNoteBodyWins() {
  const R = await rig(AU);
  if (!R) return;
  const { q } = R;
  standIn(AU);
  const setup = require('../lib/country-setup'), real = setup.shopTaxNumber;
  let asked = 0;
  setup.shopTaxNumber = async (...a) => { asked += 1; return real(...a); };
  const note = (ref, extra) => q('POST', '/events', Object.assign({ kind: 'debit_note', supplier: SUPP, against_ref: 'B-79', reason: 'rate', date: '2026-10-07', client_ref: ref, supplier_gstin: '88100000109', lines: [{ name: 'Price difference', qty: 1, unit_price: 110, gst_rate: 10 }] }, extra));
  await note('dn-488a');
  const without = asked;
  await note('dn-488b', { my_gstin: '88100000028' });
  setup.shopTaxNumber = real;
  ok('ACC-488: a debit note with no my_gstin reads the shop number once; one that sends my_gstin never asks (body wins)', without >= 1 && asked === without, 'asked ' + without + ' then ' + asked);
  R.close();
}

(async () => {
  console.log('\n== POST /api/books/events: a keyed sales invoice and supplier bill (W-17) ==\n');
  await runSale(AU, { gross: 1100, net: 1000, tax: 100, rate: 10 });
  await runSale(NZ, { gross: 1150, net: 1000, tax: 150, rate: 15 });
  await runBill();
  await runNoteUnregistered();
  await runNoteBodyWins();
  done();
})();
