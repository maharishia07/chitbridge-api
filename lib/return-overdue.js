'use strict';
/**
 * lib/return-overdue.js — YE-F-07: WHICH RETURN IS OVERDUE, one rule for the owner's To do, the BAS list and the firm's row.
 * OWNER     cb-accounting
 * OWNS      overdueReturns · dueNext (W-14: the return due next, not overdue) · asksReturns · isOverdue · closedByMonths · beforeBooks · daysBetween (the pack's return periods that are past due and not closed in the books)
 * CARD      14-accounting/gst-returns
 * RISK      money
 * CALLED BY lib/books-practice.js (basOf, the firm's row) · lib/books-todo.js (the owner's To do, and through it Home) · lib/books-year-past.js withStates (GET /returns periods[].overdue)
 * FLOW      the pack's own return periods (gst-returns.periodsFor: label, start, end, DUE) → keep those that have ended, whose due day is before today and that the books do not hold closed → oldest first.
 * ⭐ OVERDUE = the pack's due day has passed AND the period is not closed in the books (closed by its tax close, its locked months, or its year close — books-period.taxPeriodState's own
 *   meaning). ChitBridge never lodges and records no lodgement date, so the words say "not closed in the books", never "not lodged". Only a pack whose return is a read of the books (BAS) is asked.
 * Nothing is computed here that an engine owns: the due days are the pack's; this module only compares ISO days.
 */
const ENGINES = require('./books-engines');

/** the whole days from `from` to `to` (ISO 'YYYY-MM-DD'), by the shop-calendar day number the cashflow uses */
const daysBetween = (from, to) => require('./books-cashflow').day(to) - require('./books-cashflow').day(from);

/** the packs whose return is a read of the books (BAS): the ONE test for the overdue row and the due-next row (W-14), so a pack never gets one without the other */
const asksReturns = (pack) => !!pack && !!pack.returns && pack.returns.id === 'BAS';

/** THE overdue test of one return period (cold walk 29 Nov, finding 2: the owner's To do, Home, GET /returns and the firm's row all ask THIS): ended, its due day passed, and the books do not hold it closed */
const isOverdue = (item, closed, today, booksStartDay) => !closed && !!item && item.end < today && !!item.due && item.due < today && !beforeBooks(item, booksStartDay);

/**
 * overdueReturns(pack, today, fiscalYears, closedOf, booksStartDay, frequency) → (frequency: the owner's held 'monthly', else quarterly) [{ form, period, label, start, end, due, days_late }] oldest first; [] for a pack with no read-of-the-books return.
 * `closedOf(period)` says whether the books hold that period closed (the caller reads it: the owner's To do from the return states, the firm's row from the month locks).
 */
function overdueReturns(pack, today, fiscalYears, closedOf, booksStartDay, frequency) {
  if (!asksReturns(pack)) return [];
  const years = Array.from(new Set((fiscalYears || []).concat(ENGINES.packs().fiscalYearOf(today, pack)).filter(Boolean))).sort();
  const out = [];
  for (const fy of years) overdueOfYear(pack, fy, today, closedOf, out, { booksStartDay, frequency: frequency === 'monthly' ? 'monthly' : 'quarterly' }); /* NW-12: the held frequency, read as the BAS page reads it (books-period returnPeriods) */
  return out.sort((first, second) => (first.due < second.due ? -1 : first.due > second.due ? 1 : 0));
}

/** adds to `out` the periods of one fiscal year that ended, are past their due day and are not closed in the books */
function overdueOfYear(pack, fy, today, closedOf, out, { booksStartDay, frequency }) {
  const table = require('./books-period').periodsOfYear(pack, fy, frequency); /* FIN-174: the one period table */
  if (!table.ok) return;
  for (const item of table.periods) {
    if (isOverdue(item, closedOf(item), today, booksStartDay)) out.push({ form: table.form, period: item.period, label: item.label, start: item.start, end: item.end, due: item.due, days_late: daysBetween(item.due, today) });
  }
}

/** a period wholly before the books start (lib/books-start: the earlier of the switch-on day and the first month holding an entry) is not owed; no start known = none is before (1138 · PATTERN-A: the same meaning closedByMonths reads off the month rows' before_books mark; a product control, not a Xero/MYOB rule — E3) */
const beforeBooks = (item, booksStartDay) => require('./books-start').isBefore(item.end, booksStartDay);

/** the firm's reading of "closed" from a client's month rows alone: every month of the period that the books hold is locked, and at least one is held (a period wholly before the books is not owed) */
function closedByMonths(monthRows) {
  const locked = (row) => row.status === 'soft_locked' || row.status === 'hard_locked';
  return (item) => {
    /* cold walk 29 Nov, finding 2: a fiscal_period row straight from SQL carries end_date as a JS Date (pg `date`); String(Date) is 'Wed Jul 31 …', so no month fell in any period and every
       period read closed: the owner never saw an overdue BAS that the firm's row (text dates) did. The day is read through THE date reader, books-engines.ymd. */
    const mine = (monthRows || []).filter((row) => Number(row.period) >= 1 && !row.before_books && ENGINES.ymd(row.end_date) >= item.start && ENGINES.ymd(row.end_date) <= item.end);
    return mine.length === 0 ? true : mine.every(locked);
  };
}

const DUE_SOON_DAYS = 30; /* the window the firm's row uses for a return due soon (practice-health dueWithin30, the return_due_30 tile) */
/**
 * W-14 (walk 2 Dec, Athi): the return due NEXT that is not overdue yet, for the calm To do row: CTY-80 nextReturnDue on the shop's held period table (books-cashflow-return: no second calendar),
 * with every period already closed, wholly before the books, or past its due day (the overdue row's) set aside. Shown when its period has ENDED (a return to prepare) or its due day is within
 * DUE_SOON_DAYS; a quarter still running and far from its due day is not a to-do. → { form, period, label, end, due, days_left, ended } | null
 */
function dueNext(pack, today, held, closedOf, booksStartDay) {
  if (!asksReturns(pack)) return null;
  const cashReturn = require('./books-cashflow-return'),
    table = cashReturn.returnPeriodsAround(pack, today, held);
  if (!table.ok) return null;
  const setAside = new Set(table.periods.filter((item) => closedOf(item) || beforeBooks(item, booksStartDay) || !item.due || item.due < today).map((item) => item.period));
  const next = cashReturn.nextReturnDue(pack, today, Object.assign({}, held, { lodged: setAside }));
  const item = table.periods.find((row) => row.period === next.period && !setAside.has(row.period));
  if (!item) return null;
  const daysLeft = daysBetween(today, item.due), ended = item.end < today;
  return ended || daysLeft <= DUE_SOON_DAYS ? { form: next.form, period: item.period, label: item.label, end: item.end, due: item.due, days_left: daysLeft, ended } : null;
}

module.exports = { overdueReturns, dueNext, asksReturns, DUE_SOON_DAYS, closedByMonths, daysBetween, isOverdue, beforeBooks };
