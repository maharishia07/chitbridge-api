'use strict';
/**
 * lib/return-overdue.js — YE-F-07: WHICH RETURN IS OVERDUE, one rule for the owner's To do, the BAS list and the firm's row.
 * OWNER     cb-accounting
 * OWNS      overdueReturns · dueNext (W-14: the return due next, not overdue) · asksReturns · isOverdue · closedByMonths · beforeBooks · daysBetween (the pack's return periods that are past due and not closed in the books)
 * CARD      14-accounting/gst-returns
 * RISK      money
 * CALLED BY lib/books-practice.js (basOf, the firm's row) · lib/books-start.js overdueAndStart · lib/books-todo.js (the owner's To do, and through it Home) · lib/books-year-past.js withStates (GET /returns periods[].overdue)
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

/** the month rows (never the opening row) that end inside a return period */
const monthsIn = (monthRows, item) => (monthRows || []).filter((row) => Number(row.period) >= 1 && ENGINES.ymd(row.end_date) >= item.start && ENGINES.ymd(row.end_date) <= item.end);
/** "closed" by the month rows alone, one answer for late and for next: the books hold at least one month of the period and every one they owe is closed (all before the books = not owed). A period with NO month row: noMonthHeld says; it is "closed" (not owed) only for rows read with no known books start */
function closedByMonths(monthRows, noMonthHeld = true) {
  const { rowsClosedHow } = require('./books-period-lock'); /* ACC-648: a lock by hand is not a close; the ONE question monthsClosedHow asks, on rows in hand */
  return (item) => {
    /* cold walk 29 Nov, finding 2: a fiscal_period row straight from SQL carries end_date as a JS Date (pg `date`); String(Date) is 'Wed Jul 31 …', so no month fell in any period and every
       period read closed: the owner never saw an overdue BAS that the firm's row (text dates) did. The day is read through THE date reader, books-engines.ymd. */
    const held = monthsIn(monthRows, item);
    if (!held.length) return noMonthHeld;
    const owedRows = held.filter((row) => !row.before_books);
    return !owedRows.length || !!rowsClosedHow(owedRows);
  };
}

/**
 * ⭐ ACC-588 · returnsOwed(pack, today, facts) → { closedOf, overdue, unregistered }: THE one answer to "which return is late", for the owner's own screens and the firm's client list.
 * facts = { rows (the month rows), start (the day returns are owed from), registration (country-setup.registrationOf), held (the held frequency / stagger), closes (Set of period codes a tax close names) }.
 * Not registered: no return is owed and every period reads closed. Closed = a close names the period, or a tax close or the year's locked every month of it (closedByMonths).
 */
function returnsOwed(pack, today, facts) {
  if (facts.registration === 'unregistered') return { closedOf: () => true, overdue: [], unregistered: true };
  const { rows, start, closes = new Set(), nil: nilCloses = new Set(), held = {} } = facts;
  /* ACC-657: the marker of a close with nothing to set off counts only while nothing was opened since (books-period-lock, on the same rows) */
  const sealed = (item) => nilCloses.has(item.period) && require('./books-period-lock').sealedRows(monthsIn(rows, item).sort((earlier, later) => (ENGINES.ymd(earlier.end_date) < ENGINES.ymd(later.end_date) ? -1 : 1)));
  /* a quarter without a month row still owes a nil return once the books start is known (beforeBooks sets the earlier ones aside). With no start known nothing says it was
     owed, so it is never late; "next" still offers it when there are no rows at all: the one case late and next answer each for itself */
  const marked = require('./books-month-advice').markBeforeBooks(rows, start),
    named = (byMonths) => (item) => closes.has(item.period) || sealed(item) || byMonths(item),
    closedOf = named(closedByMonths(marked, !start && !!(rows || []).length));
  const overdue = overdueReturns(pack, today, Array.from(new Set((rows || []).map((row) => row.fiscal_year))), named(closedByMonths(marked, !start)), start, held.frequency);
  return { closedOf, overdue, unregistered: false };
}

/** a period nothing is due for any more: closed, wholly before the books, or past its due day (that one is the overdue row's) */
const settled = (item, today, closedOf, booksStartDay) => !!(closedOf && closedOf(item)) || beforeBooks(item, booksStartDay) || !item.due || item.due < today;

/**
 * ⭐ ACC-588 · nextOpen(pack, today, held, closedOf, booksStartDay) → { next (books-cashflow-return.nextReturnDue's answer), item (its row of the period table, or null) }: THE one answer to
 * "which return is next", on the shop's held period table. A settled period is never offered. A pack with no table (India) answers from nextReturnDue alone.
 */
function nextOpen(pack, today, held, closedOf, booksStartDay) {
  const cashReturn = require('./books-cashflow-return'),
    table = cashReturn.returnPeriodsAround(pack, today, held);
  if (!table.ok) return { next: cashReturn.nextReturnDue(pack, today, held), item: null };
  const setAside = new Set(table.periods.filter((item) => settled(item, today, closedOf, booksStartDay)).map((item) => item.period));
  let next = cashReturn.nextReturnDue(pack, today, Object.assign({}, held, { lodged: setAside }));
  let item = table.periods.find((row) => row.period === next.period && !setAside.has(row.period)) || null;
  if (!item && setAside.has(next.period)) { /* the running period is itself closed: the first one still open after it */
    item = table.periods.find((row) => row.end >= today && !setAside.has(row.period)) || null;
    if (item) next = Object.assign({}, next, { due_date: item.due, period: item.period, period_start: item.start });
  }
  return { next, item };
}

const DUE_SOON_DAYS = 30; /* the window the firm's row uses for a return due soon (practice-health dueWithin30, the return_due_30 tile) */
/**
 * W-14 (walk 2 Dec, Athi): the return due NEXT that is not overdue yet, for the calm To do row: CTY-80 nextReturnDue on the shop's held period table (books-cashflow-return: no second calendar),
 * with every period already closed, wholly before the books, or past its due day (the overdue row's) set aside. Shown when its period has ENDED (a return to prepare) or its due day is within
 * DUE_SOON_DAYS; a quarter still running and far from its due day is not a to-do. → { form, period, label, end, due, days_left, ended } | null
 */
function dueNext(pack, today, held, closedOf, booksStartDay) {
  if (!asksReturns(pack)) return null;
  const { next, item } = nextOpen(pack, today, held, closedOf, booksStartDay);
  if (!item) return null;
  const daysLeft = daysBetween(today, item.due), ended = item.end < today;
  return ended || daysLeft <= DUE_SOON_DAYS ? { form: next.form, period: item.period, label: item.label, end: item.end, due: item.due, days_left: daysLeft, ended } : null;
}

module.exports = { returnsOwed, nextOpen, overdueReturns, dueNext, asksReturns, DUE_SOON_DAYS, closedByMonths, daysBetween, isOverdue, beforeBooks };
