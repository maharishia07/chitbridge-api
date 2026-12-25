/* ADOPTED from chitbridge-engines v1.177.0 · reg-au-v1022 · sha256 7b0ccbadb034d18f701066f8da3fe69a1c8c90425310dc591e8875aaec062990 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1022.js — Australia's pack 1.0.22 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.22 changes in 1.0.21 (24 Dec 2026, lane payg-1224): returns.payg (ONE row from 2026-07-01, the start of FY27, and the sentence an unread W1 / W2 box shows) and
 *           returns.bas reading W1 / W2 for every period that row covers
 * CALLED BY reg-au.js (overlay → the 1.0.21 pack); gst-returns.js fromBas_ reads returns.payg.unread_note; the api reads returns.payg's tag and roles and never names a country
 * FLOW      reg-au.js builds 1.0.21 exactly as written ──▶ overlay(PACK_1_0_21) ──▶ returns.payg (one row) · returns.bas answering W1 / W2 from 1 July 2026; 1.0.0 to 1.0.21 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.22 (24 Dec 2026, the owner's decision in PM/ATHI-DECISIONS.md: the BAS counts wages and PAYG withheld from 1 July 2026, not 1 Oct 2026). The day is OUR start (FY27), not a tax-office date. Pure; no clock.
  /** the first day W1 / W2 are read from, and the same day in the words the empty box shows (tests/au-payg-july-1022.test.js ties the two: move one without the other and it fails) */
  var FROM = '2026-07-01';
  var UNREAD_NOTE = 'worked out here from 1 July 2026; for earlier periods take it from your payroll';
  /** returns.payg of 1.0.22: the tag and the roles are 1.0.7's, unchanged; ONE row from FROM; unread_note is the sentence of a W1 / W2 box in a period before it */
  function paygFrom(previousPayg) {
    return Object.freeze(Object.assign({}, previousPayg, {
      unread_note: UNREAD_NOTE,
      rows: Object.freeze([
        Object.freeze({
          from: FROM,
          to: null,
          basis: 'pay_run',
          cite: 'The first day is the owner\'s decision of 24 Dec 2026 (pay runs entered from the start of the 2026-27 financial year are counted), not a tax-office date. The basis is 1.0.7\'s, unchanged: QuickBooks Online AU help (BAS-W1 on the wage expense line, BAS-W2 on the PAYG liability line, the journal dated to the pay day), read 4 Dec 2026. ATO PAYG withholding labels, the pay-day basis, super outside W1 and salary sacrifice are NOT VERIFIED against the ATO',
          status: 'unconfirmed'
        })
      ])
    }));
  }
  /** the first day of a BAS period id: '2026-Q1' (Jul-Sep 2026) → 2026-07-01 · '2026-07' → 2026-07-01; null when unreadable (the same reading as 1.0.7, whose own copy is not exported and whose file is frozen) */
  function periodStart_(period) {
    var quarter = /^(\d{4})-Q([1-4])$/.exec(String(period)),
      month = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(period));
    if (quarter) return quarter[1] + '-' + ['07', '10', '01', '04'][Number(quarter[2]) - 1] + '-01';
    return month ? month[1] + '-' + month[2] + '-01' : null;
  }
  /** the row in force for a period's first day; null when none covers it */
  function rowFor(payg, period) {
    var day = periodStart_(period),
      found = null;
    payg.rows.forEach(function (row) {
      if (day != null && row.from <= day && (row.to == null || day <= row.to)) found = row;
    });
    return found;
  }
  /**
   * bas() answering W1 / W2 from 1 July 2026. 1.0.7's bas() (shared by every released version, its text frozen) decides from ITS row dated 2026-10-01, so it is not edited: for a period before that day which the new
   * row covers, the SAME chain is asked once more, with the same rows, for a period its own row covers (the shape of reg-au-v1013 inclusiveEveryPeriod), and ONLY W1, W2 and the basis word are taken from that answer
   * (the pay-run tally does not read the period). The per-liability amounts are then made again by the one dueOf (1.0.8). Every other label and figure is the answer for the period asked.
   */
  function overlay(pack1021) {
    var base = pack1021.returns.bas,
      payg = paygFrom(pack1021.returns.payg),
      asked = pack1021.returns.payg.rows[0].from.slice(0, 7); /* '2026-10': a monthly id that 1.0.7 dates to its own first day */
    function basFromJuly(options, rows) {
      var out = base(options, rows),
        row = out.labels && !out.labels.W1 ? rowFor(payg, options && options.period) : null;
      if (!row) return out;
      var again = base(Object.assign({}, options, { period: asked }), rows),
        amountsOwed;
      out.labels.W1 = again.labels.W1;
      out.labels.W2 = again.labels.W2;
      out.payg_basis = row.basis;
      amountsOwed = pack1021.returns.dueOf(out);
      out.payg_payable_minor = amountsOwed.payg;
      out.total_payable_minor = amountsOwed.total;
      return out;
    }
    return { returns: Object.freeze(Object.assign({}, pack1021.returns, { payg: payg, bas: basFromJuly })) };
  }
  var EXPORTS = { overlay: overlay, rowFor: rowFor, FROM: FROM };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1022 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1022 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
