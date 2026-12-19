/* ADOPTED from chitbridge-engines v1.161.0 · reg-au-v1016 · sha256 f301395df23029cbbf35a316aa890887717cf4c2916de9c4056198f6ad70b396 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1016.js — Australia's pack 1.0.16 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-finance (bank line list; the chart is cb-country's data)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the one member AU pack 1.0.16 adds to 1.0.15: expense_classes gains the ledger role `purchases` (5000), so "Purchases" is listed as an answer on the bank line (FW2-01c, 19 Dec 2026)
 * CALLED BY reg-au.js (overlay → the 1.0.15 pack); bank-entry reads expense_classes; BAS G11 reads the EXPENSE_CLASSES_AU const and the role list in reg-au.js, so this row cannot count a purchase twice
 * FLOW      reg-au.js builds 1.0.15 exactly as written ──▶ overlay(PACK_1_0_15) ──▶ expense_classes + purchases; 1.0.0 to 1.0.15 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.16 (19 Dec 2026, lane au-purchases-1219): no statute; the ledger 5000 Purchases already exists in every AU chart, only the bank answer list lacked it. No since_version (every shop already holds the code).
  var PURCHASES = Object.freeze({ role: 'purchases', code: '5000', name: 'Purchases', group: 'purchases' });
  /** overlay(pack1015) → { expense_classes }: the 1.0.15 list plus Purchases */
  function overlay(pack1015) {
    return { expense_classes: pack1015.expense_classes.concat([PURCHASES]) };
  }
  var EXPORTS = { overlay: overlay, PURCHASES: PURCHASES };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1016 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1016 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
