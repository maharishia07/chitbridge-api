'use strict';
/**
 * lib/payroll-calendar.js — the pay calendar read: each pay day between two days, the period it covers, each person's pay on it, and the dates that follow (people; payui-1224, 24 Dec 2026).
 * OWNER     cb-people
 * RISK      money, privacy
 * OWNS      rangeProblem(from, to) · flagsOf(payDays, today) → days no run covers, and runs paid late · read(req, entity, identity, range) → { problem } or { answer }
 * CALLED BY routes/people.js GET /payroll/calendar
 * FLOW      from, to + the shop's pack ──▶ the SAME statement the year to date reads (lib/payroll-ytd linesSql, asked by day) ──▶ per pay day: lines, totals (the year's own totalsOf), super due (lib/super-due dueFor, the engine's superDue), return due (lib/books-cashflow-return returnDueFor) ──▶ flags from the runs' own pay periods
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ NOTHING IS WORKED OUT ABOUT MONEY: every figure is a sum of the minor units the lines hold, added by the statement and the books' one adder. No table is written.
 * ⭐ NO DATE IS TYPED HERE: super dates are the engine's, return dates are the pack's period table, flags come from the periods the runs themselves state. STP has no date in the pack, so none is listed.
 * ⭐ FLAGS ARE JUDGED FROM PAY PERIODS, never from a setting: a run paid a day early or an off-cycle run accuses nobody. Missed = days between or after periods that no run with people lines covers (a totals-only run has none, and the words say so); late = paid after a whole further period had passed.
 */
const { readBatch, withEntity } = require('../db');
const schema = require('./schema');
const yearRead = require('./payroll-ytd');
const superDue = require('./super-due');
const details = require('./pay-details');
const store = require('./pay-calc-store');
const packPin = require('./books-pack-pin');
const returns = require('./books-cashflow-return');
const { addMonths } = require('./books-months');
const { addDays } = require('./books-engines');
const { signMinor } = require('./books-money-ops');
const clock = require('./shop-clock');

const LONGEST_MONTHS = 13;
const READ_PAST_DAYS = 62; /* a run for days inside the range may be paid after it: read on, so those days are not called missed */
const MONTHLY_FROM_DAYS = 28;
const DAY_MS = 86400000;
const BAD_RANGE = { status: 422, code: 'PAY_CALC_INPUT_INVALID' };

/** the two days of a calendar read → null, or the problem to answer with */
function rangeProblem(from, to) {
  const notDays = [['from', from], ['to', to]].filter(([, day]) => !details.isDay(day)).map(([field]) => field);
  if (notDays.length) return refusedRange(notDays, 'Say the first and last day, written like 2026-12-23 (from, to).');
  if (to < from) return refusedRange(['to'], 'The last day is before the first day.');
  if (to >= addMonths(from, LONGEST_MONTHS)) return refusedRange(['to'], 'A calendar reads at most ' + LONGEST_MONTHS + ' months at a time.');
  return null;
}
/** the refusal of a range that reads but cannot be answered: 422 naming every field that is wrong */
function refusedRange(fields, detail) {
  return Object.assign({ detail, errors: fields.map((field) => ({ field, code: 'WRONG_VALUE', detail })) }, BAD_RANGE);
}

const daysBetween = (first, last) => Math.round((Date.parse(last) - Date.parse(first)) / DAY_MS);
/** where the period after this one ends: a month on for a monthly period, else as many days on as this one holds */
function nextEndOf(period) {
  const length = daysBetween(period.from, period.to) + 1;
  return length >= MONTHLY_FROM_DAYS ? addMonths(period.to, 1) : addDays(period.to, length);
}
/** every run's period with its pay day, by the day the period starts */
function periodsOf(payDays) {
  const all = payDays.flatMap((day) => day.periods.map((period) => ({ from: period.from, to: period.to, paid: day.date })));
  return all.sort((first, second) => (first.from + first.to < second.from + second.to ? -1 : 1));
}
/** the days from..to that no run covers, shown on the day they would have been paid: the habit of the run before (payLag days after its period), never past `latest` */
function missedRow(from, to, payLag, latest) {
  const shown = addDays(to, payLag);
  return { kind: 'missed', date: latest && shown > latest ? latest : shown, from, to };
}
/**
 * the flags of a list of pay days (oldest first) → [{ kind: 'missed' | 'late', date, from, to }]
 * missed: days between two periods that no run covers, or the period after the last one once it has ended (and the usual pay lag has passed). late: paid after the NEXT period had already ended.
 */
