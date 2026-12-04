/* ADOPTED from chitbridge-engines v1.128.0 · reg-au-v107 · sha256 a282ef70230f9671eca352f9c7765d366280d8ab8a77373d70c8d8f0ea755491 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v107.js — Australia's pack 1.0.7 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.7 adds to 1.0.6: BAS W1 (total salary, wages and other payments) and W2 (amount withheld) read from the lines of a PAY RUN, as a dated row (`returns.payg`)
 * CALLED BY reg-au.js (overlay → the 1.0.6 pack). Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58), as reg-au-v104, v105 and v106 are.
 * FLOW      reg-au.js builds the 1.0.6 pack exactly as written ──▶ overlay(PACK_1_0_6) ──▶ returns.bas wraps the 1.0.6 bas() (the cash-basis rows pass through unchanged): rows tagged `for: 'pay_run'` are taken OUT of the rows (never the wages/PAYG ledgers' own movement) and tallied into W1 / W2; 1.0.0 to 1.0.6 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.7 (4 Dec 2026, REQ-BAS-WAGES-W1-W2, docs PR 327; Athi "follow the leaders"). Pure; no clock. Label 4 and any change to label 9 are NOT here: held for the ATO text.
  /** the tag the host puts on the lines of a pay run (the `for:` precedent of gst_paid) */
  var PAY_RUN_TAG = 'pay_run';
  var LABELS = Object.freeze({ W1: 'Total salary, wages and other payments', W2: 'Amount withheld from payments shown at W1' });
  /**
   * returns.payg: W1 / W2 as DATED rows, read by the period's first day, so a return already shown never changes. W1 = the Dr − Cr on wages and salary of the period's pay-run lines
   * (a reversal's swapped lines net it; superannuation is not W1); W2 = the Cr − Dr on PAYG withholding payable of the same lines (a remittance is not tagged, so never counted).
   */
  var PAYG = Object.freeze({
    tag: PAY_RUN_TAG,
    w1_roles: Object.freeze(['wages', 'salary']),
    w2_roles: Object.freeze(['payg_withholding_payable']),
    rows: Object.freeze([
      Object.freeze({
        from: '2026-10-01',
        to: null,
        basis: 'pay_run',
        cite: 'QuickBooks Online AU help (BAS-W1 on the wage expense line, BAS-W2 on the PAYG liability line, the journal dated to the pay day), read 4 Dec 2026. ATO PAYG withholding labels: NOT VERIFIED (ato.gov.au answered 403); the pay-day basis, super outside W1 and salary sacrifice are NOT VERIFIED against the ATO',
        status: 'unconfirmed'
      })
    ])
  });
  /** the first day of a BAS period id: '2026-Q1' (Jul-Sep 2026) → 2026-07-01 · '2027-Q3' → 2027-01-01 · '2026-07' → 2026-07-01; null when unreadable */
  function periodStart_(period) {
    var q = /^(\d{4})-Q([1-4])$/.exec(String(period)),
      m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(period));
    if (q) return q[1] + '-' + ['07', '10', '01', '04'][Number(q[2]) - 1] + '-01';
    return m ? m[1] + '-' + m[2] + '-01' : null;
  }
  /** the PAYG row in force for a period's first day; null before the first row (no W1 / W2 is claimed) */
  function rowFor(period) {
    var day = periodStart_(period),
      found = null;
    PAYG.rows.forEach(function (row) {
      if (day != null && row.from <= day && (row.to == null || day <= row.to)) found = row;
    });
    return found;
  }
  /** a whole number of minor units, else a refusal in words (money is never a float) */
  function whole_(value, role) {
    var n = Number(value == null || value === '' ? 0 : value);
    if (!Number.isInteger(n)) throw new Error('A pay-run amount on ' + String(role).slice(0, 40) + ' must be a whole number of cents.');
    return n;
  }
  /** split the rows: the pay-run lines → { w1, w2 }, every other row goes on to the 1.0.6 bas() untouched */
  function split_(rows) {
    var rest = [],
      tally = { w1: 0, w2: 0 };
    (rows || []).forEach(function (item) {
      if (!item || item.for !== PAY_RUN_TAG) return rest.push(item);
      var net = whole_(item.dr_minor, item.role) - whole_(item.cr_minor, item.role);
      if (PAYG.w1_roles.indexOf(item.role) >= 0) tally.w1 += net;
      else if (PAYG.w2_roles.indexOf(item.role) >= 0) tally.w2 -= net;
    });
    return { rest: rest, tally: tally };
  }
  /** overlay(pack106) → { returns }: bas() wrapped so the answer also carries W1 / W2; nothing else about it changes (label 9 stays 1A − 1B) */
  function overlay(pack106) {
    var base = pack106.returns.bas;
    function basWithPayg(options, rows) {
      var parts = split_(rows),
        out = base(options, parts.rest),
        row = rowFor(options && options.period);
      if (!row) return out;
      out.labels.W1 = { label: LABELS.W1, minor: parts.tally.w1, roles: PAYG.w1_roles.slice() };
      out.labels.W2 = { label: LABELS.W2, minor: parts.tally.w2, roles: PAYG.w2_roles.slice() };
      out.payg_basis = row.basis;
      return out;
    }
    return { returns: Object.assign({}, pack106.returns, { bas: basWithPayg, payg: PAYG }) };
  }

  var EXPORTS = { overlay: overlay, rowFor: rowFor, PAY_RUN_TAG: PAY_RUN_TAG };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV107 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV107 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
