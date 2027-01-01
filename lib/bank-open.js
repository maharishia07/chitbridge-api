/* lib/bank-open.js — THE OPEN DOCUMENTS the bank sheet matches a statement line against (M4, BNK-new-8, l16-bankmatch-fix).
 * OWNS      railChitsOf(req, rows) (the rail chits as GET /bank/rail answers them) · openDocuments(handle, entity, opts) → { parties, open_items }: every customer / supplier of the shop (not only those on the rail) and every OPEN bill or invoice, each with its currency; card_sales = the card takings the books still hold unsettled on the card clearing ledger (W-56: a card settlement with nothing open to clear is no clearing, the engine asks).
 * CALLED BY routes/books.js GET /bank/rail (the web hands both lists to the engine: bank-recon suggest / explain, `parties` and `open_items`).
 * ⭐ NO SECOND CALCULATION: the open figure of a document is books-engines receivables().outstanding — the amount a payment may still be allocated to, the same figure
 *   Books.proposeFor and POST /payments (allocations) read, so a line proposed against a document can be posted against it.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * ⚠️ a supplier's bills are cost money: `withCosts: false` (a co-assist that cannot see costs) leaves the supplier side out, as /dues does for it.
 */
'use strict';
const Engines = require('./books-engines');
const Store = require('./books-store');
const Books = require('./books');
const CardClearing = require('./books-card-clearing');
const PartyFields = require('./party-fields');

const SIDES = [{ side: 'customer', role: 'debtors' }, { side: 'supplier', role: 'creditors' }];

/** the open documents this money fits: `same` = those of exactly this figure; `payer` = those of a party the bank's words name (a word of 4 letters or more of the name). The ONE test, for posting by rules and for money in */
function docsFitting(open, parties, money) {
  const same = open.filter((doc) => doc.open_minor === money.amount_minor);
  const said = ' ' + String(money.words || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ') + ' ';
  const named = new Set(parties.filter((party) => String(party.name).toUpperCase().split(/[^A-Z0-9]+/).some((word) => word.length >= 4 && said.includes(' ' + word + ' '))).map((party) => party.id));
  return { same, payer: open.filter((doc) => named.has(String(doc.party))) };
}
/** the open bills of one control account → [{ ref, party, side, open_minor, due_date, date, currency }] (the engine's own outstanding figure) */
async function openOf(handle, entity, side, currency) {
  const account = await Books.controlOf(handle, entity, side);
  const items = await Books.partyItems(handle, entity, null, account.account_id);
  if (!items.length) return [];
  const byRef = Engines.receivables().outstanding(items).by_ref;
  return Object.keys(byRef)
    .map((ref) => byRef[ref])
    .filter((doc) => doc.kind === 'bill' && doc.outstanding_minor > 0 && !doc.disputed)
    .map((doc) => ({ ref: doc.ref, party: String(doc.party), side, open_minor: doc.outstanding_minor, due_date: doc.due_date || null, date: doc.date || null, currency }));
}
/** the shop's customers and suppliers as the engine compares names: [{ id, name, kind, gstin }] (gstin = the party's stored GSTIN, else the one its identity carries, else null: the bank sheet's supplier-GSTIN default) — a party on both lists is ONE row with no kind */
function partiesOf(names, withCosts, taxBy, scheme) {
  const rows = [];
  names.forEach((party) => {
    const row = partyRow(party, withCosts, taxBy, scheme);
    if (row) rows.push(row);
  });
  return rows;
}
/** the sides of the shop's books this party is on, as this reader may see them (a cost-blind reader sees no supplier side) */
function kindsOf(party, withCosts) {
  return [party.customer ? 'customer' : null, party.supplier && withCosts ? 'supplier' : null].filter(Boolean);
}
/** one party as the bank sheet names it: { id, name, kind?, gstin }, or null when it has no name or no side this reader may see; a party on both lists has no kind (two rows would be 'more than one party' to the engine) */
function partyRow(party, withCosts, taxBy, scheme) {
  const name = party.nickname || party.name || null;
  const kinds = kindsOf(party, withCosts);
  if (!name || !kinds.length) return null;
  const id = String(party.party_id);
  return { id, name, kind: kinds.length === 1 ? kinds[0] : undefined, gstin: PartyFields.taxIdOf(taxBy && taxBy.get(id), scheme, party.gstin) };
}
/**
 * openDocuments(handle, entity, { names: Map(party_id → Store.parties row), currency, withCosts, chart?, shopDay? }) → { parties, open_items, card_sales: [{ code, open_minor, currency, since }] } (card_sales only when the caller names the chart and the shop's day; else [])
 * one read of each control account's rows, one read of the document numbers (Store.billNos); nothing per row.
 */
async function openDocuments(handle, entity, opts) {
  const withCosts = opts.withCosts !== false;
  const lists = [];
  for (const one of SIDES) {
    if (one.side === 'supplier' && !withCosts) continue;
    lists.push(await openOf(handle, entity, one.side, opts.currency));
  }
  const open = [].concat(...lists);
  const refs = open.map((doc) => doc.ref),
    billNos = open.length ? await Store.billNos(handle, entity, refs) : {},
    said = await require('./books-bill-ref').shownRefs(handle, entity, [], refs, billNos); /* the ONE reader of the number people read: a bill with none reads as its entry number */
  const card = opts.chart && opts.shopDay ? await CardClearing.openCard(handle, entity, opts.chart, opts.shopDay, opts.currency) : [];
  const taxBy = await PartyFields.taxIdsByParty(handle, entity, Array.from(opts.names.keys()).map(String)); /* one read: the shop's stored tax ids of its parties */
  const scheme = require('./profile').taxIdWordOf((await Store.taxRegistration(handle, entity)).country || ''); /* the pack's own word for the number (GSTIN · ABN · TRN), never a country named here */
  return { parties: partiesOf(opts.names, withCosts, taxBy, scheme), open_items: open.map((doc) => Object.assign({ bill_no: billNos[doc.ref] || said[doc.ref] || null }, doc)), card_sales: card.map((item) => ({ code: item.code, open_minor: item.balance_minor, currency: item.currency, since: item.since })) };
}
/** the rail chits a bank line may name, as the screen reads them: the chit, its party and the bills it settled (a payee's bank details stay the owner's, C6) */
function railChitsOf(req, rows) {
  const li = (line) => ({
    ref_chit_id: line.ref_chit_id || null,
    bill_no: line.bill_no || null,
    applied_minor: Number.isInteger(line.applied_minor) ? line.applied_minor : null
  });
  return rows.map((item) => railChitOf(req, item, li));
}
/** the lines of a chit that name a bill (a note line names none) */
function billLinesOf(item) {
  return (Array.isArray(item.line_items) ? item.line_items : []).filter((line) => line && line.ref_chit_id);
}
/** one rail chit as the screen reads it (an adviser reads the bank lines, never a payee's bank details, C6) */
function railChitOf(req, item, lineOf) {
  const business = item.business_json || {};
  return {
    chit_id: item.chit_id,
    direction: item.direction,
    status: item.status || null,
    created_at: item.created_at ? new Date(item.created_at).toISOString() : null,
    party: { id: item.party_id || null, name: item.party_name || null },
    business_json: { kind: business.kind, currency: business.currency || null, payment_advice: req.acting_for_grant ? undefined : business.payment_advice || undefined, bank_query: business.bank_query || undefined },
    line_items: billLinesOf(item).map(lineOf)
  };
}
module.exports = { railChitsOf, openDocuments, partiesOf, openOf, docsFitting };
