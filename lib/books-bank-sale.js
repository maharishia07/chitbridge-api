'use strict';
/**
 * lib/books-bank-sale.js — MONEY FROM A NAMED CUSTOMER WITH NO OPEN INVOICE, posted as a SALE paid by bank (FIN-175 slice 1b, 19 Dec 2026; plan PM/IN-BANK-CUSTOMER-SALE-API-PLAN-2026-12-19.md; cb-critic CHANGE applied, cb-api GO).
 * OWNER     cb-finance (with cb-accounting for the return side: lib/offrail-itc.js TYPED_OUTPUT reads this kind)
 * RISK      money and tax
 * OWNS      bankCustomerSale (the builder of POST /events and /preview kind bank_customer_sale) · kindRateOf (the owner's named sale kind → a rate of the pack, or a zero kind)
 * CALLED BY lib/books-manual.js BUILD.bank_customer_sale
 * FLOW      amount (the GROSS the bank received) + party_id (a customer) + sale_kind (gst_<rate> or a zero kind, REQUIRED) + place_of_supply (required when the customer has no tax number) + client_ref (required) → the ONE tax splitter
 *           (books-bank-return rowOf → books-manual-bill-tax) → heads → the engine's `sale_bill` event paid { the account it reached } (books-pay-account bankEndOf; Dr that account the whole figure · Cr sales · Cr output tax per head; the customer nets to nil). Nothing is worked out here.
 * CARD      16-finance/README
 * Refused in words, nothing posted: no customer or a stranger/supplier, no sale_kind or one the pack lacks (SALE_NEEDS_KIND), a registration nobody has confirmed, no client_ref, no place when the customer has no number, a pack with one tax head (its own proposal path).
 * A shop that is not a REGULAR registrant (composition, not registered) posts all of it as sales with no tax, whatever kind was named.
 */
const periodLib = require('./books-period');

const { ask: askQuestion, refuse } = periodLib;
const WORDS = {
  which: 'Which customer was the money from? Pick one from your customers.',
  stranger: 'That is not one of your customers. Money from a supplier is not a sale: pick a customer.'
};
const NEEDS_KIND = 'Say what kind of sale this is, for example 18% tax or no tax. Nothing was posted.';

/** the owner's named kind as { rate } of the pack's menu in force on the day (gst_<rate>), or { rate: 0 } for a zero kind the pack lists; null when it is none of the pack's */
function kindRateOf(x, kind, date) {
  const named = String(kind || '');
  const gst = /^gst_(\d+(?:\.\d+)?)$/.exec(named);
  if (gst) return require('./books-manual-bill-tax').packRatesOf(x, date).indexOf(Number(gst[1])) >= 0 && Number(gst[1]) > 0 ? { rate: Number(gst[1]) } : null;
  const kinds = (require('./books').packOf(x.s).tax || {}).supplyKinds || {};
  return kinds[named] && Number(kinds[named].rate) === 0 ? { rate: 0 } : null;
}

/** the registration answer: 'regular' collects tax; composition or not registered posts all sales with no tax; nobody has said refuses in words (never taken as collecting) → true when tax is collected */
async function collectsTax(x) {
  const answer = await require('./country-setup').registrationOfShop(x.entity);
  if (answer === 'regular') return true;
  if (answer === 'composition' || answer === 'unregistered' || answer === 'not_registered') return false;
  const word = require('./tax-shelf').taxWordOf(x.s && x.s.country);
  throw refuse('Say whether this business is registered for ' + word + ' in Settings, then record this sale. Nothing was posted.');
}

/** the place of supply, ONE reader (buyer-state.placeOfSupplyOf): the owner's word, else the customer's tax number; neither = asked, never the shop's own state */
function placeOf(body, customer) {
  const states = require('./buyer-state'), place = states.placeOfSupplyOf({ given: states.givenPlaceOf(body.place_of_supply), number: customer.gstin });
  if (place) return place;
  if (customer.gstin || String(body.place_of_supply || '').trim()) throw refuse('The place of supply is not a state this country knows (two digits, for example 27). Nothing was posted.');
  throw askQuestion('Which state is this sale to? The customer has no tax number, so say the place of supply (place_of_supply).');
}

