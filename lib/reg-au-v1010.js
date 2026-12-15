/* ADOPTED from chitbridge-engines v1.150.0-au1215test · reg-au-v1010 · sha256 6fad5d2ee27f96bede4b69e3858992f39fc59d31b4d385633f37ef1c21810de6 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1010.js — Australia's pack 1.0.10 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.10 adds to 1.0.9 (the 15 Dec 2026 release): returns.overpay (what a payment above the amount owed does: refuse | credit | allow) and returns.closeInOrder (the tax close takes earlier open periods first, each with its own figure)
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
  /** overlay(pack109) → { returns }: returns.overpay 'refuse' and returns.closeInOrder true added, nothing else changes */
  function overlay(pack109) {
    return { returns: Object.freeze(Object.assign({}, pack109.returns, { overpay: 'refuse', closeInOrder: true })) };
  }
  var EXPORTS = { overlay: overlay, OVERPAY: OVERPAY };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1010 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1010 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
