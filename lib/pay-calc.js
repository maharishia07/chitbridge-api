'use strict';
// @stage tested
// @stage-note PPL-61 (22 Dec 2026): the door is OFF (flag and pack register row); POST /api/people/pay-calc (part 2) is the only caller. Proven by the stored test; the route by a booked-box run.
/**
 * lib/pay-calc.js — the AU pay calculation door (PPL-61): one pay run's lines + each person's pay details + the pay date → gross · PAYG withheld · super · net, one result shape per line. A preview: nothing is written.
 * OWNER     cb-people
 * RISK      money
 * OWNS      staffRow(result, name) the row the pay_run door reads · doorRefusal(flags, pack) the ONE answer to "may a pay be worked out here" · calcLine(rules, input) one person → the result shape or a refusal · calcRun(rules, lines) the lines and the run totals · RESULT_KEYS
 * CALLED BY routes/people.js POST /pay-calc (through lib/pay-calc-run.js) · tests/pay-calc.test.cjs
 * FLOW      flags + pack ──▶ doorRefusal (OFF by default, two switches) ──▶ per person: ordinary pay (rate by the pay period, rate x hours, or rate x the minutes of approved weeks) ──▶ wages paid ──▶ the engines reader lib/reg-au-payg.js (PAYG, super) ──▶ net ──▶ the result shape
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ NO SECOND CALCULATION: every withheld figure and the super come from lib/reg-au-payg.js (engines v1.165.1) alone; this file only composes the earnings (the engine's operators, lib/money.js) and refuses. A pay the reader
 *   refuses (tax offsets, a Medicare levy adjustment, the 27th fortnight or 53rd week, quarterly, scale 4 with a student loan, a day outside the 2026-27 income year, the working holiday band gap) comes back as that code with its plain reason: never guessed, never defaulted.
 * ⭐ OFF BY DEFAULT, TWO SWITCHES, BOTH NEEDED: the shop's flag pay_calc_door (policy-payroll, default off) and the pack's register row data/pay-door-register.json (draft until the product owner turns it live). Refused first, nothing about a person is read.
 * HOURS FROM ATTENDANCE (b961): a line may name approved weeks (attendance_weeks, read by lib/pay-calc-hours.js): the ordinary pay is rate x the WHOLE MINUTES of all the weeks added first, rounded once; overtime is the approver's TYPED minutes at the shop's typed hourly rate (overtime_rate_minor), never a guessed multiplier or an award rule.
 * Earnings to the cent: a salary is the year's rate over 52, 26 or 12 and an hourly pay is rate x hours, each to the whole cent by the engine's one rounder (half away from zero, 15 significant digits).
 */
const Money = require('./money');
const MoneyOps = require('./books-money-ops');
const payg = require('./reg-au-payg');
const REGISTER = require('../data/pay-door-register.json');
const { payCalcOn } = require('./policy-payroll');
const { stateOpen } = require('./pay-door-posture');

const CURRENCY = REGISTER.currency; /* the reader takes one currency only: held as data beside the register, never typed here */
const PERIODS_A_YEAR = { weekly: 52, fortnightly: 26, monthly: 12 };
const MAX_HOURS = 1000; /* a typing slip, not a pay period */
const HUNDRED = 100;
const MINUTES_AN_HOUR = 60;
const RESULT_KEYS = ['person_id', 'scale', 'earned_minor', 'overtime_minor', 'sacrifice_minor', 'qualifying_minor', 'gross_minor', 'withheld_minor', 'super_minor', 'net_minor', 'split', 'typed_not_checked', 'ordinary_minutes', 'overtime_minutes'];

const refusal = (code, reason) => ({ code, reason });
const refused = (code, reason) => Object.assign(new Error(reason), { refused: true, code });
const audOf = (minor) => Money.makeMinor(minor, CURRENCY);
const wholeOrNull = (value) => (value === undefined || value === null ? 0 : value);
const isWhole = (value) => Number.isSafeInteger(value) && value >= 0;

