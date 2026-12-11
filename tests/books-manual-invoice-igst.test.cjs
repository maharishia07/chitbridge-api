/**
 * books-manual-invoice-igst.test.cjs — a keyed sales invoice to a customer the shop keeps LOCALLY takes its place of supply from the party list (ACC-514 proof, 11 Dec 2026, sit-x3).
 * An Indian shop (GSTIN state 27) invoices Rs 1,180.00 inclusive at 18% to a customer whose state sits on the shop's own list (customer_list.state_code), not on an identity row.
 * HAND FIGURES: 1,180.00 = taxable 1,000.00 + tax 180.00. Same state (27): CGST 90.00 + SGST 90.00. Another state (29): IGST 180.00, no CGST, no SGST.
 * Proves, both directions: state 29 -> IGST 180 · state 27 -> CGST 90 + SGST 90 · GSTIN only (stored in party_tax_id) -> IGST 180 · list 27 vs GSTIN 29 -> the number wins (as the counter) · a saved '99' or 'XX' is no state · the state's NAME ('Karnataka') -> IGST 180 ·
 * no state known -> CGST 90 + SGST 90 as before (taxed inside the shop's state; the walk-in note says so) · an Australian shop with a customer that has a state -> one GST head, no state split.
 * Without the fix (buyerOf reading the party list) the 29 cases post CGST + SGST and fail.
 * Run: the api test runner on a SIT box or CI (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-manual-invoice.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const { rig, counter, CUST, SHOP } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();

const IN_27 = { country: 'IN', currency_code: 'INR', gstn: '27AAAAA0000A1Z5', timezone: 'Asia/Kolkata', policy_flags: { gst_registration: 'regular' } };
const AU = { country: 'AU', currency_code: 'AUD', gstn: '88100000028', timezone: 'Australia/Sydney', policy_flags: { gst_registration: 'regular' } };

/** the shop as its identities row gives it, the customer as a LOCAL one (an identity row with no state, no number): the list holds the rest */
function standIn(row) {
  const services = require('../lib/services'), taxLines = require('../lib/tax-lines'), setup = require('../lib/country-setup');
  setup.registrationOfShop = async () => 'regular';
  services.askedShopOf = async () => ({ party: taxLines.partyOf(Object.assign({ display_name: 'Shop', registration: 'regular' }, row), { entity_id: SHOP }), priceIncludesTax: true });
  services.partyOfEntity = async () => taxLines.partyOf({ display_name: 'Local Customer', country: null });
}

/** post one keyed invoice, inclusive, to the customer as the list holds it; → the credit heads posted by account code, in minor units */
async function post(R, ref, listed, taxId, figures) {
  const { X, q } = R, T = X.T;
  const party = T.parties.find((p) => p.party_id === CUST);
  Object.assign(party, { state_code: undefined, gstin: undefined }, listed);
  T.taxIds = taxId ? [{ owner: SHOP, party_id: CUST, scheme: 'GSTIN', value: taxId }] : [];
  const res = await q('POST', '/events', { kind: 'sale_invoice', customer: CUST, doc_no: ref, date: '2026-10-05', price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: figures.gross, gst_rate: figures.rate }], client_ref: ref });
  const entry = T.entries.find((e) => e.source_ref === 'ev:sale_invoice:' + ref);
  if (!entry) return { res, heads: {} };
  const heads = {};
  T.lines.filter((l) => l.entry_id === entry.entry_id && l.cr_minor).forEach((l) => { heads[l.code] = (heads[l.code] || 0) + l.cr_minor; });
  return { res, heads };
}
const amounts = (heads) => Object.values(heads).sort((a, b) => b - a);

async function runIn() {
  const R = await rig(IN_27);
  if (!R) return;
  standIn(IN_27);
  require('../lib/books-manual-invoice').onRail = async () => false;
  R.X.T.parties.push({ owner: SHOP, party_id: CUST, party_no: 'C-00001', name: 'Local Customer', customer: true, credit_days: 30 });
  const fig = { gross: 1180, rate: 18 };

  const same = await post(R, 'IGST-same', { state_code: '27' }, null, fig);
  ok("state 27 (the shop's own): posts", same.res.status === 200 && Object.keys(same.heads).length > 0, JSON.stringify(same.res.body));
  eq('state 27: sales 1,000.00 + CGST 90.00 + SGST 90.00', amounts(same.heads), [100000, 9000, 9000]);

  const other = await post(R, 'IGST-other', { state_code: '29' }, null, fig);
  eq('state 29: sales 1,000.00 + IGST 180.00 (one tax head, no CGST, no SGST)', amounts(other.heads), [100000, 18000]);

  const byNumber = await post(R, 'IGST-gstin', {}, '29AAAAA0000A1Z5', fig);
  eq('no state saved, GSTIN 29... held in party_tax_id: IGST 180.00', amounts(byNumber.heads), [100000, 18000]);

  const byName = await post(R, 'IGST-name', { state_code: 'Karnataka' }, null, fig);
  eq('the state saved as its name (Karnataka = 29): IGST 180.00', amounts(byName.heads), [100000, 18000]);

  const none = await post(R, 'IGST-none', {}, null, fig);
  eq("no state and no number known: as before, CGST 90.00 + SGST 90.00 (taxed inside the shop's state)", amounts(none.heads), [100000, 9000, 9000]);

  const bad = ['99', 'XX', '', ' Karnataka '];
  for (const [i, saved] of bad.entries()) {
    const r = await post(R, 'IGST-bad' + i, { state_code: saved }, null, fig);
    eq('a saved state of ' + JSON.stringify(saved) + ' is read as ' + (saved.trim() === 'Karnataka' ? 'Karnataka: IGST 180.00' : 'no state: CGST 90.00 + SGST 90.00'), amounts(r.heads), saved.trim() === 'Karnataka' ? [100000, 18000] : [100000, 9000, 9000]);
  }
  const clash = await post(R, 'IGST-clash', { state_code: '27' }, '29AAAAA0000A1Z5', fig);
  eq('the list says 27, the GSTIN says 29: the number wins (as the counter bill reads it): IGST 180.00', amounts(clash.heads), [100000, 18000]);
  const again = await post(R, 'IGST-other', { state_code: '27' }, null, fig);
  ok('a replay of a posted ref answers duplicate and posts nothing again', again.res.body && again.res.body.duplicate === true && R.X.T.entries.filter((e) => e.source_ref === 'ev:sale_invoice:IGST-other').length === 1, JSON.stringify(again.res.body));
  R.close();
}

async function runAu() {
  const R = await rig(AU);
  if (!R) return;
  standIn(AU);
  require('../lib/books-manual-invoice').onRail = async () => false;
  R.X.T.parties.push({ owner: SHOP, party_id: CUST, party_no: 'C-00001', name: 'Local Customer', customer: true, credit_days: 30 });
  const au = await post(R, 'AU-state', { state_code: '29' }, null, { gross: 1100, rate: 10 });
  eq('AU (border pack): a state on the customer changes nothing: sales 1,000.00 + GST 100.00', amounts(au.heads), [100000, 10000]);
  R.close();
}

(async () => { await runIn(); await runAu(); done(); })().catch((e) => { console.error(e); process.exit(1); });
