/**
 * books-manual-invoice-igst.test.cjs — a keyed sales invoice to a customer the shop keeps LOCALLY takes its place of supply from the party list (ACC-514 proof, 11 Dec 2026, sit-x3).
 * An Indian shop (GSTIN state 27) invoices Rs 1,180.00 inclusive at 18% to a customer whose state sits on the shop's own list (customer_list.state_code), not on an identity row.
 * HAND FIGURES: 1,180.00 = taxable 1,000.00 + tax 180.00. Same state (27): CGST 90.00 + SGST 90.00. Another state (29): IGST 180.00, no CGST, no SGST.
 * Proves, both directions: state 29 -> IGST 180 · state 27 -> CGST 90 + SGST 90 · GSTIN only (stored in party_tax_id) -> IGST 180 · list 27 vs GSTIN 29 -> the number wins (as the counter) · a saved '99' or 'XX' is no state · the counter's buyer and the keyed invoice's read ONE helper (buyer-state.buyerStateOf) · the state's NAME ('Karnataka') -> IGST 180 ·
 * no state and no GSTIN -> the SHOP's state, CGST 90 + SGST 90, tagged assumed (the owner 13 Dec 2026, ATHI-DECISIONS 232bb5a69: it REVERSES the 11 Dec ACC-524 refusal PARTY_STATE_MISSING); a junk state still refuses; IGST once the state is saved · an Australian shop with a customer that has a state -> one GST head, no state split.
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
const IN_33 = { country: 'IN', currency_code: 'INR', gstn: '33AAAAA0000A1Z5', timezone: 'Asia/Kolkata', policy_flags: { gst_registration: 'regular' } };
const IN_NONE = { country: 'IN', currency_code: 'INR', gstn: '', timezone: 'Asia/Kolkata', policy_flags: { gst_registration: 'unregistered' } };
const AU = { country: 'AU', currency_code: 'AUD', gstn: '88100000028', timezone: 'Australia/Sydney', policy_flags: { gst_registration: 'regular' } };

/** the shop as its identities row gives it, the customer as a LOCAL one (an identity row with no state, no number): the list holds the rest */
function standIn(row) {
  const services = require('../lib/services'), taxLines = require('../lib/tax-lines'), setup = require('../lib/country-setup');
  setup.registrationOfShop = async () => 'regular';
  services.askedShopOf = async () => ({ party: taxLines.partyOf(Object.assign({ display_name: 'Shop', registration: 'regular' }, row), { entity_id: SHOP }), priceIncludesTax: true });
  services.partyOfEntity = async () => taxLines.partyOf({ display_name: 'Local Customer', country: null });
}

/**
 * the in-memory db answers the shop's own tax ids of its parties (party_tax_id, from T.taxIds [{ owner, party_id, scheme, value }]) and the place tags the books kept (books_change_log, from T.changes).
 * The db object is ONE for the whole file (books-memory fakeDb) while every rig has its own T, so the wrapper is put on once and reads the T of the rig running now (db.__T): a wrapper that kept the
 * first rig's T answered the Tamil Nadu cases with the India-27 rig's empty tax ids (the (11) failure of the 13 Dec server run was this, not the product).
 */
function withTaxIds(db, T) {
  db.__T = T;
  if (db.__taxIds) return;
  db.__taxIds = true;
  const plain = db.query;
  db.query = async (text, values) => {
    const now = db.__T, sql = String(text);
    if (/FROM party_tax_id WHERE owner_entity_id = \$1 AND party_id = ANY/.test(sql)) return { rows: (now.taxIds || []).filter((r) => r.owner === values[0] && values[1].indexOf(r.party_id) >= 0) };
    if (/FROM books_change_log WHERE entity_id = \$1 AND table_name = \$2 AND field = \$3 AND row_id = ANY/.test(sql)) return { rows: now.changes.filter((c) => c.entity_id === values[0] && c.table_name === values[1] && c.field === values[2] && values[3].indexOf(String(c.row_id)) >= 0).map((c) => ({ row_id: c.row_id, new: c.new })) };
    return plain(text, values);
  };
}

