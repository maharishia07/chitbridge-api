/* ADOPTED from chitbridge-engines v1.157.0 · reg-au-v1014 · sha256 55a5a9f84510379abe48e2c0f32bf89bdbbc29ac308e1d5e5a2eac1fed7e675e — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1014.js — Australia's pack 1.0.14 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-finance (bank-recon rules; the words are cb-country's data)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.14 changes in 1.0.13: bank.charge_classes and bank.suggest (the phrase 'account servicing fee': a bank ACCOUNT fee, input-taxed, no credit, on 6095) and bank.keywords.default.tax_office (the tax office by its full name)
 * CALLED BY reg-au.js (overlay → the 1.0.13 pack); bank-recon.suggest reads bank.keywords, bank-entry.chargeClass and suggestTaxKind read the two tables; no engine names a country
 * FLOW      reg-au.js builds 1.0.13 exactly as written ──▶ overlay(PACK_1_0_13) ──▶ bank words and the two fee tables widened; 1.0.0 to 1.0.13 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.14 (17 Dec 2026, lane au-bank-words-1217): a real ANZ business statement read through the reader proposed 34 of 249 lines; its four "ACCOUNT SERVICING FEE" lines named no rule. WHOLE phrases only, never a bare "fee" or "servicing" (a vehicle servicing fee on a card is not a bank charge).
  /** the words for a payment to the tax office, as the bank prints them besides the bare ATO (the pack already carries ATO, BAS, TAX OFFICE, ACTIVITY STATEMENT) */
  var TAX_OFFICE_ADDED = Object.freeze(['AUSTRALIAN TAXATION OFFICE', 'TAXATION OFFICE']);
  /** the account-fee phrase the two tax-kind tables learn: an account servicing fee is an account fee (input-taxed); the same veto words stay (merchant, terminal, card, gst ...) */
  var PHRASE_ADDED = 'account servicing fee';
  function plus(list, added) {
    return Object.freeze((list || []).concat(added.filter(function (word) { return (list || []).indexOf(word) < 0; })));
  }
  function widenRow(row) {
    return row.id === 'account_fee' ? Object.freeze(Object.assign({}, row, { phrases: plus(row.phrases, [PHRASE_ADDED]) })) : row;
  }
  /** overlay(pack1013) → { bank }: the keywords and the two fee tables widened; every other member of the bank block is the 1.0.13 one */
  function overlay(pack1013) {
    var bank = pack1013.bank,
      words = Object.assign({}, bank.keywords.default, {
        tax_office: plus(bank.keywords.default.tax_office, TAX_OFFICE_ADDED)
      });
    return {
      bank: Object.assign({}, bank, {
        keywords: Object.assign({}, bank.keywords, { default: Object.freeze(words) }),
        suggest: Object.freeze(bank.suggest.map(widenRow)),
        charge_classes: Object.freeze(bank.charge_classes.map(widenRow))
      })
    };
  }
  var EXPORTS = { overlay: overlay, TAX_OFFICE_ADDED: TAX_OFFICE_ADDED, PHRASE_ADDED: PHRASE_ADDED };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1014 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1014 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
