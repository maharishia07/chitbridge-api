/* ADOPTED from chitbridge-engines v1.158.0 · reg-au-v1015 · sha256 2fb3025c85800bedffcea3821006c87552d06c0f8924c99840228a56a5bcee9a — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1015.js — Australia's pack 1.0.15 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-finance (bank-recon payee key; the words are cb-country's data)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the one member AU pack 1.0.15 adds to 1.0.14: bank.payeeKey { lead, via, place } (the bank's own lead wording, the payment intermediaries and the place words that bank-recon.keyOf takes off a narration to name the payee)
 * CALLED BY reg-au.js (overlay → the 1.0.14 pack); bank-recon.keyOf reads bank.payeeKey; no engine names a country
 * FLOW      reg-au.js builds 1.0.14 exactly as written ──▶ overlay(PACK_1_0_14) ──▶ bank.payeeKey added; 1.0.0 to 1.0.14 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.15 (18 Dec 2026, lane payee-memory-1218, REQ-BANK-PAYEE-MEMORY B1): bank wording only, no statute; positional lead phrases (taken off at the START of a narration only), intermediaries (taken off only when a word follows) and place words.
  var PAYEE_KEY = Object.freeze({
    lead: Object.freeze(['VISA DEBIT PURCHASE CARD', 'VISA PURCHASE', 'DEBIT CARD PURCHASE', 'ANZ MOBILE BANKING PAYMENT TO', 'ANZ INTERNET BANKING BPAY', 'ANZ INTERNET BANKING PAYMENT TO', 'PAYMENT FROM', 'PAYMENT TO', 'PAYMENT REF', 'TRANSFER FROM', 'TRANSFER TO', 'EFTPOS', 'CARD ENTRY AT']),
    via: Object.freeze(['PAYPAL', 'SQ', 'SUMUP', 'ZLR']),
    place: Object.freeze(['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT', 'AU', 'AUS', 'AUSTRALIA', 'PTY', 'LTD', 'LIMITED'])
  });
  /** overlay(pack1014) → { bank }: every member of the bank block is the 1.0.14 one, plus payeeKey */
  function overlay(pack1014) {
    return { bank: Object.assign({}, pack1014.bank, { payeeKey: PAYEE_KEY }) };
  }
  var EXPORTS = { overlay: overlay, PAYEE_KEY: PAYEE_KEY };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1015 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1015 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
