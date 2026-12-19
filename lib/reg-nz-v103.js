/* ADOPTED from chitbridge-engines v1.160.0 · reg-nz-v103 · sha256 1e7a6023d769451ab4490f02ff8244e520ca01bdf316b236335dda9d505b8db8 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-nz-v103.js — New Zealand's pack 1.0.3 member; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-country (the chart is its data); cb-accounting reads it for the books
 * RISK      money
 * COUNTRY   NZ
 * OWNS      the one member NZ pack 1.0.3 adds to 1.0.2: the ledger role `fx_gain_loss` (4260, other_income), the account posting fx_settlement and fx_revalue post to (W-120, 19 Dec 2026)
 * CALLED BY reg-nz.js (overlay → the 1.0.2 pack); AU, IN and AE already carry the same role and code in their own charts
 * FLOW      reg-nz.js builds 1.0.2 exactly as written ──▶ overlay(PACK_1_0_2) ──▶ ledgers + fx_gain_loss; 1.0.0 to 1.0.2 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note NZ 1.0.3 (19 Dec 2026, lane ae-nz-circle-1219): no tax rule, no GST box reads this ledger; IAS 21 is the NZ basis, as the pack's fx member already says.
  var FX_LEDGER = Object.freeze({ role: 'fx_gain_loss', code: '4260', name: 'Foreign exchange gain or loss', group: 'other_income' });
  /** overlay(pack102) → { version, ledgers, previous }: the 1.0.2 ledgers plus the exchange gain or loss ledger; 1.0.2 joins `previous` */
  function overlay(pack102) {
    return { version: '1.0.3', ledgers: pack102.ledgers.concat([FX_LEDGER]), previous: Object.freeze(pack102.previous.concat([pack102])) };
  }
  var EXPORTS = { overlay: overlay, FX_LEDGER: FX_LEDGER };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegNZV103 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegNZV103 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
