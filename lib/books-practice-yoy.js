'use strict';
/**
 * lib/books-practice-yoy.js — THE PRACTICE ROW'S YEAR ON YEAR: the dates of the two ranges and the figures a client's row carries from them (moved out of lib/books-practice.js, no change of output)
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      yoyDates(today, fyMonth) → [this year's first day, today, the first day a year back, today a year back] · yoyOf(row, base, dates, today) → the year-on-year keys of one practice row (sales_ytd_minor, sales_prev_ytd_minor, sales_yoy_pct, sales_through, sales_yoy_state and the four range dates)
 * CALLED BY lib/books-practice.js (re-exported: tests/practice-health.test.cjs, tests/books-report-period-week.test.cjs and tests/sold-one-rule.test.cjs still ask books-practice)
 * CARD      14-accounting/README
 * FLOW      the statement (books-store.YOY_STATEMENT, the one SOLD rule) is read by books-practice with yoyDates → its row comes back here → yoyOf → the state CODE from practice-health.yoyStateOf, the change from practice-health.changeOf
 * ⚠️ Nothing is recomputed here: the dates come from books-report-period (periodOf year to date, priorOf 'year'), the days between two dates from books-cashflow.day, the figures and the verdict from practice-health.
 */
const health = require('./practice-health');
const cashflow = require('./books-cashflow');

/** the dates of the year-on-year statement for a shop whose financial year starts in month fyMonth: [this year's first day, today, the first day a year back, today a year back] — the ONE date rule (books-report-period: periodOf year to date + priorOf 'year'), no date arithmetic here */
function yoyDates(today, fyMonth) {
  const ReportPeriod = require('./books-report-period'), range = ReportPeriod.periodOf({ preset: 'ytd' }, today, fyMonth), before = ReportPeriod.priorOf(range, 'year');
  return [range.from, range.to, before.from, before.to];
}
/** the dates of both year-on-year ranges as the row carries them (REP-66b), null when no dates were asked for */
const yoySpanOf = (dates) => ({ sales_yoy_from: dates ? dates[0] : null, sales_yoy_to: dates ? dates[1] : null, sales_prev_from: dates ? dates[2] : null, sales_prev_to: dates ? dates[3] : null });
/** the state CODE of this client's year on year (practice-health.yoyStateOf): how stale its last sale is, and how late last year's first sale came */
function yoyStateFor(row, dates, today) {
  return health.yoyStateOf({ now: row.sales_ytd_minor, before: row.sales_prev_ytd_minor, staleDays: row.sales_through && today ? cashflow.day(today) - cashflow.day(row.sales_through) : null, startGapDays: row.sales_first && dates ? cashflow.day(row.sales_first) - cashflow.day(dates[2]) : null });
}
/** FW-09: the day the client's books reach (its newest entry), or null */
const reachOf = (row) => (row ? row.books_through : null) || null;
/** a client's year on year as the page row carries it: nothing when the client holds two currencies. REP-66b: also the dates of both ranges and a `sales_yoy_state` CODE (practice-health.yoyStateOf), so a chart never guesses; a short last year or none carries no change */
function yoyOf(row, base, dates, today) {
  const span = yoySpanOf(dates);
  if (!row || !base || Number(base.currencies) > 1) return Object.assign({ sales_ytd_minor: null, sales_prev_ytd_minor: null, sales_yoy_pct: null, sales_through: null, books_through: reachOf(row), sales_yoy_state: row && base ? 'mixed' : null }, span);
  const state = yoyStateFor(row, dates, today);
  const noChange = state === 'short_last_year' || state === 'no_last_year';
  return Object.assign({ sales_ytd_minor: Number(row.sales_ytd_minor), sales_prev_ytd_minor: Number(row.sales_prev_ytd_minor), sales_yoy_pct: noChange ? null : health.changeOf(row.sales_ytd_minor, row.sales_prev_ytd_minor), sales_through: row.sales_through || null, books_through: reachOf(row), sales_yoy_state: state }, span);
}
module.exports = { yoyDates, yoyOf };
