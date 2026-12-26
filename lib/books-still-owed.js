/**
 * lib/books-still-owed.js — FIG-GST-STILL-OWED: the ONE number a screen shows for "still to pay" of a tax month, and the ONE list of finished return periods the books still owe
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      gstStillToPay(handle, entity, shop, pack, month, dayText): the close's own figure (books-period gstStillOwed), else the whole tax balance as at the month's end (gstPayableAt, output less input credit after the pack's set-off) less the gst_payment entries posted since → minor units of the shop's currency
 *           returnsStillToPay(handle, entity, shop, pack, { asOf, before, closedOnly }): the finished return periods that still owe, oldest first. A CLOSE IS NOT A PAYMENT: a closed period stays in the list until payments naming it clear it (basowed-1224)
 *           closedUnpaidToday(handle, entity, shop, pack, dayText): the To do's reading of that list (closed and not paid, bounded as the Cash line bounds it) · splitByPeriod: the Cash line's split of the ledger's total
 *           boundByLedger(list, leftMinor, currency): the ONE "never more than the ledger owes" rule over that list (books-cashflow earlierOf, the To do row)
 *           closedStillOf(carriedTaxMinor, due, currency): a closed period's still-to-pay by part (the close's carried tax + the withholding its form owes less the payments naming it), read by the list and by the return page's closed state
 * CALLED BY lib/books-todo-return-owed.js (the To do rows) · lib/books-cashflow-return.js earlierReturns (the Cash view and the Dashboard's tax line) · lib/books-closed-state.js (GET /returns closed_state)
 * FLOW      month → books-period gstStillOwed (closeSpan inside the try) → else gstPayableAt less the payments since → one number
 *           the pack's period table → finished periods → open: the return page's own figure (books-cashflow-return returnPeriodFigure) · closed by its own close: gstStillOwed (carried) + books-remit-heads periodDue (the withholding) → the list
 * CARD      16-finance/books-todo
 * SPEC      docs/specs/SPEC-FIGURES.md, FIG-GST-STILL-OWED (the To do row held its own copy of the fallback arithmetic; it moved here without a changed number)
 */
'use strict';
const Books = require('./books');
const Store = require('./books-store');
const moneyOps = require('./books-money-ops');

/** the still-to-pay of a month: the close's figure, else — when it cannot be read or throws — the balance at the month's end less the gst_payment entries posted since; null = UNKNOWN (the tax rules refused), never 0 */
async function gstStillToPay(handle, entity, shop, pack, month, dayText) {
  const periods = require('./books-period');
  let still = null;
  try {
    still = await periods.gstStillOwed(handle, entity, shop, periods.closeSpan(shop, { fy: month.fy, period: month.period }, pack)); /* inside the try: a pack with no close of its own refuses here and the plain balance stands */
  } catch (err) {
    require('./logger').fellBack('books todo: the period the close names could not be read for the return line — the plain balance stands', err, 'debug');
  }
  if (still) return still.still_minor;
  const at = await periods.gstPayableAt(handle, entity, shop, month.end, null); /* the ONE reader of the balance: it takes the cash basis's unattributed GST off through the cash-basis door the close uses (ACC-515) */
  if (at.why) { /* ACC-515: a refusal is named in the log; HC-6: and the month is UNKNOWN (null), never 0 and never the plain balance */
    require('./logger').fellBack('books todo: no still-to-pay figure for the month, the tax rules could not read it (answered unknown, never 0): ' + at.why, null, 'warn');
    return null;
  }
  const stood = at.payable_minor,
    currency = Books.curOf(shop),
    posted = (await Store.entries(handle, entity, Books.addDays(month.end, 1), dayText)).filter((entry) => entry.event_type === 'gst_payment');
  return moneyOps.diffMinor(stood, moneyOps.sumMinor(posted, currency, (entry) => Number(entry.total_minor || 0)), currency);
}
/** what a CLOSED period still owes, by part: the close's own carried tax figure plus the withholding its form owes less the payments naming the period (due = books-remit-heads basDue) → { payable_minor, gst_minor, payg_minor } */
function closedStillOf(carriedTaxMinor, due, currency) {
  return { payable_minor: moneyOps.addMinor(carriedTaxMinor, due.still_payg_minor, currency), gst_minor: carriedTaxMinor, payg_minor: due.still_payg_minor };
}
/** the close's own carried figure of a period closed by ITS OWN close, else null (a period closed only by its locked months or its year carries none: it is not listed, the ledger's total still holds it) */
async function carriedClosed(db, entity, settings, pack, item) {
  const periods = require('./books-period'),
    held = await require('./books-cashflow-return').heldQuery(db, entity, pack),
    carried = await periods.gstStillOwed(db, entity, settings, periods.closeSpan(settings, Object.assign({}, held, { period: item.period }), pack));
  return carried && carried.closed ? carried : null;
}
/** a closed period's still-to-pay: null when its own close carries no figure or its payments cannot be read (said in the log; never a guessed 0) */
async function closedStillToPay(db, entity, settings, pack, item) {
  try {
    const carried = await carriedClosed(db, entity, settings, pack, item);
    if (!carried) return null;
    const remit = require('./books-remit-heads'),
      formDue = remit.remitHeadsOf(pack).length ? await remit.periodDue(db, entity, settings, item.period) : { ok: true, still_payg_minor: 0 }; /* a pack that pays nothing beside its tax needs no second read of the return */
    if (!formDue.ok) throw new Error(formDue.why);
    return closedStillOf(carried.still_minor, formDue, Books.curOf(settings));
  } catch (error) {
    require('./logger').fellBack('still owed: a closed return period could not be read, so it is not named (the ledger total still holds what it owes)', error, 'warn');
    return null;
  }
}
/** an open, finished period's figure: the return page's own (as the Cash view has always read it) → { payable_minor } | null */
async function openStillToPay(db, entity, settings, item) {
  const figure = await require('./books-cashflow-return').returnPeriodFigure(db, entity, settings, item.start);
  return figure ? { payable_minor: figure.payable_minor } : null;
}
/** one row of the list: the period's own label and due day beside what it owes */
function owedRow(item, owed, day0, isClosed) {
  return Object.assign({ period: item.period, label: item.label || item.period, due_date: item.due || null, overdue: !!item.due && item.due < day0, closed: isClosed }, owed);
}
/** never more than the ledger owes: each row, oldest first, takes what is left of `leftMinor` (a row left with nothing drops out) → { rows, left }. A period paid by a payment that names no period is thus never shown as owing */
function boundByLedger(list, leftMinor, currency) {
  let left = leftMinor;
  const rows = [];
  list.forEach((item) => {
    const take = Math.min(item.payable_minor, left);
    if (take > 0) rows.push(Object.assign({}, item, { payable_minor: take }));
    left = moneyOps.diffMinor(left, take, currency);
  });
  return { rows, left };
}
/** the split of what the ledgers owe for tax: the period the line holds takes its own return figure (never below 0, never more than the ledger owes); the rest is owed from BEFORE it → { payable, rest } */
function splitByPeriod(ledgerMinor, periodMinor, currency) {
  const payable = Math.min(Math.max(periodMinor, 0), ledgerMinor);
  return { payable, rest: moneyOps.diffMinor(ledgerMinor, payable, currency) };
}
/** what the ledgers owe today from BEFORE the period that holds the day (books-period gstPayableAt less that period's own return figure, the Cash line's own split); null = the tax rules refused the balance (said in the log) */
async function restToday(db, entity, settings, dayText) {
  const ledger = await require('./books-period').gstPayableAt(db, entity, settings, dayText, null);
  if (ledger.why) {
    require('./logger').fellBack('still owed: the tax balance could not be read to bound the periods closed and not paid: ' + ledger.why, null, 'warn');
    return null;
  }
  const current = await require('./books-cashflow-return').returnPeriodFigure(db, entity, settings, dayText);
  return current ? splitByPeriod(ledger.payable_minor, current.payable_minor, Books.curOf(settings)).rest : ledger.payable_minor;
}
/**
 * the To do's reading: the periods CLOSED and not paid, bounded by what the ledgers owe from before the period that holds the day (the same bound as the Cash line, so both name the same amounts).
 * Nothing owed from before = [] with no period read at all (the everyday case); a balance that cannot be read leaves the list unbounded.
 */
