'use strict';
/**
 * lib/books-manual-invoice.js — A SALES INVOICE AND A SUPPLIER BILL KEYED BY HAND (W-17, the owner YES 5 Dec 2026; requirement docs/14-accounting/REQUIREMENT-books-past-start-invoice-bill.md)
 * OWNER     cb-accounting
 * RISK      money and tax: the lines are taxed by the one engine; this file adds no tax figure and posts nothing
 * OWNS      saleInvoice (the engine's `sale_bill` for a customer) · supplierBill (the existing `expense` on credit, with the bill's number, due date and lines) · refuseIfOnRail (one door per party) · firstPlaceOf (a replay keeps the place its entry was first booked under)
 * CALLED BY lib/books-manual.js BUILD (kinds sale_invoice and supplier_bill), through POST /preview and POST /events: no route of its own
 * FLOW      body ──▶ saleInvoice: services.askedShopOf (the shop is the seller) + the customer's identity row (the buyer) → tax-lines.invoiceFor → books-hooks.byRateOf → `sale_bill`
 *           body ──▶ supplierBill: lines → the existing BUILD.expense bill path (taxedInvoice → billHeads → input tax) on the supplier's credit
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⭐ ONE DOOR PER PARTY: a customer ON THE RAIL (the one question lib/local-identity.onRailSql asks) is invoiced through the send door (POST /chits/send), whose chit posts both sides; a keyed invoice for the same customer would post a second sale and a second tax figure (source_ref ev:... against chit:...), so it is refused in words, code PARTY_ON_RAIL.
 *   A keyed supplier bill is NOT refused for a rail supplier who never sent a chit: the buyer would have no way to book it (critic, 5 Dec).
 */
const books = require('./books');
const periodLib = require('./books-period');

const { ask: askQuestion, refuse } = periodLib;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/** the id of the customer or supplier the screen picked, or the question to ask */
function partyIdOf(body, question) {
  const sent = body.customer || body.supplier || body.party_id;
  if (!UUID.test(String(sent || ''))) throw askQuestion(question);
  return String(sent);
}

/** the due date typed (a real day), or undefined: the party's credit days then decide (books-bill-days) */
function dueDateOf(body) {
  const typed = String(body.due_date || '').trim();
  if (!typed) return undefined;
  if (!ISO_DAY_SHAPE.test(typed)) throw askQuestion('Give the due date like 2026-12-31, or leave it empty.');
  return typed;
}

/** is this party on the rail: an active business that can receive a chit (lib/local-identity.onRailSql, the one SQL of that question) */
async function onRail(partyId) {
  const { query } = require('../db');
  const { boundRead } = require('./bound-read');
  const found = await boundRead(query, partyId, `SELECT 1 FROM identities i WHERE i.identity_id = $1 AND ${require('./local-identity').onRailSql('i')}`, [partyId]);
  return found.rows.length > 0;
}

/** ⭐ one door per party: a customer on the rail is invoiced by sending it, never keyed (PARTY_ON_RAIL, 422) */
async function refuseIfOnRail(partyId) {
  if (await module.exports.onRail(partyId)) throw refuse('This customer is connected to you on ChitBridge. Send the invoice to them instead, so they get it as a bill and both books agree. Nothing was posted.', 'PARTY_ON_RAIL');
}

/**
 * ⭐ the buyer of a keyed invoice, as the PARTY LIST knows it (ACC-514 proof, 11 Dec 2026): services.partyOfEntity reads the customer's identity row, which a customer the shop keeps locally lacks —
 * its state and tax number sit on the shop's own list (customer_list.state_code via the books store's parties(), party_tax_id via party-tax-ids). Under a state-split pack the buyer's state
 * decides which tax heads apply (the engine's determine, buyer.State), so it is read here and handed to invoiceFor; a border pack has no state and gets the identity party as before.
 * The place of supply is decided ONCE by buyer-state.placeOfSupplyOf (Athi 13 Dec 2026, which reverses the 11 Dec refusal for a customer with no state, ATHI-DECISIONS 232bb5a69): a state the sender named · else the buyer's (number, list, identity) ·
 * else the SHOP's, tagged assumed (the answer and the entry keep the tag). The sender's source and assumed are never read. A shop with no tax number is unregistered and charges no tax, so no place arises (no tag, no wait).
 * PARTY_STATE_MISSING stays for a state that names no real state, or a registered shop whose own number names none. → { buyer, place: { state, source, assumed } | null }
 */