/** is the AU pay door open for this shop on this pack? → null, or { code, reason } (the flag first, then the pack's register row, then the pack itself) */
function doorRefusal(flags, pack) {
  if (!payCalcOn(flags)) return refusal('PAY_CALC_DOOR_OFF', 'Working out pay is switched off for this shop.');
  const row = pack && REGISTER.packs[String(pack.country || '').toUpperCase()];
  if (!row || !stateOpen(row[pack.version], flags)) return refusal('PAY_CALC_PACK_DRAFT', 'The rules for working out pay in this country pack are still a draft, so pay is not worked out here yet.');
  if (!pack.payroll) return refusal('PAY_CALC_NO_RULES', 'This shop reads its rules at a version that holds no pay rows, so pay is not worked out here.');
  return null;
}

/* the one rounding of the earnings (HAND-FIGURES cases 2 and 3; the product owner to confirm) is MoneyOps.ratioMinor: a ratio of whole numbers to the whole cent, half away from zero, BigInt, no float */

/** hours text as hundredths of an hour: a decimal with at most two places, more than nothing, at most 1000; a float never enters */
function hundredthsOf(hours) {
  const text = typeof hours === 'string' ? hours.trim() : '';
  const match = /^(\d{1,4})(?:\.(\d{1,2}))?$/.exec(text);
  const parts = match && match[1] + (match[2] || '').padEnd(2, '0');
  if (!parts || Number(parts) <= 0 || Number(parts) > MAX_HOURS * HUNDRED) throw refused('PAY_CALC_INPUT_INVALID', 'Hours are written like 72.5: more than nothing, at most ' + MAX_HOURS + ', up to two decimals.');
  return Number(parts);
}

/** the ordinary pay of the period in minor units: a salary is the year's rate over its periods; an hourly pay is the rate x the hours; hours on a salary, or missing on an hourly pay, are refused */
function ordinaryOf(payRow, line) {
  if (line.attendance) return approvedPayOf(payRow, line);
  if (payRow.pay_basis === 'salary') {
    if (line.hours !== undefined) throw refused('PAY_CALC_INPUT_INVALID', 'Hours are not used for a salary.');
    return MoneyOps.ratioMinor(payRow.rate_minor, PERIODS_A_YEAR[payRow.frequency]);
  }
  if (line.hours === undefined) throw refused('PAY_CALC_INPUT_MISSING', 'Hours are needed for hourly pay.');
  return MoneyOps.ratioMinor(BigInt(payRow.rate_minor) * BigInt(hundredthsOf(line.hours)), HUNDRED);
}

/** the ordinary pay of approved weeks (hourly only): the rate x the whole minutes of ALL the weeks added first, rounded once by the one rounder (never week by week) */
function approvedPayOf(payRow, line) {
  if (payRow.pay_basis === 'salary') throw refused('PAY_CALC_INPUT_INVALID', 'Approved hours are for hourly pay; a salary does not use them.');
  return MoneyOps.ratioMinor(BigInt(payRow.rate_minor) * BigInt(line.attendance.ordinary_minutes), MINUTES_AN_HOUR);
}

/** the overtime of a line in minor units: typed (overtime_minor) as ever, or from the approver's typed overtime minutes at the shop's typed hourly overtime rate (never a guessed multiplier); both ways at once are refused */
function overtimeOf(line) {
  const at = line.attendance;
  if (!at) {
    if (line.overtime_rate_minor !== undefined) throw refused('PAY_CALC_INPUT_INVALID', 'An overtime rate goes with approved weeks.');
    return wholeOrNull(line.overtime_minor);
  }
  if (line.overtime_minor !== undefined && at.overtime_minutes > 0) throw refused('PAY_CALC_HOURS_CONFLICT', 'Overtime came from the approved weeks and as an amount; send one.');
  if (!at.overtime_minutes) return wholeOrNull(line.overtime_minor);
  if (!isWhole(line.overtime_rate_minor)) throw refused('PAY_CALC_INPUT_MISSING', 'Say the overtime rate per hour (overtime_rate_minor): the approved weeks hold overtime and a rate is never guessed.');
  return MoneyOps.ratioMinor(BigInt(line.overtime_rate_minor) * BigInt(at.overtime_minutes), MINUTES_AN_HOUR);
}

