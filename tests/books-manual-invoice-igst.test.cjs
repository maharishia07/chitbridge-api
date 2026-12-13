/**
 * books-manual-invoice-igst.test.cjs — a keyed sales invoice to a customer the shop keeps LOCALLY takes its place of supply from the party list (ACC-514 proof, 11 Dec 2026, sit-x3).
 * An Indian shop (GSTIN state 27) invoices Rs 1,180.00 inclusive at 18% to a customer whose state sits on the shop's own list (customer_list.state_code), not on an identity row.
 * HAND FIGURES: 1,180.00 = taxable 1,000.00 + tax 180.00. Same state (27): CGST 90.00 + SGST 90.00. Another state (29): IGST 180.00, no CGST, no SGST.
 * Proves, both directions: state 29 -> IGST 180 · state 27 -> CGST 90 + SGST 90 · GSTIN only (stored in party_tax_id) -> IGST 180 · list 27 vs GSTIN 29 -> the number wins (as the counter) · a saved '99' or 'XX' is no state · the counter's buyer and the keyed invoice's read ONE helper (buyer-state.buyerStateOf) · the state's NAME ('Karnataka') -> IGST 180 ·
 * no state and no GSTIN -> refused PARTY_STATE_MISSING on post and preview (Athi 11 Dec 2026, ask for the state), then IGST once the state is saved · an Australian shop with a customer that has a state -> one GST head, no state split.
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

/** the in-memory db answers the shop's own tax ids of its parties (party_tax_id) from T.taxIds [{ owner, party_id, scheme, value }]; once per db */
function withTaxIds(db, T) {
  if (db.__taxIds) return;
  db.__taxIds = true;
  const plain = db.query;
  db.query = async (text, values) => (/FROM party_tax_id WHERE owner_entity_id = \$1 AND party_id = ANY/.test(String(text)) ? { rows: (T.taxIds || []).filter((r) => r.owner === values[0] && values[1].indexOf(r.party_id) >= 0) } : plain(text, values));
}

/** post one keyed invoice, inclusive, to the customer as the list holds it; → the credit heads posted by account code, in minor units */
async function post(R, ref, listed, taxId, figures) {
  const { X, q } = R, T = X.T;
  withTaxIds(X.db, T);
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
  ok('no state and no number known: refused 422 PARTY_STATE_MISSING, nothing posted, the customer named', none.res.status === 422 && JSON.stringify(none.res.body).indexOf('PARTY_STATE_MISSING') >= 0 && Object.keys(none.heads).length === 0 && JSON.stringify(none.res.body).indexOf('Local Customer') >= 0, JSON.stringify(none.res.body));
  const asked = await R.q('POST', '/preview', { kind: 'sale_invoice', customer: CUST, doc_no: 'IGST-prev', date: '2026-10-05', price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: fig.gross, gst_rate: fig.rate }], client_ref: 'IGST-prev' });
  ok('the preview asks the same question (PARTY_STATE_MISSING)', asked.body.ok === false && asked.body.code === 'PARTY_STATE_MISSING' && asked.body.lines.length === 0, JSON.stringify(asked.body));
  const saved = await post(R, 'IGST-none', { state_code: '29' }, null, fig);
  eq('the same invoice after the state is saved on the list (29): IGST 180.00', amounts(saved.heads), [100000, 18000]);

  for (const [i, saved2] of ['99', 'XX', ''].entries()) {
    const r = await post(R, 'IGST-bad' + i, { state_code: saved2 }, null, fig);
    ok('a saved state of ' + JSON.stringify(saved2) + ' is no state: refused, nothing posted', r.res.status === 422 && Object.keys(r.heads).length === 0, JSON.stringify(r.res.body));
  }
  const padded = await post(R, 'IGST-pad', { state_code: ' Karnataka ' }, null, fig);
  eq('a saved state of " Karnataka " is 29: IGST 180.00', amounts(padded.heads), [100000, 18000]);
  const clash = await post(R, 'IGST-clash', { state_code: '27' }, '29AAAAA0000A1Z5', fig);
  eq('the list says 27, the GSTIN says 29: the number wins (as the counter bill reads it): IGST 180.00', amounts(clash.heads), [100000, 18000]);
  const again = await post(R, 'IGST-other', { state_code: '29' }, null, fig);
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

function guardOneOrder() {
  const fs = require('fs'), path = require('path');
  const source = (f) => fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8');
  ok('the counter buyer (tax-copy) and the keyed invoice buyer both ask buyer-state.buyerStateOf', /buyerStateOf/.test(source('tax-copy.js')) && /buyerStateOf/.test(source('books-manual-invoice.js')));
  ok('neither re-derives the state from the first two digits of the number', !/gstin\.slice\(0, 2\)/.test(source('tax-copy.js')) && !/\.slice\(0, 2\)/.test(source('books-manual-invoice.js')));
}

(async () => { guardOneOrder(); await runIn(); await runAu(); done(); })().catch((e) => { console.error(e); process.exitCode = 1; });
