'use strict';
/**
 * lib/buyer-state.js — THE ORDER OF A BUYER'S STATE under a state-split pack (India), one place (ACC-524, critic 11 Dec 2026)
 * OWNER     cb-accounting
 * RISK      money and tax: the buyer's state decides CGST + SGST or IGST
 * OWNS      buyerStateOf({ number, listed, identity }) → the state code or null
 * CALLED BY lib/tax-copy.js counterBuyerOf (the counter's buyer, number only) · lib/books-manual-invoice.js buyerOf (a keyed invoice's buyer)
 * FLOW      the first two digits of the buyer's tax number ──▶ else the state the shop's party list holds ──▶ else the identity row's own ──▶ else null
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⭐ A list state is a two-digit code, one digit ('9' → '09') or the state's name; only a state that exists in profile-map STATE_NAMES counts ('99', 'XX' = none).
 */
const profileMap = require('./profile-map');
const { stateOfGstin } = require('./tax-lines');

/** the party list's saved state as a code of a state that exists, or null */
function listedCode(saved) {
  const text = String(saved == null ? '' : saved).trim();
  const code = /^\d$/.test(text) ? '0' + text : profileMap.stateCodeOfName(text);
  return code && profileMap.STATE_NAMES[code] ? code : null;
}

/** the buyer's state: the number's, else the list's, else the identity row's, else null */
function buyerStateOf({ number, listed, identity }) {
  return stateOfGstin(number) || listedCode(listed) || identity || null;
}

module.exports = { buyerStateOf };