async function buyerOf(x, customer, shop, body, sourceRef) {
  const buyer = await require('./services').partyOfEntity(customer);
  const country = (x.s && x.s.country) || '';
  if (!require('./tax-lines').splitsByState(country)) return { buyer, place: null };
  const { number, listed } = await listedOf(x, customer, buyer, country);
  const named = require('./buyer-state').givenPlaceOf(body && body.place_of_supply);
  const first = named ? null : await firstPlaceOf(x.entity, sourceRef); /* read only where the tax splits by state, and only when the sender named no place */
  const place = first || placeOfBuyer({ buyer, number, listed, shop, sent: named });
  if (!place) return { buyer, place: null };
  return { buyer: Object.assign({}, buyer, number ? { Gstin: number } : null, { State: place.state }, place.source === 'given' ? { Pos: place.state } : null), place };
}
/**
 * the place a keyed invoice was FIRST booked under, for a replay of its client_ref (the entry's own tag, place-of-supply-tag): the same body sent again is the same entry, so the place it was taxed under is kept
 * even when the customer's state has been saved since (the journal compare in books-event-guard would otherwise read the new place as another body: EVENT_REF_REUSED). null = nothing booked under this ref yet
 */
async function firstPlaceOf(entity, sourceRef) {
  const entry = await require('../db').withEntity(entity, (handle) => require('./books-store').entryBySource(handle, entity, sourceRef));
  return entry ? require('./place-of-supply-tag').tagOfEntry(entity, entry.entry_id) : null;
}
/** the customer's tax number and saved state as the shop's own party list holds them (books-store parties() + party-tax-ids) → { number, listed } */
async function listedOf(x, customer, buyer, country) {
  const PartyTaxIds = require('./party-tax-ids');
  const held = await require('../db').withEntity(x.entity, async (handle) => ({
    row: ((await require('./books-store').parties(handle, x.entity, [customer])) || [])[0] || {},
    ids: await PartyTaxIds.taxIdsByParty(handle, x.entity, [customer])
  }));
  return { number: PartyTaxIds.taxIdOf(held.ids.get(customer), require('./profile').taxIdWordOf(country), held.row.gstin || buyer.Gstin), listed: held.row.state_code };
}
/**
 * the place of supply of one keyed invoice (buyer-state.placeOfSupplyOf: sent · buyer's · shop's assumed), or null for a shop with no tax number (unregistered: no output tax, so no place arises and nothing waits, Athi 13 Dec 2026, decision 1);
 * a state that names no real state, or a registered shop whose own number names none, is PARTY_STATE_MISSING
 */
function placeOfBuyer({ buyer, number, listed, shop, sent }) {
  const states = require('./buyer-state'), sellerNumber = String((shop.party && shop.party.Gstin) || '').trim();
  if (!sellerNumber) return null;
  const place = states.placeOfSupplyOf({ given: states.givenPlaceOf(sent), number, listed, identity: buyer.State, shopState: states.shopStateOf(sellerNumber) });
  if (!place) throw refuse((buyer.LglNm || 'This customer') + "'s state is not known, so we cannot tell which tax applies. Choose the customer's state, then save the invoice again. Nothing was posted.", 'PARTY_STATE_MISSING');
  return place;
}
/** the lines typed on the sheet: at least one, each named; the tax engine rates them (a line with no rate is asked for) */
function linesOf(body, what) {
  const lines = Array.isArray(body.lines) ? body.lines : [];
  if (!lines.length) throw askQuestion('Add the lines of ' + what + '.');
  return lines;
}

/** the shop as the invoice's seller, its registration asked when nobody said (services.askedShopOf): the unasked question is said in words, never priced at no tax */
async function sellerOf(entity) {
  try {
    return await require('./services').askedShopOf(entity, {});
  } catch (failure) {
    if (failure && failure.code === 'registration_unknown') throw refuse(String((failure.said && failure.said[1]) || failure.message) + ' Nothing was posted.'); /* a books refusal (422 BOOKS_REFUSED): the till's 409 TAX_REGISTRATION_UNKNOWN is the till's own status */
    throw failure;
  }
}

/**
 * a sales invoice to a customer: the engine's `sale_bill` (Dr the customer for what is unpaid · Cr sales per rate · Cr the tax), dated, numbered and due as typed. Open in Receivables
 * as the party item the bank line settles later. `client_ref` is required so a second tap never posts twice (ev:sale_invoice:<ref>).
 */