/** post one keyed invoice, inclusive, to the customer as the list holds it; → the credit heads posted by account code, in minor units */
async function post(R, ref, listed, taxId, figures, more) {
  const { X, q } = R, T = X.T;
  withTaxIds(X.db, T);
  const party = T.parties.find((p) => p.party_id === CUST);
  Object.assign(party, { state_code: undefined, gstin: undefined }, listed);
  T.taxIds = taxId ? [{ owner: SHOP, party_id: CUST, scheme: 'GSTIN', value: taxId }] : [];
  const res = await q('POST', '/events', { kind: 'sale_invoice', customer: CUST, doc_no: ref, date: '2026-10-05', price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: figures.gross, gst_rate: figures.rate }], client_ref: ref, ...more });
  const entry = T.entries.find((e) => e.source_ref === 'ev:sale_invoice:' + ref);
  if (!entry) return { res, heads: {} };
  const heads = {};
  T.lines.filter((l) => l.entry_id === entry.entry_id && l.cr_minor).forEach((l) => { heads[l.code] = (heads[l.code] || 0) + l.cr_minor; });
  return { res, heads };
}
/** the place-of-supply tag the books STORED for the entry of this ref (books_change_log row, the posting's own) */
function storedTag(R, ref) {
  const T = R.X.T, entry = T.entries.find((e) => e.source_ref === 'ev:sale_invoice:' + ref);
  const row = entry && T.changes.find((c) => c.table_name === 'journal_entry' && c.field === 'place_of_supply' && c.row_id === entry.entry_id);
  return row ? JSON.parse(row.new) : null;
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
  eq("no state and no number known: the SHOP's state (27), CGST 90.00 + SGST 90.00, 200 not 422 (Athi 13 Dec, reverses ACC-524's refusal)", [none.res.status, amounts(none.heads)], [200, [100000, 9000, 9000]]);
  eq('…the answer carries the tag: state 27, source shop, assumed true', none.res.body.place_of_supply, { state: '27', source: 'shop', assumed: true });
  eq('…and the entry STORES it (one change-log row, assumed true)', storedTag(R, 'IGST-none'), { v: 1, state: '27', source: 'shop', assumed: true });
  const asked = await R.q('POST', '/preview', { kind: 'sale_invoice', customer: CUST, doc_no: 'IGST-prev', date: '2026-10-05', price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: fig.gross, gst_rate: fig.rate }], client_ref: 'IGST-prev' });
  ok('the preview answers the same place, assumed', asked.body.ok === true && asked.body.place_of_supply && asked.body.place_of_supply.assumed === true, JSON.stringify(asked.body));
  const lied = await post(R, 'IGST-lie', {}, null, fig, { place_of_supply: { source: 'customer', assumed: false } });
  eq('a client sending source customer and assumed:false but NO state, for a no-state customer: only .state is read, the door re-derives, still stored assumed true', storedTag(R, 'IGST-lie'), { v: 1, state: '27', source: 'shop', assumed: true });
  const named = await post(R, 'IGST-named', {}, null, fig, { place_of_supply: { state: '27', source: 'customer', assumed: false } });
  eq('a client naming state 27 is a GIVEN place: stored source given, assumed false (its source word is never read)', storedTag(R, 'IGST-named'), { v: 1, state: '27', source: 'given', assumed: false });
  const edited = await post(R, 'IGST-edit', {}, null, fig, { place_of_supply: '29' });
  eq('the owner edits the state to 29: IGST 180.00, source given, assumed false', [amounts(edited.heads), storedTag(R, 'IGST-edit')], [[100000, 18000], { v: 1, state: '29', source: 'given', assumed: false }]);
  const real = await post(R, 'IGST-real', { state_code: '29' }, null, fig);
  eq('a customer WITH a state is not assumed: source customer, assumed false', storedTag(R, 'IGST-real'), { v: 1, state: '29', source: 'customer', assumed: false });
  const words = await post(R, 'IGST-words', { state_code: 'Tamil Nadu' }, null, fig);
  eq('a state in words (Tamil Nadu = 33): IGST 180.00 against the 27 shop', [amounts(words.heads), storedTag(R, 'IGST-words').state], [[100000, 18000], '33']);

  for (const [i, saved2] of ['99', 'XX'].entries()) {
    const r = await post(R, 'IGST-bad' + i, { state_code: saved2 }, null, fig);
    ok('a saved state of ' + JSON.stringify(saved2) + ' is no state: refused PARTY_STATE_MISSING, nothing posted, never the shop\'s', r.res.status === 422 && JSON.stringify(r.res.body).indexOf('PARTY_STATE_MISSING') >= 0 && Object.keys(r.heads).length === 0, JSON.stringify(r.res.body));
  }
  const junkGiven = await post(R, 'IGST-badgiven', {}, null, fig, { place_of_supply: '99' });
  ok('a place the sender NAMED that is no state: refused, nothing posted', junkGiven.res.status === 422 && Object.keys(junkGiven.heads).length === 0, JSON.stringify(junkGiven.res.body));
  const padded = await post(R, 'IGST-pad', { state_code: ' Karnataka ' }, null, fig);
  eq('a saved state of " Karnataka " is 29: IGST 180.00', amounts(padded.heads), [100000, 18000]);
  const clash = await post(R, 'IGST-clash', { state_code: '27' }, '29AAAAA0000A1Z5', fig);
  eq('the list says 27, the GSTIN says 29: the number wins (as the counter bill reads it): IGST 180.00', amounts(clash.heads), [100000, 18000]);
  const again = await post(R, 'IGST-other', { state_code: '29' }, null, fig);
  ok('a replay of a posted ref answers duplicate and posts nothing again', again.res.body && again.res.body.duplicate === true && R.X.T.entries.filter((e) => e.source_ref === 'ev:sale_invoice:IGST-other').length === 1, JSON.stringify(again.res.body));
  R.close();
}

