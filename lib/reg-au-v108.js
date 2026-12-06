/* ADOPTED from chitbridge-engines v1.136.0 · reg-au-v108 · sha256 811c909a58486c47f4bb2d58c07740d368a4b9cb089b1892c87387a01d9ff8cc — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v108.js — Australia's pack 1.0.8 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.8 adds to 1.0.7: the ATO payment also clears PAYG withholding (`remitHeads`, taxLedgers.payg_withholding) and the BAS answer carries what is owed per liability (payg_payable_minor, total_payable_minor)
 * CALLED BY reg-au.js (overlay → the 1.0.7 pack). Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58), as reg-au-v104 to v107 are.
 * FLOW      reg-au.js builds the 1.0.7 pack exactly as written ──▶ overlay(PACK_1_0_7) ──▶ remitHeads + the PAYG ledger on taxLedgers (taxHeads and payHeads stay ['gst']: tax determination and the set-off do not see PAYG) · returns.bas wraps the 1.0.7 bas(): payable_minor stays GST only (1A − 1B), payg_payable_minor = W2 (never negative), total_payable_minor = their sum; 1.0.0 to 1.0.7 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.8 (5 Dec 2026, W-32, Athi M6b). The ATO label numbers (4, 9, W5) are NOT VERIFIED against a primary source (ato.gov.au answered 403), so this uses only W1/W2 and the existing label 9 = 1A − 1B; no ATO citation is written here. Pure; no clock.
  /** the head a BAS payment names for the tax withheld from wages, and the chart role it clears */
  var PAYG_HEAD = 'payg_withholding';
  var PAYG_LEDGER = Object.freeze({ output: 'payg_withholding_payable', input: null, rcm: null });
  /** what one BAS answer owes by liability, in minor units: { gst, payg, total }; GST is the answer's own payable_minor, PAYG is W2 when the period claims it (a refund-side or negative W2 owes nothing) */
  function dueOf(answer) {
    var gst = Number(answer && answer.payable_minor) || 0,
      w2 = answer && answer.labels && answer.labels.W2 ? Number(answer.labels.W2.minor) || 0 : 0,
      payg = w2 > 0 ? w2 : 0;
    return { gst: gst, payg: payg, total: gst + payg };
  }
  /** overlay(pack107) → { remitHeads, taxLedgers, returns }: nothing of 1.0.7 changes except that the BAS answer also says what is owed per liability */
  function overlay(pack107) {
    var base = pack107.returns.bas;
    function basWithDue(options, rows) {
      var out = base(options, rows),
        due = dueOf(out);
      out.payg_payable_minor = due.payg;
      out.total_payable_minor = due.total;
      return out;
    }
    var ledgers = {};
    Object.keys(pack107.taxLedgers).forEach(function (head) {
      ledgers[head] = pack107.taxLedgers[head];
    });
    ledgers[PAYG_HEAD] = PAYG_LEDGER;
    return {
      remitHeads: Object.freeze([PAYG_HEAD]),
      taxLedgers: Object.freeze(ledgers),
      returns: Object.assign({}, pack107.returns, { bas: basWithDue, dueOf: dueOf, totalNote: 'Total to pay = GST + PAYG withheld (W2)' })
    };
  }

  var EXPORTS = { overlay: overlay, dueOf: dueOf, PAYG_HEAD: PAYG_HEAD };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV108 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV108 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