async function saleInvoice(x, body, tools) {
  const customer = partyIdOf(body, 'Which customer?');
  const source_ref = tools.sourceRef('sale_invoice', body);
  if (!source_ref) throw askQuestion('A reference (client_ref) is needed, so a second tap never posts twice.');
  await refuseIfOnRail(customer);
  const lines = linesOf(body, 'the invoice');
  const date = periodLib.dateOf(body, 'date', periodLib.today(x.s));
  const taxLines = require('./tax-lines');
  const shop = await sellerOf(x.entity);
  const said = require('./books-input').flagOf(body.price_includes_tax, 'price_includes_tax');
  const { buyer, place } = await buyerOf(x, customer, shop, body, source_ref);
  const made = taxLines.invoiceFor({
    lines,
    seller: shop.party,
    buyer,
    currency: x.cur,
    priceIncludesTax: said === undefined ? shop.priceIncludesTax : said === true,
    at: date,
    bill_day: taxLines.billDayOf({ billed_at: date }, 'invoice', null, null),
    purpose: 'invoice',
    chit_id: String(body.doc_no || '').trim() || null
  });
  if (made.unrated) throw askQuestion('Every line of the invoice needs its ' + require('./tax-shelf').taxWordOf(x.s && x.s.country) + ' rate.');
  const byRate = require('./books-hooks').byRateOf(made.invoice, x.cur);
  const docNo = String(body.doc_no || '').trim();
  const event = tools.ownerEvent(x, { type: 'sale_bill', party: customer, by_rate: byRate.rows, paid: {}, round_off: 0, date, currency: x.cur, source_ref, due_date: dueDateOf(body), narration: tools.narr(body, 'Invoice ' + (docNo || 'to customer')) });
  if (docNo) event.doc_ref = docNo;
  event.place_of_supply = place; /* null for a border pack or an unregistered shop; */ /* kept with the entry by place-of-supply-tag.store, and returned in the answer */
  return { ev: event, meta: { credit: null, bill: null, place_of_supply: place, line_totals: require('./books-manual-bill-tax').lineTotalsOf(made.invoice, x.cur) }, numbering: require('./books-invoice-number').numberingOf(x, docNo, source_ref) }; /* no typed number, a country whose number rule is verified: the post takes the next number of the invoice series */
}

/**
 * a supplier bill for something used (a fee, rent, repairs): the EXISTING expense on credit — Dr the expense class + the tax credit · Cr the supplier — carrying the bill's number, due date and typed lines.
 * The tax is the engine's (taxedInvoice → billHeads, as a typed bill); only the supplier's number is asked where the pack's credit rule says so.
 */
async function supplierBill(x, body, tools) {
  const supplier = partyIdOf(body, 'Which supplier?');
  const date = periodLib.dateOf(body, 'date', periodLib.today(x.s));
  const lines = linesOf(body, 'the bill');
  const docNo = String(body.doc_no || '').trim();
  refuseUnknownInvoiceWord(body);
  const bill = Object.assign(await billFacts(x, body), { lines, date, doc_no: docNo || null });
  const fromRecord = require('./books-manual-bill-tax').recordNote(x, body, bill.supplier_gstin);
  const built = await tools.expense(x, Object.assign({}, body, { tax_invoice: undefined, supplier, party_id: undefined, bill, narration: tools.narr(body, 'Bill ' + (docNo || 'from supplier') + fromRecord) }));
  const dueDate = dueDateOf(body);
  if (dueDate) built.ev.due_date = dueDate;
  if (docNo) built.ev.doc_ref = docNo;
  return built;
}
/** the owner's word on the supplier's tax invoice is 'held' or 'none' (the route keeps 'held' as the mark); anything else is refused in words */
function refuseUnknownInvoiceWord(body) {
  if (body.tax_invoice !== undefined && !require('./books-tax-invoice-mark').BILL_WORDS.includes(body.tax_invoice)) throw refuse("tax_invoice is 'held' (you hold the supplier's tax invoice) or 'none'. Nothing was posted.");
}
/** the typed bill's parties and tax facts: the supplier's number and name, the shop's own number (as the plain expense form reads it) and the place of supply */
async function billFacts(x, body) {
  return Object.assign(await require('./books-manual-bill-tax').shopTaxFacts(x), { supplier_gstin: await require('./books-manual-bill-tax').supplierNumberOf(x, body), supplier_name: body.supplier_name, price_includes_tax: body.price_includes_tax });
}

