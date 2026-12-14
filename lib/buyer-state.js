'use strict';
/**
 * lib/buyer-state.js — THE ORDER OF A BUYER'S STATE under a state-split pack (India), one place (ACC-524, critic 11 Dec 2026)
 * OWNER     cb-accounting
 * RISK      money and tax: the buyer's state decides CGST + SGST or IGST
 * OWNS      stateOfGstin(gstin) → the two digits a GSTIN opens with, or null (THE one reader of it) · isStateCode(code) · shopStateOf(number) · givenPlaceOf(sent) · buyerStateOf({ number, listed, identity }) → the state code or null · placeOfSupplyOf({ given, number, listed, identity, shopState }) → { state, source, assumed } | null (money in: the buyer's state, else the shop's, tagged assumed)
 * CALLED BY lib/tax-copy.js counterBuyerOf (the counter's buyer, number only) · lib/books-manual-invoice.js buyerOf (a keyed invoice's buyer) · lib/books-bank-tax.js supplyOf (bank income, no customer) · lib/tax-lines.js (re-exports stateOfGstin for its callers) · lib/profile.js invoiceParty · lib/public-facts.js factsOf
 * FLOW      the first two digits of the buyer's tax number ──▶ else the state the shop's party list holds ──▶ else the identity row's own ──▶ else null
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⭐ A list state is a two-digit code, one digit ('9' → '09') or the state's name; only a state isStateCode knows counts (profile-map STATE_NAMES, and 97 other territory; '25', '28', '99', 'XX' = none).
 */
const profileMap = require('./profile-map');

/** THE reader of a GSTIN's state (STD 2b, 13 Dec 2026): the first two characters when both are digits, else null; a legacy copy lived in tax-lines, profile.invoiceParty and public-facts (profile-map's adopted copy answers the same: tests/state-of-gstin-one-home.test.cjs) */
function stateOfGstin(gstn) {
  const text = String(gstn || '').trim();
  return /^\d{2}/.test(text) ? text.slice(0, 2) : null;
}

/** 97 is the GST portal's 'Other Territory': a number may open with it, but the adopted name list (profile-map STATE_NAMES) does not hold it */
const OTHER_TERRITORY = '97';
/** is this a code a GST number may open with? THE one rule (the sign-up check in lib/profile.js asks it too): the named states and 97. 25 and 28 were retired, 99 is the centre's own: none of them is a state */
function isStateCode(code) {
  return !!code && (!!profileMap.STATE_NAMES[String(code)] || String(code) === OTHER_TERRITORY);
}

/** the party list's saved state as a code of a state that exists, or null */
function listedCode(saved) {
  const text = String(saved == null ? '' : saved).trim();
  if (text === OTHER_TERRITORY || /^other territory$/i.test(text)) return OTHER_TERRITORY;
  const code = /^\d$/.test(text) ? '0' + text : profileMap.stateCodeOfName(text);
  return isStateCode(code) ? code : null;
}

/** the buyer's state: the number's, else the list's, else the identity row's, else null */
function buyerStateOf({ number, listed, identity }) {
  return stateOfGstin(number) || listedCode(listed) || identity || null;
}

/**
 * where a money-in line's supply is, decided ONCE (Athi 13 Dec 2026, Zoho Books and Tally default and never block): a given place stands (source 'given'); else the buyer's state through buyerStateOf (source 'customer');
 * else the SHOP's state, tagged assumed so the web shows it and the owner can change it (source 'shop'); null only when no state is known at all (the line then waits, needs place_of_supply). A state that is not a real state counts as none.
 */
function placeOfSupplyOf({ given, number, listed, identity, shopState }) {
  const real = (code) => (isStateCode(code) ? String(code) : null);
  if (String(given == null ? '' : given).trim()) return real(given) ? { state: real(given), source: 'given', assumed: false } : null; /* a place the caller NAMED that is no real state waits: it is never swapped for the buyer's or the shop's */
  const buyer = real(buyerStateOf({ number, listed, identity }));
  if (buyer) return { state: buyer, source: 'customer', assumed: false };
  if (String(number || '').trim() || String(listed == null ? '' : listed).trim()) return null; /* the customer HAS a number or a state but it names no real state ('99', 'XX'): bad data waits, it is never swapped for the shop's */
  const shop = real(shopState);
  return shop ? { state: shop, source: 'shop', assumed: true } : null;
}

/** the SHOP's own state from its one tax number: a real state's two digits, or null (no number, or a number that names no state): the ONE shopState for placeOfSupplyOf, both money-in doors read it */
function shopStateOf(number) {
  const code = stateOfGstin(number);
  return isStateCode(code) ? code : null;
}

/** the place a POST body names: a bare state code, or { state, source, assumed } from the web (only .state is read: source and assumed are never taken from the client); blank = none named */
function givenPlaceOf(sent) {
  const state = sent && typeof sent === 'object' ? sent.state : sent;
  return String(state == null ? '' : state).trim();
}

module.exports = { stateOfGstin, isStateCode, buyerStateOf, placeOfSupplyOf, shopStateOf, givenPlaceOf };
