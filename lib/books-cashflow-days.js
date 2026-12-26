/**
 * lib/books-cashflow-days.js — the cash view's day arithmetic (split out of lib/books-cashflow.js, no behaviour change).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      dayNumber(dateText) · dayOf(n) · daysBetween(from, to)
 * CALLED BY lib/books-cashflow.js
 * FLOW      a date text <-> a day number, through books-engines.addDays
 * CARD      16-finance/cash-position
 */
'use strict';
const engines = require('./books-engines');

/* ── dates: 'YYYY-MM-DD' ↔ a day number (no clock, no zone) — the receivables engine's own arithmetic, kept to three lines ── */
function dayNumber(dateText) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateText || ''));
  return m ? Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) : null;
}
const dayOf = (n) => engines.addDays('1970-01-01', n); /* a day number → its day, through the one day arithmetic (books-engines.addDays) */

/** whole days from one YYYY-MM-DD day to another; null when either is not a day */
function daysBetween(from, to) {
  const start = dayNumber(from),
    end = dayNumber(to);
  return start === null || end === null ? null : end - start;
}

module.exports = { dayNumber, dayOf, daysBetween };
