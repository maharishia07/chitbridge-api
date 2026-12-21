// OWNER     cb-people
// RISK      money
// OWNS      isMonthEnd(day) · addMonths(day, n): calendar-month arithmetic with a month end that stays a month end (the pay calendar's one month step)
'use strict';
/**
 * lib/books-months.js — the month step beside addDays/addYears (lib/books-engines.js, which is at its size baseline, so this sits next to it and reads its one date reader).
 * A MONTH-END STAYS MONTH-END (31 Jan → 28/29 Feb → 31 Mar; 31 Mar → 30 Apr), the way Xero and MYOB pay calendars treat "last day of the month"; any other day stays that day, clamped into a shorter month (30 Jan → 28 Feb).
 * Only a date is known, so a 28th paid in February reads as a month end: the caller labels the answer expected.
 * FLOW      a day + n ──▶ readDay (the one date reader) ──▶ month count → year, month ──▶ clamp or month end ──▶ 'YYYY-MM-DD'
 * CALLED BY lib/policy-payroll.js nextPayDate
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
const { ymd: readDay } = require('./books-engines');

/** the day as 'YYYY-MM-DD', or null when it is not a date (fail closed: no made-up day) */
const dayOf = (day) => { const text = readDay(day); return text && /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null; };

/** the days in a calendar month (month 1-12), leap years counted */
const daysIn = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** true when `day` is the last day of its month (28 Feb in a common year, 29 Feb in a leap year, 31 Jan, 30 Apr ...) */
function isMonthEnd(day) {
  const d = dayOf(day);
  return !!d && Number(d.slice(8, 10)) === daysIn(Number(d.slice(0, 4)), Number(d.slice(5, 7)));
}

/** the calendar day n months on, as 'YYYY-MM-DD'; null for a day that is not a date */
function addMonths(day, n) {
  const d = dayOf(day);
  if (!d) return null;
  const monthCount = Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1 + Number(n), year = Math.floor(monthCount / 12), month = (monthCount % 12) + 1, last = daysIn(year, month);
  const dom = isMonthEnd(d) ? last : Math.min(Number(d.slice(8, 10)), last);
  return String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0') + '-' + String(dom).padStart(2, '0');
}

module.exports = { isMonthEnd, addMonths };