/** the optional whole-cent inputs of a line (overtime, sacrificed pay), 0 when not sent; a fraction, a negative or text is refused */
function extrasOf(line) {
  const extras = { overtime: overtimeOf(line), sacrifice: wholeOrNull(line.sacrifice_minor) };
  Object.keys(extras).forEach((key) => {
    if (!isWhole(extras[key])) throw refused('PAY_CALC_INPUT_INVALID', 'Overtime and sacrificed pay are whole cents, nil or more.');
  });
  return extras;
}

/** the pay of the period: { earned (ordinary), overtime, sacrifice, paid (wages paid: ordinary + overtime - sacrificed), qualifying (ordinary: the sacrificed amount counts, overtime does not) } in minor units; a bound above which super is not worked out */
function earningsOf(payRow, line) {
  const earned = ordinaryOf(payRow, line),
    extras = extrasOf(line);
  if (extras.sacrifice > earned) throw refused('PAY_CALC_INPUT_INVALID', 'The sacrificed pay is more than the ordinary pay.');
  if (earned > REGISTER.super_refuse_above_minor[payRow.frequency]) throw refused('PAY_CALC_SUPER_BASE', 'This pay is above the bound under which super is worked out here: the maximum contributions base is not in our verified rows, so it is not guessed.');
  const paid = MoneyOps.diffMinor(MoneyOps.addMinor(earned, extras.overtime, CURRENCY), extras.sacrifice, CURRENCY);
  return { earned, overtime: extras.overtime, sacrifice: extras.sacrifice, paid, qualifying: earned };
}

/** the facts the reader asks outright, read from the person's pack facts and the run: absent stays undefined, so the reader refuses it by code */
const factsOf = (pack, run) => ({ offsetsClaimed: pack.offsets_claimed, medicareAdjustment: pack.medicare_adjustment, extraPayPeriod: run.extra_pay_period, studentLoan: pack.student_loan });

const conflict = (what) => refused('PAY_CALC_FACTS_CONFLICT', 'The facts on file disagree (' + what + '). Fix the pay details; it is not guessed which one is right.');

/** the scale the tax-free threshold answer alone points to: 2 claimed, 1 not, null when not answered */
const thresholdScale = (pack) => (pack.tax_free_threshold === undefined ? null : pack.tax_free_threshold ? 2 : 1);

/** scale 1 or 2 against the threshold answer: two answers that disagree are refused, never resolved */
function checkThresholdFact(pack, scale) {
  const pointed = thresholdScale(pack);
  if ((scale === 1 || scale === 2) && pointed !== null && scale !== pointed) throw conflict('the tax-free threshold answer and the scale');
  if (scale === 3 && pack.tax_free_threshold === true) throw conflict('scale 3 has no tax-free threshold');
}

/** scale 3 is the foreign resident's scale and no other scale is: a named scale and the foreign resident answer must agree */
function checkForeignFact(pack, scale) {
  if (scale !== null && (scale === 3) !== (pack.foreign_resident === true)) throw conflict('foreign resident and the scale');
}

/** no declaration held: scale 4, unless the file names another scale (then it is refused) */
function withoutDeclaration(scale) {
  if (scale !== null && scale !== 4) throw conflict('no declaration is held, but scale ' + scale + ' is on file');
  return 4;
}