async function closedUnpaidToday(db, entity, settings, pack, dayText) {
  const rest = await restToday(db, entity, settings, dayText);
  if (rest !== null && moneyOps.signMinor(rest) <= 0) return [];
  const list = await returnsStillToPay(db, entity, settings, pack, { asOf: dayText, before: dayText, closedOnly: true });
  return rest === null ? list : boundByLedger(list, rest, Books.curOf(settings)).rows;
}
/**
 * the finished return periods the books still owe, oldest first → [{ period, label, due_date, overdue, closed, payable_minor, gst_minor?, payg_minor? }]. asked = { asOf, before, closedOnly }: `before` = the first day
 * that is not 'earlier' (the Cash view: the start of the period its line holds); closedOnly = only the periods closed and not paid (the To do row). A period with nothing owed is left out; an unreadable table answers [].
 */
async function returnsStillToPay(db, entity, settings, pack, asked) {
  const cashReturn = require('./books-cashflow-return'),
    day0 = require('./books-engines').ymd(asked.asOf) || '',
    table = cashReturn.returnPeriodsAround(pack, day0, await cashReturn.heldQuery(db, entity, pack));
  if (!table.ok || !asked.before) return [];
  const closed = await cashReturn.closedReturnsOf(db, entity, settings);
  if (!closed) return [];
  const booksStart = (await require('./books-start').owedFromOf(db, entity, settings)).day; /* RW-05: the same day the BAS list and the To do read */
  const finished = cashReturn.endedOwed(table.periods, asked.before, new Set(), booksStart).filter((item) => !asked.closedOnly || closed.has(item.period)); /* every finished period, a closed one too: a close is not a payment */
  const out = [];
  for (const item of finished) {
    const isClosed = closed.has(item.period),
      owed = isClosed ? await closedStillToPay(db, entity, settings, pack, item) : await openStillToPay(db, entity, settings, item);
    if (owed && moneyOps.signMinor(owed.payable_minor) === 1) out.push(owedRow(item, owed, day0, isClosed));
  }
  return out; /* each reader bounds it by what the ledger still owes: the Cash line in books-cashflow earlierOf, the To do in closedUnpaidToday (the same boundByLedger) */
}
module.exports = { carriedClosed, gstStillToPay, returnsStillToPay, closedUnpaidToday, closedStillOf, boundByLedger, splitByPeriod };
