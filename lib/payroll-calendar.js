'use strict';
/**
 * lib/payroll-calendar.js — the pay calendar read: each pay day between two days, the period it covers, each person's pay on it, and the dates that follow (people; payui-1224, 24 Dec 2026).
 * OWNER     cb-people
 * RISK      money, privacy
 * OWNS      rangeProblem(from, to) · expectedFlags(frequency, payDays, today) → missed and late pay days · read(req, entity, identity, range) → { problem } or { answer }
 * CALLED BY routes/people.js GET /payroll/calendar
 * FLOW      from, to + the shop's pack ──▶ the SAME statement the year to date reads (lib/payroll-ytd linesSql, asked by day) ──▶ per pay day: lines, totals (the year's own totalsOf), super due (lib/super-due dueFor, the engine's superDue), return due (lib/books-cashflow-return returnDueFor) ──▶ flags from the shop's pay_frequency (policy-payroll nextPayDate)
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ NOTHING IS WORKED OUT ABOUT MONEY: every figure is a sum of the minor units the lines hold, added by the statement and the books' one adder. No table is written.
 * ⭐ NO DATE IS TYPED HERE: super dates are the engine's, return dates are the pack's period table, expected pay days are the shop's own frequency. STP has no date in the pack, so none is listed.
 * ⭐ A FLAG IS A GUIDE: an extra run between two pay days moves the next expected day, as pay_frequency's own help says.
 */
const { readBatch, withEntity } = require('../db');
const schema = require('./schema');
const ytd = require('./payroll-ytd');
const superDue = require('./super-due');
const details = require('./pay-details');
const policy = require('./policy');
const { nextPayDate } = require('./policy-payroll');
const store = require('./pay-calc-store');
const packPin = require('./books-pack-pin');
const returns = require('./books-cashflow-return');
const { addMonths } = require('./books-months');
const clock = require('./shop-clock');

const LONGEST_MONTHS = 13;
const MOST_FLAGS = 24; /* a shop that stopped paying years ago must not be answered with hundreds of rows */
const BAD_RANGE = { status: 400, code: 'PAY_CALC_INPUT_INVALID' };

/** the two days of a calendar read → null, or the problem to answer with */
function rangeProblem(from, to) {
  if (!details.isDay(from) || !details.isDay(to)) return Object.assign({ detail: 'Say the first and last day, written like 2026-12-23 (from, to).' }, BAD_RANGE);
  if (to < from) return Object.assign({ detail: 'The last day is before the first day.' }, BAD_RANGE);
  if (to > addMonths(from, LONGEST_MONTHS)) return Object.assign({ detail: 'A calendar reads at most ' + LONGEST_MONTHS + ' months at a time.' }, BAD_RANGE);
  return null;
}

/** the missed days from the one after `paidOn` up to but not including `before` */
function missedBetween(frequency, paidOn, before) {
  const out = [];
  for (let day = nextPayDate(frequency, paidOn); day && day < before && out.length < MOST_FLAGS; day = nextPayDate(frequency, day)) out.push(day);
  return out;
}

/** the pay days (oldest first) against the shop's own frequency → [{ kind: 'missed', date } | { kind: 'late', date, expected }] */
function expectedFlags(frequency, payDays, today) {
  const flags = [];
  payDays.forEach((paid, at) => {
    const next = payDays[at + 1] || null, missed = missedBetween(frequency, paid, next || today);
    if (next && missed.length) {
      const expected = missed.pop(); /* the last day expected before the run that was made: the run is that day's, paid late */
      flags.push({ kind: 'late', date: next, expected });
    }
    missed.forEach((date) => flags.push({ kind: 'missed', date }));
  });
  return flags.slice(-MOST_FLAGS);
}

/** the rows of the statement grouped by pay day, oldest first → [{ date, periods, lines, totals }] */
function payDaysOf(rows) {
  const days = new Map();
  rows.forEach((row) => {
    const day = days.get(row.day) || days.set(row.day, { date: row.day, periods: new Map(), lines: [] }).get(row.day);
    day.periods.set(row.period_from + row.period_to, { from: row.period_from, to: row.period_to });
    day.lines.push(Object.assign(ytd.personOf(row), { period_from: row.period_from, period_to: row.period_to }));
  });
  return [...days.values()].map((day) => ({ date: day.date, periods: [...day.periods.values()], lines: day.lines, totals: ytd.totalsOf(day.lines) }));
}

/** what falls due because of the pay days: super per pay day and the return that holds it, one row per date, oldest first */
function dueDatesOf(pack, held, payDays) {
  const byKey = new Map();
  const add = (kind, date, label, payDay) => {
    if (!date) return;
    const key = kind + date;
    (byKey.get(key) || byKey.set(key, { kind, date, label, pay_days: [] }).get(key)).pay_days.push(payDay);
  };
  payDays.forEach((day) => {
    const owed = pack.payroll ? superDue.dueFor(pack.payroll, day.date) : null;
    if (owed) add('super', owed.due_date, owed.provisional ? 'provisional' : '', day.date);
    const back = returns.returnDueFor(pack, day.date, held);
    add('return', back.due_date, back.short, day.date);
  });
  return [...byKey.values()].sort((first, second) => (first.date < second.date ? -1 : 1));
}

/** the shop's held return answers (only a pack that asks for one reads anything) */
async function heldOf(entity, pack) {
  if (!require('./country-asks').asksOf(pack).length) return {};
  return withEntity(entity, (handle) => returns.heldQuery(handle, entity, pack));
}

/** the pay days of the range from the one statement, each person's read logged */
async function readDays(req, entity, identity, range) {
  const [found] = await readBatch(entity, identity, [{ text: ytd.linesSql(true), params: [entity, range.from, range.to] }]);
  const payDays = payDaysOf(found.rows);
  payDays.forEach((day) => day.lines.forEach((line) => details.logAccess(req, line.employee_id, 'calendar', ytd.FIGURES)));
  return payDays;
}

/** the whole read (the route has checked the seat, the switch and the range): before b935 → available false; no books → 409 */
async function read(req, entity, identity, range) {
  const empty = { from: range.from, to: range.to, today: null, frequency: null, pay_days: [], due: [], flags: [] };
  if (!(await schema.hasTable('pay_run_line'))) return { answer: Object.assign({ available: false }, empty) };
  const setting = await store.settingOf(entity);
  if (!setting) return { problem: ytd.NO_RULES };
  const payDays = await readDays(req, entity, identity, range);
  const pack = packPin.packAt(setting, range.to), today = clock.today(setting);
  const frequency = (await policy.get(entity)).pay_frequency;
  const known = frequency && frequency !== 'unset' ? frequency : null;
  const flags = known ? expectedFlags(known, payDays.map((day) => day.date), today < range.to ? today : range.to) : [];
  return { answer: { available: true, from: range.from, to: range.to, today, frequency: known, pay_days: payDays, due: dueDatesOf(pack, await heldOf(entity, pack), payDays), flags } };
}

module.exports = { rangeProblem, expectedFlags, payDaysOf, dueDatesOf, read };
