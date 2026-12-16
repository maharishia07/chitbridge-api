/* ADOPTED from chitbridge-engines v1.152.0 · reg-in-filing · sha256 2b151906b44ff62a22b9efa8e47a644782cd73ad1afe24ad3fb7a5f94a55f288 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-in-filing.js — India's GST filing-period choices and the quarterly turnover limit as a dated row (pack 1.1.4)
 * Edited ONLY in chitbridge-engines/src/reg-in-filing.js; every platform adopts a released version of it.
 * OWNER     cb-accounting
 * OWNS      India's GST filing-period facts for the regulation pack (IN 1.1.4, 14 Dec 2026): the CHOICE the owner is asked (monthly or quarterly), the kinds of shop it is not asked of (composition), and the quarterly turnover limit as a DATED ROW. Data only.
 * CALLED BY reg-in.js (pack 1.1.4: `returns.periodChoices` · `returns.periodNotAskedFor` · `returns.periodLimits`); the api's lib/country-asks.js periodAsk reads `returns.periodChoices` (the same key AU, NZ and AE use: no second reader); tax-packs.rowAsOf reads the limit rows (the ONE dated-row reader).
 * FLOW      reg-in.js requires this file ──▶ next(PACK 1.1.3) ──▶ the 1.1.4 members; 1.1.3 stays as written in `previous`.
 * RISK      tax: the question a shop is asked and the limit it is told. No figure of any period moves.
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note IN-new-5 / DATED-RULES-REQUIREMENT-2026-12-14: the filing period is ASKED, never assumed; the limit is a dated parameter with its source, not code.
  /**
   * MONTHLY is the legal default (CGST Act s.39(1): a return "for every calendar month"); QUARTERLY is the choice of a registered person with aggregate turnover up to Rs 5 crore in the PRECEDING financial year who has opted
   * (s.39(1) proviso; Rule 61A, Notification 82/2020-CT; Notification 84/2020-CT, from 1 Jan 2021). The pack asks; it never fills monthly in for a shop that did not answer (`periodDefault.asked`).
   * A COMPOSITION taxpayer is apart from this choice (a yearly return, GSTR-4: CGST Act s.39(2); a quarterly statement, CMP-08: Rule 62(1)), so `periodNotAskedFor` names it: the reader that knows the shop's registration kind skips the question for these kinds.
   * NOT stated here: the opt-in / opt-out windows (Rule 61A(1): Apr-Jun 1 Feb to 30 Apr; Jul-Sep 1 May to 31 Jul; Oct-Dec 1 Aug to 31 Oct; Jan-Mar 1 Nov to 31 Jan) and the rule that a change holds from a QUARTER's first month: nothing reads them now; they belong to IN-PERIOD-1 (the choice gets a valid-from month at a quarter start).
   * The limit INFORMS (level 'warn'): the pack holds no PAN-wide turnover, so nothing is refused by it. verified_on is EMPTY: the row needs a person's check of the official text (the Rules were read as on 1 Jan 2022; a later change to rules 59, 61, 61A or the limit is neither confirmed nor ruled out; Notification 05/2026-CT of 26 Oct 2026 was read and does not touch them).
   * No `id`, no `periods`, no `short` here on purpose: country.returnInfo, gst-returns.periodsFor / returnFor and the api's tax close all read `returns.id` / `returns.periods`, so India still builds no return from the books, as before. `frequencies` is listed because the choices use it (tests/period-choices.test.js); country.returnInfo and filingOf_ read it only behind `returns.id`, so they still answer null for India.
   */
  var SOURCE = Object.freeze({
    title: 'CGST Notification 84/2020-Central Tax (10 Nov 2020): quarterly return for a registered person with aggregate turnover up to five crore rupees in the preceding financial year who has opted; Rule 61A (Notification 82/2020-CT)',
    url: 'https://gstcouncil.gov.in/sites/default/files/2024-05/notfctn-84-central-tax-english-2020.pdf',
    notification: '84/2020-Central Tax',
    date: '2020-11-10',
    primary: true
  });
  var RETURNS = Object.freeze({
    frequencies: Object.freeze(['monthly', 'quarterly']) /* the frequencies the choices below use (W-43: a pack that states periodChoices lists them); read only behind `returns.id`, which India does not have */,
    periodChoices: Object.freeze([
      Object.freeze({ value: 'monthly', label: 'Every month', frequency: 'monthly' }),
      Object.freeze({ value: 'quarterly', label: 'Every three months (quarterly)', frequency: 'quarterly' })
    ]),
    periodDefault: Object.freeze({ value: 'monthly', cite: 'CGST Act s.39(1): a return for every calendar month', asked: true }),
    periodNotAskedFor: Object.freeze(['composition']),
    periodLimits: Object.freeze([
      Object.freeze({
        key: 'in.filing.quarterly_turnover',
        from: '2021-01-01',
        to: null,
        value: 5000000000,
        unit: 'minor',
        currency: 'INR',
        compare: 'at_or_below',
        basis: 'turnover_preceding_year',
        basis_words: 'aggregate turnover of the PRECEDING financial year, all India, for all registrations on the same PAN; reverse-charge inward supplies and taxes are left out (CGST Act s.2(6))',
        applies_to: Object.freeze({ registration: 'regular', choice: 'quarterly' }),
        level: 'warn',
        cite: 'Rs 5 crore in the preceding financial year; above it the person files monthly from the first month of the next quarter (Notification 84/2020-CT para 2; Rule 61A(2))',
        source: SOURCE,
        verified_on: ''
      })
    ])
  });
  /** next(base) → the members pack 1.1.4 adds to the pack `base` (1.1.3): the version, the returns and `previous` with `base` kept as written */
  function next(base) {
    return { version: '1.1.4', returns: RETURNS, previous: Object.freeze((base.previous || []).concat([base])) };
  }
  var EXPORTS = { next: next, RETURNS: RETURNS };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegINFiling (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegINFiling = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
