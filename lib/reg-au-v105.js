/* ADOPTED from chitbridge-engines v1.128.0 · reg-au-v105 · sha256 c2e279cec41b0623843d61ba0ed3dfdf5ddc9ee99e146a76c346508ab4da01f8 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v105.js — Australia's pack 1.0.5 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.5 adds to 1.0.4: returns.creditWaits (a GST credit waits for the tax invoice, GST Act 1999 s.29-10(3)), the one claim-period rule (claimIn) and the BAS answer's `credit_waiting`
 * CALLED BY reg-au.js (overlay → the 1.0.5 pack). Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58), as reg-au-v104 is.
 * FLOW      reg-au.js builds the 1.0.4 pack exactly as written ──▶ overlay(PACK_1_0_4) ──▶ returns.bas wraps the 1.0.4 bas() and adds `credit_waiting`; 1.0.0 to 1.0.4 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.5 (4 Dec 2026, DECISIONS "Morning decisions" 4 Dec and "Re-walk decisions" (2) of 3 Dec). Pure; no clock. The host re-tags the waiting entries' GST lines to the waiting role; 1B (gst_paid) then leaves them out by itself.
  var WAITING_ROLE = 'gst_paid_waiting';
  /**
   * returns.creditWaits: the rule as DATA. A purchase over the tax-invoice threshold (tax.taxInvoice, more than A$82.50 incl. GST) with no tax invoice held is not claimed: its GST sits at `waiting_role`
   * until the invoice is held. The credit is claimed in the first period whose return is given while the invoice is held (s.29-10(3)); the 4-year limit (s.93-5) runs from the period it was FIRST attributable
   * (`limit_years`), so the host stores that period with the entry.
   */
  var CREDIT_WAITS = Object.freeze({
    tax_role: 'gst_paid',
    waiting_role: WAITING_ROLE,
    limit_years: 4,
    cite: 'GST Act 1999 s.29-10(3) (no tax invoice held when the return is given: the credit is not attributable to that period but to the first period whose return is given while you hold it); s.93-5(1) (entitlement ceases to the extent the credit has not been taken into account within 4 years after the day the return was required for the period it would be attributable to under s.29-10(1) or (2), not the period the invoice arrives in)',
    status: 's.29-10(3) and s.93-5(1) quoted by cb-country 4 Dec 2026 from the Federal Register of Legislation, Compilation No. 96, C2026C00081; s.93-10 exceptions not read; the ATO pages answered 403 and are not cited; G10 and G11 move WITH the credit (DECISIONS 4 Dec 2026, a recommendation adopted, not verified law)'
  });
  /** a day text 'YYYY-MM-DD' or null */
  function day_(value) {
    var text = String(value == null ? '' : value).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
  }
  /**
   * claimIn({ posting, held, periods }) → the key of the period whose return claims the credit, or null while it waits.
   *   posting  the entry's posting day · held  the day the tax invoice has been held since (null = not held)
   *   periods  the periods still OPEN (not closed; the tax close is the lodgement proxy, nothing stores a lodgement date), each { key, start, end }
   * DECISIONS 4 Dec 2026: the entry's OWN period (the one holding its posting day) when that period is still open (its return not yet given, so the invoice is held when it is given); else the first open period whose last day is on or after the later of posting and held.
   * A claim already stored on a close is the host's to honour first and never reaches this function.
   */
  function claimIn(input) {
    var given = input || {},
      posting = day_(given.posting),
      held = day_(given.held);
    if (!posting || !held) return null;
    var list = (given.periods || []).filter(function (p) { return p && day_(p.start) && day_(p.end); }),
      ownPeriod = list.filter(function (p) { return p.start <= posting && posting <= p.end; })[0];
    if (ownPeriod) return ownPeriod.key;
    var from = posting > held ? posting : held,
      open = list.filter(function (p) { return p.end >= from; });
    open.sort(function (a, b) { return a.end < b.end ? -1 : a.end > b.end ? 1 : 0; });
    return open.length ? open[0].key : null;
  }
  /**
   * lostBy({ first_end, due_after_days? , on }) — the four-year limit as a yes/no: `first_end` is the last day of the period the credit was first attributable to; `due` is that return's due day when the host knows it
   * (input.due), else the pack's own BAS due rule is the host's to hand in. The credit is lost when `on` is more than `limit_years` after `due`.
   */
  function lostBy(input) {
    var given = input || {},
      due = day_(given.due),
      on = day_(given.on);
    if (!due || !on) return false;
    var y = Number(due.slice(0, 4)) + CREDIT_WAITS.limit_years;
    return on > String(y) + due.slice(4);
  }
  /** overlay(pack104) → { returns }: bas() wrapped so the answer also says what waits (a role the host re-tagged), nothing else about it changes */
  function overlay(pack104) {
    var base = pack104.returns.bas;
    function basWithWaiting(options, rows) {
      var out = base(options, rows),
        waiting = 0;
      (rows || []).forEach(function (item) {
        if (item && item.role === WAITING_ROLE) waiting += Number(item.dr_minor || 0) - Number(item.cr_minor || 0);
      });
      out.credit_waiting_minor = Math.max(0, waiting);
      return out;
    }
    return { returns: Object.assign({}, pack104.returns, { bas: basWithWaiting, creditWaits: Object.assign({ claimIn: claimIn, lostBy: lostBy }, CREDIT_WAITS) }) };
  }

  var EXPORTS = { overlay: overlay, claimIn: claimIn, lostBy: lostBy, WAITING_ROLE: WAITING_ROLE };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV105 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV105 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
