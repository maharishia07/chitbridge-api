/* ADOPTED from chitbridge-engines v1.176.0 · reg-au-v1019 · sha256 2a96ad040f635f322fec9a937a7cba0f6e0ee253c068f469d2150a199363076e — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1019.js — Australia's pack 1.0.19 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      the one member AU pack 1.0.19 corrects in 1.0.18: `payroll.super`, the super guarantee percentage, now 12% from 2025-07-01 (1.0.17 and 1.0.18 start the 12% row on 2026-07-01)
 * CALLED BY reg-au.js (overlay → the 1.0.18 pack); read by reg-au-payg.js superFor and superDueFor through payroll.super, never by a country name
 * FLOW      reg-au.js builds 1.0.18 exactly as written ──▶ overlay(PACK_1_0_18) ──▶ payroll with the corrected super row; 1.0.0 to 1.0.18 stay registered as written (previous), so a figure lodged on 1.0.17 or 1.0.18 keeps its version
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.19 (23 Dec 2026, au-super12-1223, LAW-CHANGE LOG; owner yes 23 Dec 2026): SGAA 1992 s.19(2) item 13 reads "Year starting on or after 1 July 2025: 12" (legislation.gov.au compilation C2004A04402, read by cb-country 23 Dec 2026). The pack is the ONE home of the super rate; no other file may spell it.
  var SUPER = Object.freeze({ rate_e4: 1200, from: '2025-07-01', to: null, cite: 'SGAA 1992 s.19(2) item 13: "Year starting on or after 1 July 2025: 12" (legislation.gov.au C2004A04402, read by cb-country 2026-12-23)', rounding: 'half up to the cent', maximum_contributions_base: null /* UNVERIFIED, left out */ });
  /** overlay(pack1018) → { payroll }: the 1.0.18 payroll member with the super row starting 2025-07-01; every other row is the 1.0.18 value */
  function overlay(pack1018) {
    return { payroll: Object.freeze(Object.assign({}, pack1018.payroll, { super: SUPER })) };
  }
  var EXPORTS = { overlay: overlay, SUPER: SUPER };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1019 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1019 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