/** the shop in Tamil Nadu (33), Rs 1,180.00 inclusive at 18%: the hand cases of L1-INV-POS (taxable 1,000.00 + tax 180.00) */
async function runTn() {
  const R = await rig(IN_33);
  if (!R) return;
  standIn(IN_33);
  require('../lib/books-manual-invoice').onRail = async () => false;
  R.X.T.parties.push({ owner: SHOP, party_id: CUST, party_no: 'C-00001', name: 'Local Customer', customer: true, credit_days: 30 });
  const fig = { gross: 1180, rate: 18 };
  const same = await post(R, 'TN-1', { state_code: '33' }, null, fig);
  eq('(1) customer Tamil Nadu: CGST 90.00 + SGST 90.00, assumed false', [amounts(same.heads), storedTag(R, 'TN-1')], [[100000, 9000, 9000], { v: 1, state: '33', source: 'customer', assumed: false }]);
  const other = await post(R, 'TN-2', { state_code: '29' }, null, fig);
  eq('(2) customer Karnataka: IGST 180.00, assumed false', [amounts(other.heads), storedTag(R, 'TN-2').assumed], [[100000, 18000], false]);
  const none = await post(R, 'TN-5', {}, null, fig);
  eq("(5) customer with NO state: the shop's 33, CGST 90.00 + SGST 90.00, assumed true, 200 not 422", [none.res.status, amounts(none.heads), none.res.body.place_of_supply], [200, [100000, 9000, 9000], { state: '33', source: 'shop', assumed: true }]);
  const junk = await post(R, 'TN-6', { state_code: '99' }, null, fig);
  ok("(6) a junk state code: refused in words, never the shop's", junk.res.status === 422 && Object.keys(junk.heads).length === 0, JSON.stringify(junk.res.body));
  const clash = await post(R, 'TN-11', { state_code: '33' }, '29AAAAA0000A1Z5', fig);
  eq('(11) a GSTIN of another state than the list: the number wins, IGST, assumed false', [amounts(clash.heads), storedTag(R, 'TN-11').assumed], [[100000, 18000], false]);
  const odd = await post(R, 'TN-13', { state_code: '33' }, null, { gross: 1001, rate: 18 });
  ok('(13) Rs 1,001.00 inclusive: sales + tax heads add up to the 100100 billed', Object.values(odd.heads).reduce((a, b) => a + b, 0) === 100100, JSON.stringify(odd.heads));
  const later = await post(R, 'TN-5', { state_code: '29' }, null, fig);
  ok('(12) a replay after the customer got a state answers the first entry (200, duplicate) with the place it was booked under; its stored tag stays assumed true', later.res.status === 200 && later.res.body.duplicate === true && storedTag(R, 'TN-5').assumed === true && JSON.stringify(later.res.body.place_of_supply) === JSON.stringify({ state: '33', source: 'shop', assumed: true }), JSON.stringify(later.res.body));
  eq('…and no second entry was posted', R.X.T.entries.filter((e) => e.source_ref === 'ev:sale_invoice:TN-5').length, 1);
  const changed = await R.q('POST', '/events', { kind: 'sale_invoice', customer: CUST, doc_no: 'TN-5', date: '2026-10-05', price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: 2360, gst_rate: 18 }], client_ref: 'TN-5' });
  ok('(12b) the same ref with a REALLY different body (another amount) is still refused EVENT_REF_REUSED', changed.status === 409 && JSON.stringify(changed.body).indexOf('EVENT_REF_REUSED') >= 0, JSON.stringify(changed.body));
  const sameNamed = await post(R, 'TN-5', { state_code: '29' }, null, fig, { place_of_supply: '33' });
  ok('(12d) first assumed (shop 33), resent NAMING 33: the same journal replays; the answer is the STORED tag (shop, assumed true), never given/false; one entry', sameNamed.res.body.duplicate === true && JSON.stringify(sameNamed.res.body.place_of_supply) === JSON.stringify({ state: '33', source: 'shop', assumed: true }) && R.X.T.entries.filter((e) => e.source_ref === 'ev:sale_invoice:TN-5').length === 1, JSON.stringify(sameNamed.res.body));
  const previewed = await R.q('POST', '/preview', { kind: 'sale_invoice', customer: CUST, doc_no: 'TN-5', date: '2026-10-05', price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: fig.gross, gst_rate: fig.rate }], client_ref: 'TN-5', place_of_supply: '33' });
  ok('(12e) the preview of that resend also answers the STORED tag (shop, assumed true)', previewed.body.duplicate && JSON.stringify(previewed.body.place_of_supply) === JSON.stringify({ state: '33', source: 'shop', assumed: true }), JSON.stringify(previewed.body));
  const named = await post(R, 'TN-5', { state_code: '29' }, null, fig, { place_of_supply: '29' });
  ok('(12c) the same ref with a place the sender NAMES now (29) is another body: refused EVENT_REF_REUSED', named.res.status === 409 && JSON.stringify(named.res.body).indexOf('EVENT_REF_REUSED') >= 0, JSON.stringify(named.res.body));
  R.close();
}

