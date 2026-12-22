/* ADOPTED from chitbridge-engines v1.169.0 · reg-au-v1018 · sha256 7d0ac4d577176e58f5ea7af3b6546d44b7a7a854c40cb2ff4328bac614a988de — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1018.js — Australia's pack 1.0.18 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      the one member AU pack 1.0.18 adds to 1.0.17: the ledger role `deductions_payable` (2440), where the amounts held back from staff pay after tax (union fees, a loan repayment, child support) wait until they are paid on to their owner (PAY-DED-1a)
 * CALLED BY reg-au.js (overlay → the 1.0.17 pack); read by posting-pay-run.js (the pay_run rule) through the pack's accountOf, never by a country name
 * FLOW      reg-au.js builds 1.0.17 exactly as written ──▶ overlay(PACK_1_0_17) ──▶ ledgers + the 2440 row; 1.0.0 to 1.0.17 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.18 (22 Dec 2026, PAY-DED-1a): no statute sets the account; Fair Work Regulations 2009 reg 3.33(1)(c) and 3.46(2) require deductions to be recorded and shown on the pay slip. A deduction is not tax withheld, so it never books to PAYG withholding payable. `since_version` lets the api's additive chart step add the ledger to a shop restamped to 1.0.18 or later.
  var DEDUCTIONS_PAYABLE = Object.freeze({ role: 'deductions_payable', code: '2440', name: 'Staff deductions payable', group: 'current_liabilities', since_version: '1.0.18' });
  /** overlay(pack1017) → { ledgers }: the 1.0.17 ledgers plus Staff deductions payable */
  function overlay(pack1017) {
    return { ledgers: pack1017.ledgers.concat([DEDUCTIONS_PAYABLE]) };
  }
  var EXPORTS = { overlay: overlay, DEDUCTIONS_PAYABLE: DEDUCTIONS_PAYABLE };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1018 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1018 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