/** the withholding scale of a person from their facts → 1 to 6. No declaration held = scale 4; otherwise the scale on file, else 3 for a foreign resident, else 2 or 1 from the tax-free threshold answer */
function scaleOf(pack) {
  if (typeof pack.tfn_declaration_held !== 'boolean') throw refused('AU_PAYG_INPUT_MISSING', 'Say whether a tax file number declaration is held for this person.');
  const scale = pack.scale === undefined ? null : Number(pack.scale);
  if (!pack.tfn_declaration_held) return withoutDeclaration(scale);
  if (scale === 4) throw conflict('a declaration is held, but scale 4 is on file');
  checkThresholdFact(pack, scale);
  checkForeignFact(pack, scale);
  const chosen = scale !== null ? scale : pack.foreign_resident === true ? 3 : thresholdScale(pack);
  if (chosen === null) throw refused('AU_PAYG_INPUT_MISSING', 'Say which scale applies, or whether the tax-free threshold is claimed.');
  return chosen;
}

/** one person's PAYG withheld, by the reader that fits the pay: working holiday maker, no declaration (scale 4), or the schedule's scale → { withheld, scale, schedule } */
function withheldOf(rules, payRow, earnings, line) {
  const pack = payRow.pack_json || {};
  if (pack.whm === true) {
    if (pack.scale !== undefined) throw conflict('working holiday maker and a scale');
    return whmOf(rules, pack, earnings, line);
  }
  const scale = scaleOf(pack),
    input = Object.assign({ payDate: rules.payDate, period: payRow.frequency, earnings: audOf(earnings.paid), scale, foreignResident: pack.foreign_resident }, factsOf(pack, rules));
  if (scale === 4) return { withheld: payg.noTfn(rules.payroll, input).withheld, scale, schedule: 'scale_4' };
  const result = payg.withholding(rules.payroll, input);
  return { withheld: result.withheld, scale: result.scale, schedule: input.studentLoan ? 'schedule_8_combined' : 'schedule_1', input };
}

/** a working holiday maker's PAYG (Schedule 15): the shop must be registered for it; what was paid before this pay in the income year is asked, never assumed */
function whmOf(rules, pack, earnings, line) {
  if (pack.student_loan === true) throw refused('AU_PAYG_NOT_COVERED', 'A working holiday maker with a study and training support loan is not in these rows yet; it is not guessed.');
  if (!isWhole(line.paid_before_minor)) throw refused('AU_PAYG_INPUT_MISSING', 'Say what was paid to this person before this pay in the income year (paid_before_minor).');
  const result = payg.workingHoliday(rules.payroll, { payDate: rules.payDate, payment: audOf(earnings.paid), paidBefore: audOf(line.paid_before_minor), tfnGiven: pack.tfn_declaration_held, registeredEmployer: rules.whmRegistered });
  return { withheld: result.withheld, scale: null, schedule: 'schedule_15', typed: ['paid_before_minor'] };
}

/** the payslip split of a combined student loan scale: { tax_minor, student_loan_minor } from the reader's component alone, else null */
function splitOf(rules, withheld) {
  if (!withheld.input || !withheld.input.studentLoan) return null;
  const component = payg.studentLoanComponent(rules.payroll, withheld.input).component.amount_minor;
  return { tax_minor: MoneyOps.diffMinor(withheld.withheld.amount_minor, component, CURRENCY), student_loan_minor: component };
}

/** the person's super in minor units: the reader's 12% of the qualifying earnings, plus any sacrificed pay (paid with the contribution on top) */
function superOf(rules, earnings) {
  const rate = payg.superFor(rules.payroll, { payDate: rules.payDate, qualifyingEarnings: audOf(earnings.qualifying) });
  return MoneyOps.addMinor(rate.super.amount_minor, earnings.sacrifice, CURRENCY);
}

/** the minutes the approved weeks gave, as two answer keys; nothing when the line had no approved weeks (so a pay without them keeps its answer byte for byte) */
const minutesOf = (line) => (line.attendance ? { ordinary_minutes: line.attendance.ordinary_minutes, overtime_minutes: line.attendance.overtime_minutes } : {});