/** the three tiles the ＋ Entry sheet offers (GET /events): the same shape as every row of books-manual CATALOGUE; `FIELD` is that file's own field table, handed in so this file never requires its parent */
function catalogueRows(FIELD) {
  const inclusive = { key: 'price_includes_tax', kind: 'choice', required: false, label: 'Prices', options: [{ v: 'true', l: 'Prices include the tax' }, { v: 'false', l: 'Tax is added to the prices' }] };
  const when = [inclusive, { key: 'doc_no', kind: 'text', required: false }, { key: 'due_date', kind: 'date', required: false }, FIELD.date, FIELD.note];
  return [
    { kind: 'sale_invoice', words: 'Raise an invoice', icon: 'receipt', band: 'received', voucher: 'Sales invoice', ledger_group: 'sales', fields: [{ key: 'customer', kind: 'pick', pick: 'customer', required: true }, { key: 'lines', kind: 'lines', required: true }].concat(when) },
    { kind: 'sale_credit_note', words: 'Credit a customer', icon: 'receipt-minus', band: 'received', voucher: 'Credit note', ledger_group: 'sales', fields: [{ key: 'customer', kind: 'pick', pick: 'customer', required: true }, { key: 'against_ref', kind: 'text', required: true }, { key: 'amount', kind: 'amount', required: true, label: 'Amount credited, tax included' }, { key: 'reason', kind: 'text', required: false }, FIELD.date, FIELD.note] },
    { kind: 'supplier_bill', words: 'Supplier bill', icon: 'receipt', band: 'bought', voucher: 'Supplier bill', ledger_group: 'expenses', fields: [{ key: 'supplier', kind: 'pick', pick: 'supplier', required: true }, { key: 'class', kind: 'pick', pick: 'expense_class', required: true }, { key: 'lines', kind: 'lines', required: true }, { key: 'supplier_gstin', kind: 'text', required: false, step: 3, label: null }].concat(when) }
  ];
}

/** the two builders for BUILD (spread there): `tools` = { ownerEvent, narr, sourceRef, expense } handed in, so this file never requires its parent */
const kinds = (tools) => ({ sale_invoice: (x, body) => saleInvoice(x, body, tools), supplier_bill: (x, body) => supplierBill(x, body, tools), sale_credit_note: (x, body) => require('./books-sale-credit-note').saleCreditNote(x, body, { own: tools.ownerEvent, narr: tools.narr, sourceRef: tools.sourceRef }) });

/** one grid row with the pack's own words filled into its fields: the payment modes, the supplier's tax-number label (the pack's word, to reverse the tax on a note or to claim it on a bill), and an expense's own tax answer */
function rowWithPackFields(entry, modes, settings, expenseFields) {
  const country = settings && settings.country;
  const taxNumberLabel = (field) => Object.assign({}, field, { label: "Supplier's " + require('./tax-shelf').taxIdWordOf(country) + (entry.kind === 'supplier_bill' ? ' (to claim the ' : ' (to reverse ') + require('./tax-shelf').taxWordOf(country) + ')' });
  const filled = (field) => (field.pick === 'mode' ? Object.assign({}, field, { options: modes }) : field.key === 'supplier_gstin' ? taxNumberLabel(field) : field);
  const taxWord = require('./tax-shelf').taxWordOf(country), numbered = require('./docnumber').rules(country).verified;
  const hint = (field) => (numbered && entry.kind === 'sale_invoice' && field.key === 'doc_no' ? { hint: 'Left empty, we give it the next number.' } : null);
  const worded = (field) => Object.assign(require('./books-event-words').fieldWithWords(entry.kind, field, taxWord), hint(field));
  const fields = entry.fields && entry.fields.map(filled).concat(entry.kind === 'expense' ? expenseFields : []).map(worded);
  return Object.assign({ preview: true, post: 'POST /events' }, entry, fields && { fields });
}
/** the two staff-advance rows, pointed at the group this pack files advances under (a copy: the file's rows are one list for every country) */
function inStaffGroup(entry, pack) {
  if (entry.ledger_group !== 'loans_advances_asset' || entry.band !== 'staff') return entry;
  const group = require('./wages-owed').staffAdvanceGroup(pack);
  return Object.assign({}, entry, { ledger_group: group, fields: entry.fields.map((field) => (field.group ? Object.assign({}, field, { group }) : field)) });
}
/** the grid GET /events lists: the file's own rows and this file's two tiles, the rows a pack has no ledger for left out, each with the pack's words filled in */
function gridEvents(rows, given) {
  const { pack, modes, settings, expenseFields } = given;
  return rows
    .concat(catalogueRows(given.FIELD))
    .filter((entry) => !entry.needs_role || (pack.ledgers || []).some((ledger) => ledger.role === entry.needs_role))
    .map((entry) => rowWithPackFields(inStaffGroup(entry, pack), modes, settings, expenseFields));
}

/** the two kinds this file adds: the 'What happened?' sentence of a bad kind keeps its frozen wording (docs/contracts/api-legacy.json), so they are not listed in it */
const DOCUMENT_KINDS = ['sale_invoice', 'supplier_bill', 'sale_credit_note'];

module.exports = { DOCUMENT_KINDS, kinds, gridEvents, catalogueRows, rowWithPackFields, saleInvoice, supplierBill, refuseIfOnRail, onRail, buyerOf };
