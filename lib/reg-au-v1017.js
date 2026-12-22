/* ADOPTED from chitbridge-engines v1.167.0 · reg-au-v1017 · sha256 fa3af8fd3d1147ffb76d9029fc6c985565d15660332dfbf76be16cf4f04d79d0 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-v1017.js — Australia's pack 1.0.17 members; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting (rows read by cb-country, AU-PAYROLL-ROWS-VERIFIED.md rows 1, 1a, 1b, 1c, 2, 2b, 3)
 * RISK      money
 * COUNTRY   AU
 * OWNS      the members AU pack 1.0.17 adds to 1.0.16: `payrollWords` (the labels of the pay facts, read by the web) and `payroll` — the PAYG withholding coefficients (Taxation Administration (Withholding Schedules) Instrument 2026, F2026L00716, Schedules 1, 8 and 15), the super rate and the payday-super row, as DATA. Coefficients are integer ten-thousandths (0.1500 = 1500); the only non-minor numbers in the file.
 * CALLED BY reg-au.js (overlay → the 1.0.16 pack); read ONLY by src/reg-au-payg.js. Nothing in the api or the web calls it: the calculation door stays off until the owner turns a pack version on in a shop.
 * FLOW      reg-au.js builds 1.0.16 exactly as written ──▶ overlay(PACK_1_0_16) ──▶ payroll added, scope.partial.payroll added (scope.out.payroll kept); 1.0.0 to 1.0.16 stay registered as written (previous)
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note AU 1.0.17 (22 Dec 2026, PPL-60, lane ppl60-pack-1222). LAW-CHANGE LOG: first payroll rows; Schedules 1, 8, 15 "last updated on 1 July 2026"; instrument version 0 (start 2026-06-12) read as current and latest on api.prod.legislation.gov.au, 22 Dec 2026. Left OUT on purpose (owner decision 22 Dec, rec 7): the 27th fortnight and 53rd week extras, the Medicare levy adjustment, tax offsets, quarterly pays, lump sums, allowances, leave loading.
  /** a bracket is [upTo, a, b]: the first bracket whose upTo is above the whole dollars of the weekly equivalent x applies (null = no limit); y = a x - b, a and b in ten-thousandths */
  /** deepFreeze_(o) → o with every nested object and array frozen */
  function deepFreeze_(o) { Object.keys(o).forEach(function (k) { if (o[k] && typeof o[k] === "object") deepFreeze_(o[k]); }); return Object.freeze(o); }
  var B = function (rows) { return Object.freeze(rows.map(function (r) { return Object.freeze(r); })); };
  var SCALES = Object.freeze({
    1: B([[188, 1500, 1500], [371, 2084, 110185], [515, 1790, 1066], [932, 3227, 741674], [2246, 3200, 716508], [3303, 3900, 2288816], [null, 4700, 4931893]]),
    2: B([[362, 0, 0], [538, 1500, 543462], [673, 2500, 1082135], [721, 1700, 543473], [865, 1790, 608377], [1282, 3227, 1851935], [2596, 3200, 1817319], [3653, 3900, 3634627], [null, 4700, 6557704]]),
    3: B([[2596, 3000, 3000], [3653, 3700, 1817308], [null, 4500, 4740385]]),
    5: B([[362, 0, 0], [721, 1500, 543462], [865, 1590, 608365], [1282, 3027, 1851923], [2596, 3000, 1817308], [3653, 3700, 3634615], [null, 4500, 6557692]]),
    6: B([[362, 0, 0], [721, 1500, 543462], [865, 1590, 608365], [908, 3027, 1851923], [1135, 3527, 2306135], [1282, 3127, 1851923], [2596, 3100, 1817308], [3653, 3800, 3634615], [null, 4600, 6557692]])
  });
  /* Schedule 8, the "with study and training support loans debt" scales: the payee is withheld on ONE of these (the schedule says to set them up as separate scales) */
  var SCALES_LOAN = Object.freeze({
    1: B([[188, 1500, 1500], [371, 2084, 110185], [515, 1790, 1066], [932, 3227, 741674], [987, 3200, 716508], [2144, 4700, 2197124], [2246, 4900, 2626035], [2727, 5600, 4198343], [3303, 4900, 2288816], [null, 5700, 4931893]]),
    2: B([[362, 0, 0], [538, 1500, 543462], [673, 2500, 1082135], [721, 1700, 543473], [865, 1790, 608377], [1282, 3227, 1851935], [1337, 3200, 1817319], [2494, 4700, 3822935], [2596, 4900, 4321846], [3577, 5600, 6139154], [3653, 4900, 3634627], [null, 5700, 6557704]]),
    3: B([[1337, 3000, 3000], [2494, 4500, 2005615], [2596, 4700, 2504527], [3577, 5400, 4321835], [3653, 4700, 1817308], [null, 5500, 4740385]]),
    5: B([[362, 0, 0], [721, 1500, 543462], [865, 1590, 608365], [1282, 3027, 1851923], [1337, 3000, 1817308], [2494, 4500, 3822923], [2596, 4700, 4321835], [3577, 5400, 6139142], [3653, 4700, 3634615], [null, 5500, 6557692]]),
    6: B([[362, 0, 0], [721, 1500, 543462], [865, 1590, 608365], [908, 3027, 1851923], [1135, 3527, 2306135], [1282, 3127, 1851923], [1337, 3100, 1817308], [2494, 4600, 3822923], [2596, 4800, 4321835], [3577, 5500, 6139142], [3653, 4800, 3634615], [null, 5600, 6557692]])
  });
  /* Schedule 8, the component alone (kept for the payslip split): scales 2, 3, 5, 6 read the "claimed" table (tax-free threshold or foreign resident), scale 1 the "none" one */
  var LOAN_COMPONENT = Object.freeze({
    claimed: B([[1337, 0, 0], [2494, 1500, 2005615], [3577, 1700, 2504527], [null, 1000, 0]]),
    none: B([[987, 0, 0], [2144, 1500, 1480615], [2727, 1700, 1909527], [null, 1000, 0]])
  });
  var PAYROLL = Object.freeze({
    source: Object.freeze({ title: 'Taxation Administration (Withholding Schedules) Instrument 2026', instrument: 'F2026L00716', url: 'https://www.legislation.gov.au/F2026L00716/asmade/2026-06-12/text/original/word', version: '0 (start 2026-06-12)', read: '2026-12-14 text; 2026-12-22 version check', status: 'read', fixtures: 'Schedule 1 Sample data (720 values, tests/fixtures/au-payg-sample-2026-27.json); Schedule 8 and 15 worked examples only' }),
    covers_from: '2026-07-01', /* the schedules say "last updated on 1 July 2026" */
    covers_to: '2027-06-30', /* the 2026-27 income year; the reader refuses a pay date outside, never carries these amounts on */
    rounding: 'nearest dollar, 50 cents up, done directly on the integer product (exact; money.roundWhole is a float rounder and is not used); a result below nil is nil',
    periods: Object.freeze(['weekly', 'fortnightly', 'monthly']),
    scales: SCALES,
    scales_loan: SCALES_LOAN,
    loan_component: LOAN_COMPONENT,
    /* Scale 4 (no TFN): cents ignored on the earnings and on the result. HAND-CHECKED, NOT OFFICIAL: the instrument has no sample table for it (hand case 5 only) */
    scale4: Object.freeze({ resident_e4: 4700, foreign_e4: 4500, official_sample: false }),
    /* Schedule 15 Table A for 2026-27: by the total paid to the worker in the income year BEFORE this payment, in cents. Column 2 reads "less than $45,001", column 3 "from $45,001 to $135,000", column 4 "from $135,001 to $190,000", column 5 "more than $190,000" (the instrument leaves A$135,000.01 to .99 unplaced: the reader refuses it) */
    whm: Object.freeze({ bands: Object.freeze([Object.freeze({ lt_minor: 4500100, a_e4: 1500 }), Object.freeze({ from_minor: 4500100, to_minor: 13500000, a_e4: 3000 }), Object.freeze({ from_minor: 13500100, to_minor: 19000000, a_e4: 3700 }), Object.freeze({ over_minor: 19000000, a_e4: 4500, top: true })]), no_tfn_e4: 4500 }),
    /* super: its own dated rows. 12% is read in SGAA 1992 s.17A(2) of the compilation effective 1 July 2026 (the statute's own start date is not verified here); rounded half up to the cent per pay run line (owner decision 22 Dec, B-Q3: an ENGINE decision, no rule found in the Act text) */
    super: Object.freeze({ rate_e4: 1200, from: '2026-07-01', to: null, cite: 'SGAA 1992 s.17A(2), compilation effective 2026-07-01', rounding: 'half up to the cent', maximum_contributions_base: null /* UNVERIFIED, left out */ }),
    payday_super: Object.freeze({ due_business_days: 7, from: '2026-07-01', cite: 'SGAA 1992 s.6(1) "usual period": ending on the seventh business day after the QE day', business_day: 'not a Saturday or Sunday, and not a day that is a public holiday for the whole of any State, the ACT or the NT', holidays_note: 'days = whole-jurisdiction public holidays from the draft rows PACK-ROWS-PAYROLL-AU.json (scope state, not a part-day, dated), 2026-07-01 to 2027-12-31; list_status is the owner brief of 22 Dec (NSW, QLD, WA, SA read 5 Dec 2026; VIC, TAS, ACT, NT UNVERIFIED, pages refused), not the per-row flag of the draft file. part_day_days (Christmas Eve, New Year Eve from 18:00 or 19:00) are NOT skipped: whether a part-day is a holiday "for the whole of" a State is an open reading (cb-country with Athi), the date says so when it touches one', holidays_through: '2027-12-31', holidays_gaps: Object.freeze([Object.freeze({ jurisdiction: 'VIC', what: 'Friday before the AFL Grand Final 2027, date not yet set', from: '2027-09-17', to: '2027-10-08' })]), holidays: deepFreeze_({NSW:{list_status: 'verified',days: ['2026-10-05','2026-12-25','2026-12-26','2026-12-28','2027-01-01','2027-01-26','2027-03-26','2027-03-27','2027-03-28','2027-03-29','2027-04-25','2027-04-26','2027-06-14','2027-10-04','2027-12-25','2027-12-26','2027-12-27','2027-12-28'],part_day_days: []},QLD:{list_status: 'verified',days: ['2026-10-05','2026-12-25','2026-12-26','2026-12-28','2027-01-01','2027-01-26','2027-03-26','2027-03-27','2027-03-28','2027-03-29','2027-04-26','2027-05-03','2027-10-04','2027-12-25','2027-12-26','2027-12-27','2027-12-28'],part_day_days: ['2026-12-24','2027-12-24']},WA:{list_status: 'verified',days: ['2026-09-28','2026-12-25','2026-12-26','2026-12-28','2027-01-01','2027-01-26','2027-03-01','2027-03-26','2027-03-28','2027-03-29','2027-04-25','2027-04-26','2027-06-07','2027-09-27','2027-12-25','2027-12-26','2027-12-27','2027-12-28'],part_day_days: []},SA:{list_status: 'verified',days: ['2026-10-05','2026-12-25','2026-12-26','2026-12-28','2027-01-01','2027-01-26','2027-03-08','2027-03-26','2027-03-27','2027-03-28','2027-03-29','2027-04-25','2027-06-14','2027-10-04','2027-12-25','2027-12-26','2027-12-27','2027-12-28'],part_day_days: ['2026-12-24','2026-12-31','2027-12-24','2027-12-31']},VIC:{list_status: 'unverified',days: ['2026-09-25','2026-11-03','2026-12-25','2026-12-26','2026-12-28','2027-01-01','2027-01-26','2027-03-08','2027-03-26','2027-03-27','2027-03-28','2027-03-29','2027-04-25','2027-06-14','2027-11-02','2027-12-25','2027-12-26','2027-12-27','2027-12-28'],part_day_days: []},TAS:{list_status: 'unverified',days: ['2026-12-25','2026-12-28','2027-01-01','2027-01-26','2027-03-08','2027-03-26','2027-03-29','2027-03-30','2027-04-25','2027-06-14','2027-12-25','2027-12-27','2027-12-28'],part_day_days: []},ACT:{list_status: 'unverified',days: ['2026-10-05','2026-12-25','2026-12-26','2026-12-28','2027-01-01','2027-01-26','2027-03-08','2027-03-26','2027-03-27','2027-03-28','2027-03-29','2027-04-25','2027-04-26','2027-05-31','2027-06-14','2027-10-04','2027-12-25','2027-12-26','2027-12-27','2027-12-28'],part_day_days: []},NT:{list_status: 'unverified',days: ['2026-08-03','2026-12-25','2026-12-26','2026-12-28','2027-01-01','2027-01-26','2027-03-26','2027-03-27','2027-03-28','2027-03-29','2027-04-26','2027-05-03','2027-06-14','2027-08-02','2027-12-25','2027-12-26','2027-12-27','2027-12-28'],part_day_days: ['2026-12-24','2026-12-31','2027-12-24','2027-12-31']}}), due_date_function: true })
  });
  /** payrollWords: the words a person reads for each country pay fact (the keys the api's data/pay-pack-keys.json allows); a page reads them, never a copy. Labels only, no rule. */
  var PAYROLL_WORDS = deepFreeze_({
    facts: {
      tax_free_threshold: 'Claims the tax-free threshold',
      tfn_declaration_held: 'Tax file number declaration held',
      scale: 'Tax scale',
      student_loan: 'Study and training loan',
      whm: 'Working holiday maker',
      fund_abn: 'Fund ABN',
      fund_usi: 'Fund USI',
      offsets_claimed: 'Tax offsets claimed',
      medicare_adjustment: 'Medicare levy adjustment',
      foreign_resident: 'Foreign resident'
    }
  });
  /** overlay(pack1016) → { payroll, scope }: scope.out.payroll is KEPT (the api and web read it to tell a shop payroll is not done in ChitBridge yet, and the door is off); scope.partial.payroll is added beside it, everything else is the 1.0.16 member */
  function overlay(pack1016) {
    var partial = Object.assign({}, pack1016.scope.partial, { payroll: 'PAYG withholding (Schedules 1, 8, 15 for weekly, fortnightly and monthly pays), super 12% and the payday-super row are data here; STP, offsets, Medicare adjustment, extra pay periods, lump sums, allowances, and leave loading are not; the super due date is a function over data but stays PROVISIONAL until the VIC, TAS, ACT and NT holiday lists are verified' });
    return { payroll: PAYROLL, payrollWords: PAYROLL_WORDS, scope: Object.assign({}, pack1016.scope, { partial: partial }) };
  }
  var EXPORTS = { overlay: overlay, PAYROLL: PAYROLL, PAYROLL_WORDS: PAYROLL_WORDS };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUV1017 (loaded before the pack that reads it). */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUV1017 = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
