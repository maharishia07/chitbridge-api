/* ADOPTED from chitbridge-engines v1.150.0-au1215test · reg-au-v1010 · sha256 ae37fbe51419df85e49d0fa223c25fb8837a66c4c01fed102d2f6e1bd9bcfd3b — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1010.js — Australia's pack 1.0.10 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.10 adds to 1.0.9 (the 15 Dec 2026 release), each a list of DATED ROWS: returns.overpay (what a payment above the amount owed does: refuse | credit | allow) and returns.closeInOrder (the tax close takes earlier open periods first, each with its own figure)
 * CALLED BY reg-au.js (overlay → the 1.0.9 pack); the api reads both through its one reader of the pack's returns (never a country name). Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58).
 * FLOW      reg-au.js builds the 1.0.9 pack exactly as written ──▶ overlay(PACK_1_0_9) ──▶ returns.overpay 'refuse' · returns.closeInOrder true; 1.0.0 to 1.0.9 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.10 (15 Dec 2026; Athi's yes in PM/ATHI-DECISIONS.md 15 Dec). Flags only: no figure here moves. 'credit' is a legal value of returns.overpay that no pack uses yet (it waits for a home for the credit with the tax office).
  /** the legal values of returns.overpay: refuse (a payment above what the period owes is refused in words) · credit (kept as a credit with the tax office; no pack uses it yet) · allow (only a payment above everything the ledger holds is refused: a slip of the finger). A host reads the key itself; a pack that says nothing reads allow. */
  var OVERPAY = Object.freeze(['refuse', 'credit', 'allow']);
  /**
   * the two members as DATED ROWS (Athi 14 Dec 2026: a new limit or level is a row with from/to, a value, a level and its source, read through ONE reader in the host). from/to null = the whole time (an open start and end);
   * level: overpay 'refuse' = the payment is refused; closeInOrder 'override' = the person confirms the list, then the periods close. Product policy, no statute: the source says so.
   */
  var SOURCE = 'product policy, Athi 15 Dec 2026 (PM/ATHI-DECISIONS.md); no statute behind it';
  var OVERPAY_ROWS = Object.freeze([Object.freeze({ key: 'returns.overpay', from: null, to: null, value: 'refuse', level: 'refuse', source: SOURCE, verified_on: null })]);
  var CLOSE_ROWS = Object.freeze([Object.freeze({ key: 'returns.closeInOrder', from: null, to: null, value: true, level: 'override', source: SOURCE, verified_on: null })]);
  /** overlay(pack109) → { returns }: returns.overpay and returns.closeInOrder added as dated rows, nothing else changes */
  function overlay(pack109) {
    return { returns: Object.freeze(Object.assign({}, pack109.returns, { overpay: OVERPAY_ROWS, closeInOrder: CLOSE_ROWS })) };
  }
  var EXPORTS = { overlay: overlay, OVERPAY: OVERPAY };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1010 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1010 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
