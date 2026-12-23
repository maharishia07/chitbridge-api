/* ADOPTED from chitbridge-engines v1.166.0 · reg-au-payg · sha256 80b6eed131528a7b704369f76ec65d7e141a3ec7530b7497e4b64536e78ebee2 — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* src/reg-au-payg.js — the pure reader of the AU 1.0.17 `payroll` member; edited ONLY here in chitbridge-engines, every platform adopts a released version (tools/adopt.cjs). */
/*
 * OWNER     cb-accounting
 * RISK      money
 * COUNTRY   AU
 * OWNS      superDue(payroll, input) and superDueFor(payroll, input) (the payday-super due date, PROVISIONAL until all eight holiday lists are verified), withholding(payroll, input), studentLoanComponent(payroll, input), workingHoliday(payroll, input), superFor(payroll, input): PAYG withholding by the instrument's own formulas (y = a x - b) for weekly, fortnightly and monthly pays, the Schedule 8 component, Schedule 15 and the super amount. No clock: the pay date is an argument and is checked against the member's covers_from / covers_to.
 * CALLED BY nothing yet: the calculation door (PPL-61) stays off until the owner turns a pack version on in a shop. Reads only the `payroll` member of reg-au-v1017.js.
 * FLOW      payroll member + { payDate, period, earnings, scale, ... } ──▶ weekly equivalent x (whole dollars + 99 cents) ──▶ bracket ──▶ integer a x - b ──▶ nearest dollar ──▶ back to the pay period ──▶ { withheld, not_covered }
 * CARD      15-tax-and-country-packs/country-packs-jurisdiction
 */