/** the rate row of the sale and the place it was taxed under: tax per head through the ONE splitter when the shop collects and the kind has a rate; otherwise all sales, no place (a zero kind, or a shop that is not a regular registrant) → { row, place } */
async function rowOf(x, body, customer, given) {
  const { kind, collects, grossMinor, date } = given;
  if (!collects || !(kind.rate > 0)) return { row: { rate: 0, taxable: periodLib.toRupees(grossMinor, x.cur) }, place: null };
  const place = placeOf(body, customer), shopNumber = (await require('./books-manual-bill-tax').shopTaxFacts(x)).my_gstin;
  return { row: require('./books-bank-return').rowOf(x, { rate: kind.rate, grossMinor, customer, date, place: place.state, shopNumber, sale: null, lineName: 'Sales' }), place };
}

/** the refusals that come before any figure: a supplier, a pack with one tax head (its own proposal path), no client_ref */
function refuseUnfit(x, body, ref) {
  if (body.supplier) throw refuse('Money from a supplier is not a sale. Pick a customer.');
  if ((require('./books').packOf(x.s).taxHeads || []).length < 2) throw refuse('This country books money from a customer through its own sale answer, not this one. Nothing was posted.');
  if (!ref) throw askQuestion('A reference (client_ref) is needed for a sale from a bank line, so a second tap never posts it twice.');
}

/**
 * bankCustomerSale(x, body, helpers) → { ev, meta }: the engine's `sale_bill` paid by bank, for money that came in from a customer with no open invoice.
 *   body { amount (the gross, major units), party_id, sale_kind, into? (the bank, card or UPI account it reached, by mode or ledger code; absent = the main bank), place_of_supply? (required when the customer has no tax number), date?, narration?, client_ref (required) }
 */
async function bankCustomerSale(x, body, helpers) {
  const { own: ownerEvent, narr, sourceRef, modeOf } = helpers, ref = sourceRef('bank_customer_sale', body);
  refuseUnfit(x, body, ref);
  const party = String(body.party_id || body.party || ''), customer = await require('./books-bank-return').customerOf(x, party, WORDS);
  const grossMinor = periodLib.amountOf(body, 'amount', x.cur, { ask: 'How much came in?' }), date = periodLib.dateOf(body, 'date', periodLib.today(x.s));
  const kind = kindRateOf(x, body.sale_kind, date);
  if (!kind) throw refuse(NEEDS_KIND, 'SALE_NEEDS_KIND');
  const collects = await collectsTax(x), { row, place } = await rowOf(x, body, customer, { kind, collects, grossMinor, date });
  const named = (await require('../db').withEntity(x.entity, (handle) => require('./books-store').partyNames(handle, x.entity, [party])))[party];
  const reached = await require('./books-pay-account').bankEndOf(x, body, 'into', modeOf); /* FIN-222: the statement's own account */
  const event = ownerEvent(x, { type: 'sale_bill', party, by_rate: [row], paid: { [reached]: periodLib.toRupees(grossMinor, x.cur) }, date, currency: x.cur, narration: narr(body, 'Sale to ' + (named || 'a customer') + ', paid into the bank'), source_ref: ref });
  if (place) event.place_of_supply = place; /* L1-INV-POS: the place the sale was taxed under is kept with the entry (place-of-supply-tag), so the return can place it */
  const taxed = collects && kind.rate > 0;
  return { ev: Object.assign(event, { owner: false }), meta: { place_of_supply: place || undefined, flag: taxed ? 'The tax is the one the books work out from the gross and the kind you named.' : 'No tax was collected on this sale: it is entered as sales only.' } }; /* a sale takes the Sales series, as the till's own */
}

module.exports = { bankCustomerSale, kindRateOf };
