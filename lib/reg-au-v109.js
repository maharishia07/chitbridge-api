/* ADOPTED from chitbridge-engines v1.143.0 · reg-au-v109 · sha256 a0836955306c65452ecff9e9cb15cbc53527026068da2cdbb7a50a24db11097e — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v109.js — Australia's pack 1.0.9 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rule text: cb-country)
 * RISK      tax
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.9 adds to 1.0.8 (CTRY-149): tax.timing.eligibility (who may choose the GST cash basis: four grounds, two turnover limits, ALL UNCONFIRMED) and returns.basis.eligibility() (a pure ADVISORY that warns, never refuses)
 * CALLED BY reg-au.js (overlay → the 1.0.8 pack). Kept out of reg-au.js so that file does not grow past its size baseline (MNT-58), as reg-au-v104 to v108 are.
 * FLOW      reg-au.js builds the 1.0.8 pack exactly as written ──▶ overlay(PACK_1_0_8) ──▶ tax.timing (cite corrected + eligibility) and returns.basis (the 1.0.6 members + eligibility); 1.0.0 to 1.0.8 stay registered as written (previous)
 *           host hands { ground, turnover: { previous_year_minor, likely_year_minor } } ──▶ eligibility() ──▶ { ok:true, warn:false } | { ok:true, warn:true, code, words }. NO second BAS path: it reads no ledger and moves no figure.
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.9 (10 Dec 2026, CTRY-149; Athi 10 Dec: WARN ONLY, never refuse). The two limits (A$10m aggregated, A$2m non-business) are from GST Act 1999 s 29-40 and ITAA 1997 s 328-110, text read by cb-country on 10 Dec 2026 from the Federal Register of Legislation (PM/country/AU-RULES-UNSURE-2026-11-28.md section 5a); the ATO page was not read (403). Every figure and cite carries the status 'law text read; ATO page unread'. Pure; no clock.
  var LAW_READ = 'law text read; ATO page unread';
  var CITE = 'GST Act 1999 s 29-40 (who may account on a cash basis) and ITAA 1997 s 328-110 (small business entity); text read by cb-country on 10 Dec 2026 (Federal Register of Legislation); ATO page unread';
  var GROUND_SMALL_BUSINESS = 'small_business_entity', GROUND_NO_BUSINESS = 'no_business_under_2m';
  /* over: how the ground's test is failed. SBE is "aggregated turnover LESS than $10m" so the limit itself fails it; (ab) is "NOT OVER $2m" so the limit itself passes. Both read in the Act text by cb-country on 10 Dec 2026: s 328-110(1) "less than $10 million"; s 29-40(1)(ab) "does not exceed" the s 29-40(3) threshold. */
  var GROUNDS = Object.freeze([
    Object.freeze({ id: GROUND_SMALL_BUSINESS, words: 'An entity that carries on a business and whose aggregated turnover (with connected and affiliated entities) is under A$10 million for the previous income year or likely for this one. Our books cannot see the aggregation.', cite: 'GST Act s 29-40(1)(a); ITAA 1997 s 328-110 (' + LAW_READ + ', 10 Dec 2026)', limit_minor: 1000000000, over: 'at_or_above', status: LAW_READ }),
    Object.freeze({ id: GROUND_NO_BUSINESS, words: 'Applies only where no business is carried on, and GST turnover does not exceed A$2 million.', cite: 'GST Act s 29-40(1)(ab) and (3) (' + LAW_READ + ', 10 Dec 2026)', limit_minor: 200000000, over: 'above', status: LAW_READ }),
    Object.freeze({ id: 'receipts_method', words: 'Income tax is worked on a receipts method. Declared by the owner; never checked here.', cite: 'GST Act s 29-40(1)(b) (' + LAW_READ + ', 10 Dec 2026)', limit_minor: null, over: null, status: LAW_READ }),
    Object.freeze({ id: 'commissioner_kind', words: 'An enterprise of a kind the Commissioner has determined. Declared by the owner; never checked here.', cite: 'GST Act s 29-40(1)(c) (' + LAW_READ + ', 10 Dec 2026)', limit_minor: null, over: null, status: LAW_READ })
  ]);
  /** what a screen calls the GST part of the return beside its total (1A less 1B, the form's own box codes): TEXT ONLY, in no figure; the Dashboard tax tile paints it (the api sends it as cash.gst.gst_label) */
  var LINE_LABEL = 'GST 1A − 1B';
  var ELIGIBILITY = Object.freeze({ status: LAW_READ, cite: CITE, grounds: GROUNDS });
  /** the timing cite as 1.0.9 words it: s 29-40 is the CHOICE; when the tax is attributable is s 29-5(2) and s 29-10(2) (read 4 Dec, see returns.basis rules) */
  var TIMING_CITE = 'GST Act 1999 s 29-5(1) (non-cash: attributable on the earlier of invoice or payment); s 29-5(2) and s 29-10(2) (cash: attributable to the period of receipt or payment); s 29-40 (who may CHOOSE the cash basis, see eligibility); ato.gov.au/businesses-and-organisations/gst-excise-and-indirect-taxes/gst/accounting-for-gst-in-your-business/choosing-an-accounting-method';

  function ground_(id) {
    for (var index = 0; index < GROUNDS.length; index++) if (typeof id === 'string' && GROUNDS[index].id === id) return GROUNDS[index];
    return null;
  }
  /** a turnover figure is known only when it is a non-negative whole number of minor units; anything else (null, a string, a negative, a fraction, NaN) is UNKNOWN and never warns */
  function known_(minor) { return typeof minor === 'number' && isFinite(minor) && Math.floor(minor) === minor && minor >= 0 ? minor : null; }
  function over_(ground, minor) { return minor !== null && (ground.over === 'at_or_above' ? minor >= ground.limit_minor : minor > ground.limit_minor); }
  var OK = Object.freeze({ ok: true, warn: false });
  /**
   * eligibility({ ground, turnover: { previous_year_minor, likely_year_minor } }) → { ok:true, warn:false } | { ok:true, warn:true, code:'cash_basis_limit'|'cash_basis_ground_missing', words }. NEVER refuses (ok is always true).
   * A limit ground warns only when BOTH years are known and over the limit: either under, or either unknown, says nothing. receipts_method and commissioner_kind are never warned on. Pure.
   */
  function eligibility(input) {
    var given = input && typeof input === 'object' ? input : {},
      ground = ground_(given.ground);
    if (!ground) return { ok: true, warn: true, code: 'cash_basis_ground_missing', words: 'No cash-basis ground is on file, or it is not one this pack knows. Pick the ground you rely on and ask your accountant.' };
    if (ground.limit_minor === null) return OK;
    var turnover = given.turnover && typeof given.turnover === 'object' ? given.turnover : {},
      previous = known_(turnover.previous_year_minor),
      likely = known_(turnover.likely_year_minor);
    if (over_(ground, previous) && over_(ground, likely)) return { ok: true, warn: true, code: 'cash_basis_limit', words: 'Your recorded sales look over the limit for the ground you chose (' + ground.id + '), for both the previous year and this year. This is a warning, not a refusal: aggregated turnover includes connected entities we cannot see. Ask your accountant.' };
    return OK;
  }
  /** overlay(pack108) → { tax, returns }: tax.timing gains eligibility and a corrected cite (1.0.8 keeps its words in `previous`); returns.basis keeps every 1.0.6 member and adds eligibility; bas() and everything else are 1.0.8's */
  function overlay(pack108) {
    var timing = Object.freeze(Object.assign({}, pack108.tax.timing, { cite: TIMING_CITE, status: 'unconfirmed', eligibility: ELIGIBILITY })),
      basis = Object.freeze(Object.assign({}, pack108.returns.basis, { eligibility: eligibility }));
    return {
      tax: Object.freeze(Object.assign({}, pack108.tax, { timing: timing })),
      returns: Object.assign({}, pack108.returns, { basis: basis, lineLabel: LINE_LABEL })
    };
  }

  var EXPORTS = { overlay: overlay, eligibility: eligibility, ELIGIBILITY: ELIGIBILITY, GROUNDS: GROUNDS };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV109 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV109 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