/** a shop with NO tax number is unregistered: no output tax at all, so no place of supply arises: it neither waits nor writes a tag (Athi 13 Dec, decision 1) */
async function runUnregistered() {
  const R = await rig(IN_NONE);
  if (!R) return;
  standIn(IN_NONE);
  require('../lib/books-manual-invoice').onRail = async () => false;
  R.X.T.parties.push({ owner: SHOP, party_id: CUST, party_no: 'C-00001', name: 'Local Customer', customer: true, credit_days: 30 });
  const r = await post(R, 'UN-1', {}, null, { gross: 1180, rate: 18 });
  ok('(9) an unregistered shop, customer with no state: posts (200), no tax head, no tag, no place in the answer', r.res.status === 200 && Object.keys(r.heads).length === 1 && storedTag(R, 'UN-1') === null && r.res.body.place_of_supply === undefined, JSON.stringify([r.res.body, r.heads]));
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
  ok('the tag is written inside the entry\'s own transaction (writeJournal hands place-of-supply-tag.store its handle)', /place-of-supply-tag'\)\.store\(handle, entity, out\.entry_id, entryEvent\)/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'books.js'), 'utf8')));
  ok('the keyed invoice and the bank income door both decide the place through buyer-state.placeOfSupplyOf', /placeOfSupplyOf/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-manual-invoice.js'), 'utf8')) && /placeOfSupplyOf/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-bank-tax.js'), 'utf8')));
  const source = (f) => fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8');
  ok('the counter buyer (tax-copy) asks buyer-state.buyerStateOf; the keyed invoice asks buyer-state.placeOfSupplyOf, which asks the same buyerStateOf (one order of the buyer\'s state)', /buyerStateOf/.test(source('tax-copy.js')) && /placeOfSupplyOf/.test(source('books-manual-invoice.js')) && /placeOfSupplyOf\([\s\S]*?buyerStateOf\(\{ number, listed, identity \}\)/.test(source('buyer-state.js')));
  ok('neither re-derives the state from the first two digits of the number', !/gstin\.slice\(0, 2\)/.test(source('tax-copy.js')) && !/\.slice\(0, 2\)/.test(source('books-manual-invoice.js')));
}

(async () => { guardOneOrder(); await runIn(); await runTn(); await runUnregistered(); await runAu(); done(); })().catch((e) => { console.error(e); process.exitCode = 1; });