function flagsOf(payDays, today) {
  const flags = [];
  let covered = null; /* the run whose period reaches furthest so far */
  periodsOf(payDays).forEach((run) => {
    if (covered && run.from > addDays(covered.to, 1)) flags.push(missedRow(addDays(covered.to, 1), addDays(run.from, -1), Math.max(0, daysBetween(covered.to, covered.paid)), run.paid));
    if (run.paid > nextEndOf(run)) flags.push({ kind: 'late', date: run.paid, from: run.from, to: run.to });
    if (!covered || run.to > covered.to) covered = run;
  });
  if (covered) {
    const payLag = Math.max(0, daysBetween(covered.to, covered.paid)), end = nextEndOf(covered);
    if (today > addDays(end, payLag)) flags.push(missedRow(addDays(covered.to, 1), end, payLag, null));
  }
  return flags;
}

/** the rows of the statement grouped by pay day, oldest first → [{ date, periods, lines, totals }] */
function payDaysOf(rows) {
  const days = new Map();
  rows.forEach((row) => {
    const day = days.get(row.day) || days.set(row.day, { date: row.day, periods: new Map(), lines: [] }).get(row.day);
    day.periods.set(row.period_from + row.period_to, { from: row.period_from, to: row.period_to });
    day.lines.push(Object.assign(yearRead.personOf(row), { period_from: row.period_from, period_to: row.period_to }));
  });
  return [...days.values()].map((day) => ({ date: day.date, periods: [...day.periods.values()], lines: day.lines, totals: yearRead.totalsOf(day.lines) }));
}

/** what falls due because of the pay days: super per pay day and the return that holds it, one row per date, oldest first */
function dueDatesOf(pack, held, payDays) {
  const byKey = new Map();
  const addDue = (kind, date, label, payDay) => {
    if (!date) return;
    const key = kind + date;
    (byKey.get(key) || byKey.set(key, { kind, date, label, pay_days: [] }).get(key)).pay_days.push(payDay);
  };
  payDays.forEach((day) => {
    const hasSuper = day.lines.some((line) => signMinor(line.super_minor) === 1);
    const owed = pack.payroll && hasSuper ? superDue.dueFor(pack.payroll, day.date) : null;
    if (owed) addDue('super', owed.due_date, owed.provisional ? 'provisional' : '', day.date);
    const back = returns.returnDueFor(pack, day.date, held);
    addDue('return', back.due_date, back.short, day.date);
  });
  return [...byKey.values()].sort((first, second) => (first.date < second.date ? -1 : 1));
}

/** the shop's held return answers (only a pack that asks for one reads anything) */
async function heldOf(entity, pack) {
  if (!require('./country-asks').asksOf(pack).length) return {};
  return withEntity(entity, (handle) => returns.heldQuery(handle, entity, pack));
}

/** the pay days from the one statement, each person's read logged once */
async function readDays(req, entity, identity, range) {
  const [found] = await readBatch(entity, identity, [{ text: yearRead.linesSql(true), params: [entity, range.from, addDays(range.to, READ_PAST_DAYS)] }]);
  const payDays = payDaysOf(found.rows);
  new Set(payDays.flatMap((day) => day.lines.map((line) => line.employee_id))).forEach((id) => details.logAccess(req, id, 'calendar', yearRead.FIGURES));
  return payDays;
}

/** the whole read (the route has checked the seat, the switch and the range): before b935 → available false; no books → 409 */
async function read(req, entity, identity, range) {
  const empty = { from: range.from, to: range.to, today: null, pay_days: [], due: [], flags: [] };
  if (!(await schema.hasTable('pay_run_line'))) return { answer: Object.assign({ available: false }, empty) };
  const setting = await store.settingOf(entity);
  if (!setting) return { problem: yearRead.NO_RULES };
  const found = await readDays(req, entity, identity, range);
  const pack = packPin.packAt(setting, range.to), today = clock.today(setting);
  const within = (row) => row.date >= range.from && row.date <= range.to;
  const payDays = found.filter(within);
  return { answer: { available: true, from: range.from, to: range.to, today, pay_days: payDays, due: dueDatesOf(pack, await heldOf(entity, pack), payDays), flags: flagsOf(found, today).filter(within) } };
}

module.exports = { rangeProblem, flagsOf, payDaysOf, dueDatesOf, read };