(function (root) {
  'use strict';
  // @stage tested
  // @stage-note PPL-60 (22 Dec 2026). Money in and out is { amount_minor, currency: 'AUD' }, whole cents. Own integer rounder on purpose: a x - b is exact on cents x ten-thousandths, and money.roundWhole is a float rounder. A pay no row covers is REFUSED by code (never guessed): offsets, the Medicare levy adjustment and an extra pay period must be answered false by the caller; missing is refused too.
  var NOT_COVERED = Object.freeze(['tax offsets', 'Medicare levy adjustment', 'the 27th fortnight / 53rd week extra withholding', 'quarterly pays', 'lump sums, allowances and leave loading', 'scale 4 with a student loan']);
  var SCALE_NUMBERS = [1, 2, 3, 5, 6];
  var DATE_RE_ = /^\d{4}-\d{2}-\d{2}$/;
  function refuse_(code, why) {
    var e = new Error(why);
    e.code = code;
    e.refused = true;
    return e;
  }
  /** cents(money) → whole cents of an AUD money value; anything else is refused by code */
  function cents_(m, what) {
    if (!m || typeof m !== 'object' || m.currency !== 'AUD') throw refuse_('AU_PAYG_CURRENCY', what + ' must be an AUD amount: { amount_minor, currency: "AUD" }.');
    if (typeof m.amount_minor !== 'number' || !Number.isSafeInteger(m.amount_minor) || m.amount_minor < 0) throw refuse_('AU_PAYG_AMOUNT', what + ' must be whole cents, nil or more.');
    return m.amount_minor;
  }
  function aud_(minor) {
    return { amount_minor: minor, currency: 'AUD' };
  }
  /** the pay date must sit inside the member's covered income year; outside it there is no schedule to use */
  function checkDate_(payroll, payDate) {
    if (typeof payDate !== 'string' || !DATE_RE_.test(payDate)) throw refuse_('AU_PAYG_INPUT_MISSING', 'The pay date is needed, as YYYY-MM-DD.');
    if (payDate < payroll.covers_from || payDate > payroll.covers_to) throw refuse_('AU_PAYG_NO_SCHEDULE_FOR_DATE', 'These withholding amounts cover pays from ' + payroll.covers_from + ' to ' + payroll.covers_to + '; ' + payDate + ' is outside.');
  }
  /** the three answers a caller must give outright (no default): each true is a pay no row covers */
  function checkCovered_(input) {
    [['offsetsClaimed', 'tax offsets'], ['medicareAdjustment', 'a Medicare levy adjustment'], ['extraPayPeriod', 'the 27th fortnight or 53rd week']].forEach(function (k) {
      if (typeof input[k[0]] !== 'boolean') throw refuse_('AU_PAYG_INPUT_MISSING', 'Say whether the payee has ' + k[1] + ' (' + k[0] + ': true or false).');
      if (input[k[0]]) throw refuse_('AU_PAYG_NOT_COVERED', 'Withholding with ' + k[1] + ' is not in these rows yet; it is not guessed.');
    });
  }
  function checkPeriod_(payroll, period) {
    if (payroll.periods.indexOf(period) < 0) throw refuse_('AU_PAYG_NOT_COVERED', 'Only weekly, fortnightly and monthly pays are covered; "' + period + '" is not.');
  }
  /** weeklyX(period, cents) → the weekly equivalent in cents: whole dollars + 99 cents (instrument, Schedule 1 "Calculating fortnightly or monthly withholding amounts") */
  function weeklyX(period, cents) {
    if (period === 'weekly') return Math.floor(cents / 100) * 100 + 99;
    if (period === 'fortnightly') return Math.floor(cents / 200) * 100 + 99;
    var c = cents % 100 === 33 ? cents + 1 : cents;
    return Math.floor((c * 3) / 1300) * 100 + 99;
  }
  /** back(period, y) → the weekly dollars y as the pay period's dollars: x2 fortnightly, x13/3 nearest dollar (50 cents up) monthly */
  function back_(period, y) {
    if (period === 'weekly') return y;
    return period === 'fortnightly' ? y * 2 : Math.floor((y * 26 + 3) / 6);
  }
  /** bracketY(brackets, xCents) → whole dollars withheld on the weekly equivalent: the bracket by whole dollars of x, y = a x - b exact in millionths of a dollar, nearest dollar half up, never below nil */
  function bracketY(brackets, xCents) {
    var whole = Math.floor(xCents / 100), i = 0;
    while (brackets[i][0] !== null && whole >= brackets[i][0]) i++;
    var millionths = brackets[i][1] * xCents - brackets[i][2] * 100;
    return Math.max(0, Math.floor((millionths + 500000) / 1000000));
  }
  /** scaleOf_(payroll, input) → the brackets for the scale (and the loan flag), or a refusal */
  function scaleOf_(payroll, input) {
    if (SCALE_NUMBERS.indexOf(input.scale) < 0) throw refuse_('AU_PAYG_NOT_COVERED', 'Scale ' + input.scale + ' is not read here (1, 2, 3, 5 and 6 are; 4 is its own call).');
    if (typeof input.studentLoan !== 'boolean') throw refuse_('AU_PAYG_INPUT_MISSING', 'Say whether the payee has a study and training support loan (studentLoan: true or false).');
    return (input.studentLoan ? payroll.scales_loan : payroll.scales)[input.scale];
  }
  /**
   * withholding(payroll, input) → { withheld, scale, not_covered } the tax to withhold from one pay, in the pay period's dollars (whole dollars, as cents).
   * input { payDate, period, earnings (AUD), scale 1|2|3|5|6, studentLoan, offsetsClaimed, medicareAdjustment, extraPayPeriod }; with studentLoan true the instrument's combined scale is used (one scale, one rounding).
   */
  function withholding(payroll, input) {
    checkDate_(payroll, input.payDate);
    checkPeriod_(payroll, input.period);
    checkCovered_(input);
    var cents = cents_(input.earnings, 'The earnings');
    var brackets = scaleOf_(payroll, input);
    var y = back_(input.period, bracketY(brackets, weeklyX(input.period, cents)));
    return { withheld: aud_(y * 100), scale: input.scale, student_loan_in_scale: input.studentLoan, not_covered: NOT_COVERED };
  }
  /** studentLoanComponent(payroll, input) → { component } the Schedule 8 part alone (for a payslip split); input as withholding, no loan flag needed */
  function studentLoanComponent(payroll, input) {
    checkDate_(payroll, input.payDate);
    checkPeriod_(payroll, input.period);
    checkCovered_(input);
    if (SCALE_NUMBERS.indexOf(input.scale) < 0) throw refuse_('AU_PAYG_NOT_COVERED', 'Scale ' + input.scale + ' has no study and training support loan component here.');
    var table = payroll.loan_component[input.scale === 1 ? 'none' : 'claimed'];
    var y = back_(input.period, bracketY(table, weeklyX(input.period, cents_(input.earnings, 'The earnings'))));
    return { component: aud_(y * 100), not_covered: NOT_COVERED };
  }
  /** whmRate_(payroll, paidBeforeCents) → { a_e4, top } the Table A row by what was paid before this payment; the instrument's cent gap is refused */
  function whmRate_(payroll, paid) {
    var b = payroll.whm.bands;
    if (paid < b[0].lt_minor) return b[0];
    if (paid <= b[1].to_minor) return b[1];
    if (paid < b[2].from_minor) throw refuse_('AU_PAYG_WHM_BAND_GAP', 'The instrument does not place payments of A$135,000.01 to A$135,000.99 paid before this one; ask the tax office.');
    return paid <= b[2].to_minor ? b[2] : b[3];
  }
  /**
   * workingHoliday(payroll, input) → { withheld, not_covered } Schedule 15: y = a x, x the payment with cents ignored.
   * input { payDate, payment (AUD), paidBefore (AUD, this income year), tfnGiven, registeredEmployer }; an unregistered employer withholds on scale 3, so it is refused here, never defaulted.
   */
  function workingHoliday(payroll, input) {
    checkDate_(payroll, input.payDate);
    if (input.registeredEmployer !== true) throw refuse_('AU_PAYG_WHM_UNREGISTERED', 'Only an employer registered with the tax office as a working holiday maker employer uses these rates; otherwise use scale 3.');
    if (typeof input.tfnGiven !== 'boolean') throw refuse_('AU_PAYG_INPUT_MISSING', 'Say whether a tax file number was given (tfnGiven: true or false).');
    var x = Math.floor(cents_(input.payment, 'The payment') / 100), paid = cents_(input.paidBefore, 'What was paid before this payment');
    var row = input.tfnGiven ? whmRate_(payroll, paid) : { a_e4: payroll.whm.no_tfn_e4, top: true };
    var product = row.a_e4 * x; /* ten-thousandths of a dollar, exact */
    var dollars = row.top ? Math.floor(product / 10000) : Math.floor((product + 5000) / 10000);
    return { withheld: aud_(dollars * 100), not_covered: NOT_COVERED };
  }
  /** noTfn(payroll, input) → { withheld } Scale 4: cents ignored on the earnings and on the result. HAND-CHECKED, NOT OFFICIAL (no sample table in the instrument) */
  function noTfn(payroll, input) {
    checkDate_(payroll, input.payDate);
    checkPeriod_(payroll, input.period);
    checkCovered_(input);
    if (input.studentLoan === true) throw refuse_('AU_PAYG_NOT_COVERED', 'Scale 4 with a study and training support loan is not in these rows; it is not guessed.');
    if (typeof input.foreignResident !== 'boolean') throw refuse_('AU_PAYG_INPUT_MISSING', 'Say whether the payee is a foreign resident (foreignResident: true or false).');
    var rate = input.foreignResident ? payroll.scale4.foreign_e4 : payroll.scale4.resident_e4;
    var whole = Math.floor(cents_(input.earnings, 'The earnings') / 100);
    return { withheld: aud_(Math.floor((whole * rate) / 10000) * 100), official_sample: false, not_covered: NOT_COVERED };
  }
  /** superFor(payroll, input) → { super } 12% of the qualifying earnings, half up to the cent (an engine decision recorded in the member); input { payDate, qualifyingEarnings (AUD) } */
  function superFor(payroll, input) {
    if (typeof input.payDate !== 'string' || !DATE_RE_.test(input.payDate)) throw refuse_('AU_PAYG_INPUT_MISSING', 'The pay date is needed, as YYYY-MM-DD.');
    if (input.payDate < payroll.super.from) throw refuse_('AU_PAYG_NO_SCHEDULE_FOR_DATE', 'The super rate read here starts ' + payroll.super.from + '.');
    var q = cents_(input.qualifyingEarnings, 'The qualifying earnings');
    return { super: aud_(Math.floor((q * payroll.super.rate_e4 + 5000) / 10000)) };
  }
  /** isoOf_(ms) → YYYY-MM-DD of a UTC day number; msOf_(iso) → UTC ms of a real calendar date, or null (a date like 2026-02-30 is not real) */
  function isoOf_(ms) { return new Date(ms).toISOString().slice(0, 10); }
  function msOf_(iso) {
    var ms = Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
    return isoOf_(ms) === iso ? ms : null;
  }
  /** qeMs_(payroll, qeDate) → UTC ms of the QE day; a bad or pre-rule date is refused by code */
  function qeMs_(payroll, qeDate) {
    var ms = typeof qeDate === 'string' && DATE_RE_.test(qeDate) ? msOf_(qeDate) : null;
    if (ms === null) throw refuse_('AU_PAYG_INPUT_MISSING', 'The QE day (pay day) is needed, as a real date YYYY-MM-DD.');
    if (qeDate < payroll.payday_super.from) throw refuse_('AU_PAYG_NO_SCHEDULE_FOR_DATE', 'Payday super is read here from ' + payroll.payday_super.from + '.');
    return ms;
  }
  /** holidayIn_(lists, iso) → the jurisdictions for which iso is a whole-jurisdiction public holiday */
  function holidayIn_(lists, iso) {
    return Object.keys(lists).filter(function (j) { return lists[j].days.indexOf(iso) >= 0; });
  }
  /** reasonsFor_(ps, visited) → why the date is PROVISIONAL (empty = every list verified and the walk stayed inside them); `visited` = the days the walk counted or skipped */
  function reasonsFor_(ps, visited) {
    var out = [], lists = ps.holidays, last = visited[visited.length - 1];
    var open = Object.keys(lists).filter(function (j) { return lists[j].list_status !== 'verified'; });
    if (open.length) out.push({ code: 'HOLIDAY_LIST_UNVERIFIED', words: 'The public holiday list for ' + open.join(', ') + ' is not verified yet; a holiday missing there would move this date later.' });
    if (last > ps.holidays_through) out.push({ code: 'HOLIDAY_LIST_ENDS', words: 'The holiday lists end ' + ps.holidays_through + '; days after it are counted as ordinary days.' });
    var part = visited.filter(function (d) { return Object.keys(lists).some(function (j) { return lists[j].part_day_days.indexOf(d) >= 0; }); });
    if (part.length) out.push({ code: 'PART_DAY_ASSUMED', words: 'Counted as a business day although a State has a part-day holiday on ' + part.join(', ') + ' (read as not "the whole of" the State; open question for the owner).' });
    ps.holidays_gaps.forEach(function (g) {
      if (visited[0] <= g.to && last >= g.from) out.push({ code: 'HOLIDAY_GAP', words: g.jurisdiction + ': ' + g.what + '.' });
    });
    return out;
  }
  /** walkDays_(ps, ms, lists) → { visited, skipped }: the 7 business days after ms, counting only the given holiday lists; `visited` ends on the due date */
  function walkDays_(ps, ms, lists) {
    var counted = 0, visited = [], skipped = [];
    while (counted < ps.due_business_days) {
      ms += 86400000;
      var iso = isoOf_(ms), dow = new Date(ms).getUTCDay();
      if (dow === 0 || dow === 6) continue;
      var hit = holidayIn_(lists, iso);
      visited.push(iso);
      if (hit.length) skipped.push({ date: iso, jurisdictions: hit }); else counted++;
    }
    return { visited: visited, skipped: skipped };
  }
  /** listsWhere_(lists, wantVerified) → the lists whose status is verified (or not) */
  function listsWhere_(lists, wantVerified) {
    var out = {};
    Object.keys(lists).forEach(function (j) { if ((lists[j].list_status === 'verified') === wantVerified) out[j] = lists[j]; });
    return out;
  }
  /** unverifiedSkips_(skipped, lists) → one reason per skipped day that ONLY an unverified list names (no verified list has it): if it is not a whole-jurisdiction holiday the true date is EARLIER */
  function unverifiedSkips_(skipped, lists) {
    var verified = listsWhere_(lists, true);
    return skipped.filter(function (k) { return holidayIn_(verified, k.date).length === 0; }).map(function (k) {
      return { code: 'UNVERIFIED_HOLIDAY_SKIPPED', date: k.date, jurisdictions: k.jurisdictions, words: k.date + ' was skipped only because the unverified list for ' + k.jurisdictions.join(', ') + ' names it; if it is not a whole-jurisdiction holiday the true date is earlier. Pay by earliest_safe_date.' };
    });
  }
  /**
   * superDue(payroll, { qeDate }) → { qe_day, due_date, earliest_safe_date, business_days, provisional, could_only_move_later, provisional_reasons, skipped }
   * The 7th business day after the QE day (SGAA 1992 s.6(1)): a business day is not a Saturday or Sunday and not a day that is a public holiday for the whole of any State, the ACT or the NT. No clock; integer UTC day arithmetic.
   * due_date counts every list held; earliest_safe_date counts the VERIFIED lists only, so a payer who pays by it is never late (pay early, never late). provisional is true unless all eight lists are verified.
   * could_only_move_later is true only when no day was skipped purely on an unverified list (a missing holiday then can only make the date too early); with such a skip the date may be too LATE, so it is false.
   */
  function superDue(payroll, input) {
    var ps = payroll.payday_super, ms = qeMs_(payroll, input.qeDate);
    var full = walkDays_(ps, ms, ps.holidays), safe = walkDays_(ps, ms, listsWhere_(ps.holidays, true));
    var reasons = reasonsFor_(ps, full.visited).concat(unverifiedSkips_(full.skipped, ps.holidays));
    var late = unverifiedSkips_(full.skipped, ps.holidays).length > 0;
    return { qe_day: input.qeDate, due_date: full.visited[full.visited.length - 1], earliest_safe_date: safe.visited[safe.visited.length - 1], business_days: ps.due_business_days, provisional: reasons.length > 0, could_only_move_later: reasons.length > 0 && !late, provisional_reasons: reasons, skipped: full.skipped };
  }
  /**
   * superDueFor(payroll, { payDate, qualifyingEarnings }) → superDue's answer plus { super }: ONE pay line's super (12% half up to the cent, via superFor) and the date it is due (QE day = pay day).
   * Rounding is per pay line (per employee per QE day); a run's total is the SUM of its lines, never 12% of the run (the two can differ by cents).
   */
  function superDueFor(payroll, input) {
    return Object.assign({ super: superFor(payroll, input).super }, superDue(payroll, { qeDate: input.payDate }));
  }
  var EXPORTS = { withholding: withholding, studentLoanComponent: studentLoanComponent, workingHoliday: workingHoliday, noTfn: noTfn, superFor: superFor, superDue: superDue, superDueFor: superDueFor, weeklyX: weeklyX, bracketY: bracketY, NOT_COVERED: NOT_COVERED };
  /* ⭐ ONE FILE, EVERY HOST: node takes module.exports; a page takes window.CBRegAUPayg. */
  if (typeof module !== 'undefined' && module.exports) module.exports = EXPORTS;
  if (root && typeof root.window !== 'undefined') root.window.CBRegAUPayg = EXPORTS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
