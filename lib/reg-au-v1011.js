/* ADOPTED from chitbridge-engines v1.151.0 · reg-au-v1011 · sha256 1621c02be36cea036f8b8eceaf23d28c08bbe1ed4ae8682467262aac18ee3943 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1011.js — Australia's pack 1.0.11 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the one member AU pack 1.0.11 changes from 1.0.10 (15 Dec 2026): moveIn, the Xero / QuickBooks account-type map (display names; Xero Depreciation = expense)
 * CALLED BY reg-au.js (overlay → the 1.0.10 pack)
 * FLOW      reg-au.js builds the 1.0.10 pack exactly as written ──▶ overlay(PACK_1_0_10) ──▶ moveIn from reg-au-movein2; 1.0.0 to 1.0.10 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.11: the map only. No tax figure, rate or rule moves.
  /** overlay(pack1010, map2, movein1) → { moveIn }: the new map (map2 = reg-au-movein2) built on the frozen one (movein1 = reg-au-movein), with the pack's own GST supply kinds handed in; nothing else changes */
  function overlay(pack1010, map2, movein1) {
    return { moveIn: map2.moveIn(movein1.moveIn(pack1010.tax.supplyKinds), pack1010.tax.supplyKinds) };
  }
  var EXPORTS = { overlay: overlay };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1011 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1011 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