/** one person: the pay row, the line the run gave and the run's rules → the result shape, or throws a refusal with its code (calcLine catches it) */
function resultOf(rules, payRow, line) {
  if (payRow.start_date && rules.payDate < payRow.start_date) throw refused('PAY_CALC_BEFORE_START', 'The pay date is before this person started.');
  if (line.attendance_refusal) throw refused(line.attendance_refusal.code, line.attendance_refusal.reason);
  const earnings = earningsOf(payRow, line),
    withheld = withheldOf(rules, payRow, earnings, line),
    withheldMinor = withheld.withheld.amount_minor;
  return {
    person_id: line.person_id,
    scale: withheld.scale,
    earned_minor: earnings.earned,
    overtime_minor: earnings.overtime,
    sacrifice_minor: earnings.sacrifice,
    qualifying_minor: earnings.qualifying,
    gross_minor: earnings.paid,
    withheld_minor: withheldMinor,
    super_minor: superOf(rules, earnings),
    net_minor: MoneyOps.diffMinor(earnings.paid, withheldMinor, CURRENCY),
    split: splitOf(rules, withheld),
    typed_not_checked: withheld.typed || [],
    ...minutesOf(line)
  };
}

/**
 * calcLine(rules, payRow, line) → the result shape, or { person_id, refused: { code, reason } }. rules = { payroll (the pack's member), payDate, extra_pay_period, whmRegistered }.
 * A person with no pay details is refused PAY_CALC_NO_PAY_DETAILS; a refusal from the reader keeps ITS code and words.
 */
function calcLine(rules, payRow, line) {
  try {
    if (!payRow) throw refused('PAY_CALC_NO_PAY_DETAILS', 'This person has no pay details saved yet.');
    if (payRow.rate_currency && payRow.rate_currency !== CURRENCY) throw refused('PAY_CALC_INPUT_INVALID', 'This person\'s rate is in ' + payRow.rate_currency + ', and pay is worked out in ' + CURRENCY + ' only. A rate is never converted.'); /* CUR-1: the rate carries its own currency */
    return resultOf(rules, payRow, line);
  } catch (error) {
    if (!error.refused) throw error;
    return { person_id: line.person_id, refused: refusal(error.code, error.message) };
  }
}

const TOTAL_KEYS = ['gross_minor', 'withheld_minor', 'super_minor', 'net_minor'];

/** the run totals of the worked lines, split per currency by the books' one adder (totalsByCurrency, never a flat sum): { by_currency: [{ currency, n, gross_minor, withheld_minor, super_minor, net_minor }] }, minor units */
function totalsOf(done) {
  const sums = TOTAL_KEYS.map((key) => MoneyOps.totalsByCurrency(done, (line) => line[key], () => CURRENCY).by_currency);
  return { by_currency: sums[0].map((bucket, at) => Object.assign({ currency: bucket.currency, n: bucket.n }, ...TOTAL_KEYS.map((key, i) => ({ [key]: sums[i][at].minor })))) };
}

/** calcRun(rules, payRows, lines) → { lines, totals }: every line in the order sent, each a result or a refusal; totals ({ by_currency }) only over the lines that were worked out, and null when any line was refused (a half run is never totalled) */
function calcRun(rules, payRows, lines) {
  const out = lines.map((line) => calcLine(rules, payRows.get(line.person_id), line)),
    done = out.filter((line) => !line.refused);
  return { lines: out, totals: done.length === out.length && done.length ? totalsOf(done) : null };
}

/** a worked line as the row POST /events pay_run (lib/pay-run-staff.js personOf) reads: name, employee_id and the three amounts in major units (the books' one converter); nothing is re-computed */
function staffRow(result, name) {
  const major = (minor) => require('./books-cashflow').fromMinor(minor, CURRENCY);
  return { id: result.person_id, name, employee_id: result.person_id, gross: major(result.gross_minor), withheld: major(result.withheld_minor), super: major(result.super_minor) };
}

module.exports = { staffRow, doorRefusal, calcLine, calcRun, hundredthsOf, RESULT_KEYS, PERIODS_A_YEAR, CURRENCY };
