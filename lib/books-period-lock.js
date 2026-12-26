/**
 * books-period-lock.js — THE MONTHS A TAX CLOSE LOCKS, and which of them read as closed (ACC-204; split out of books-period.js, whose size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      lockedByTaxClose(row) · lockCovered(handle, entity, shop, span, by) · closedBefore(handle, entity, shop, span, rows0) · nextMonth(isoDay)
 * CALLED BY lib/books-period.js (the tax close, the year close's wait, returnStateFor) · lib/books-period-state.js
 * FLOW      a tax period's span → its months and the rows the books hold for them → the ones a tax close locked (by the reason's PREFIX, never its label)
 * CARD      14-accounting/README
 */
'use strict';
const Books = require('./books');
const Engines = require('./books-engines');
const Store = require('./books-store');

const nextMonth = (isoDay) => {
  const y = Number(isoDay.slice(0, 4)),
    month = Number(isoDay.slice(5, 7));
  return (month === 12 ? y + 1 : y) + '-' + String(month === 12 ? 1 : month + 1).padStart(2, '0') + '-01';
};
const CLOSE_LOCK_PREFIX = 'Tax period closed — ';
const CLOSE_LOCK_REASON = (span) => CLOSE_LOCK_PREFIX + span.label;
/* ACC-204 / E8 (critic B9): a month the tax close locked is known by the reason's PREFIX, never the label text — a pack may reword a period's
   label (engines #77 "FY27 Q1 (Jul–Sep 2026)") and a close made under the old words must still read closed; each month belongs to one tax period */
const lockedByTaxClose = (row) => !!row && row.status !== 'open' && String(row.reason || '').startsWith(CLOSE_LOCK_PREFIX);
/** the months a span covers, with the row the books hold for each: [{ fiscal_year, period, row }] — ONE periods read (or the caller's rows) */
async function monthsCovered(handle, entity, shop, span, rows0) {
  const packs = Engines.packs(),
    pack = Books.packOf(shop),
    rows = rows0 || (await Store.periods(handle, entity, null)),
    months = [];
  for (let day = String(span.start).slice(0, 7) + '-01'; day <= span.end; day = nextMonth(day)) {
    const fiscalYear = packs.fiscalYearOf(day, pack),
      period = Number(packs.periodOf(day, pack));
    months.push({ fiscal_year: fiscalYear, period, row: rows.find((row) => row.fiscal_year === fiscalYear && Number(row.period) === period) || null });
  }
  return months;
}
/* ACC-204: a month the owner locked by hand before the close is RE-STAMPED with the close's reason (the owner's words stay in the change log) — a close
   that had nothing to set off leaves no entry, so the months it covers are its only record and the year close reads them (closedBefore) */
async function lockCovered(handle, entity, shop, span, by) {
  const locked = [];
  for (const month of await monthsCovered(handle, entity, shop, span)) {
    if (!month.row || month.row.status === 'hard_locked' || lockedByTaxClose(month.row)) continue;
    await Books.setPeriod(handle, entity, month.fiscal_year, month.period, 'soft_locked', by, CLOSE_LOCK_REASON(span), { restamp: true });
    locked.push({ fiscal_year: month.fiscal_year, period: month.period });
  }
  return locked;
}
/** a close that posted no entry (nothing to set off) is still a close: every month it covers is locked by a tax close (the prefix, whatever label it carried then) */
async function closedBefore(handle, entity, shop, span, rows0) {
  const months = await monthsCovered(handle, entity, shop, span, rows0);
  return months.length > 0 && months.every((month) => lockedByTaxClose(month.row));
}

/** nothing opened since the close: every month of the span with a row is hard locked or locked by a tax close, and the LAST one still carries the close's own lock (the nil-close marker counts only then) */
async function sealedSinceClose(handle, entity, shop, span, rows0) {
  return sealedRows((await monthsCovered(handle, entity, shop, span, rows0)).map((month) => month.row));
}
/** the same question on a span's month rows in hand, in month order (the firm's list reads them in its one statement, ACC-657) */
const sealedRows = (rows) => (!rows[rows.length - 1] || lockedByTaxClose(rows[rows.length - 1])) && rows.every((row) => !row || row.status === 'hard_locked' || lockedByTaxClose(row)); /* a year the books hold no month rows for has nothing to open: the marker stands */
/** a HARD lock by hand over a tax close keeps the close's words first, so the month still reads closed by it and not opened since (ACC-657) */
const keptClose = (status, row, reason) => (status === 'hard_locked' && lockedByTaxClose(row) ? row.reason + (reason ? ' (locked by hand: ' + reason + ')' : '') : reason);

/** THE ONE "is this month range closed": 'months_locked' (every month locked by a tax close), else howYearClosed (closed with its year: 'year_closed' | 'declared_lodged'), else null — taxPeriodState and the close-in-order list both ask here */
async function monthsClosedHow(handle, entity, shop, span, rows0) {
  return rowsClosedHow((await monthsCovered(handle, entity, shop, span, rows0)).map((month) => month.row));
}
/** the same question on month rows in hand (null = the books hold none for that month) → 'months_locked' | 'year_closed' | 'declared_lodged' | null. A lock by hand is neither (ACC-648) */
function rowsClosedHow(rows) {
  if (rows.length && rows.every(lockedByTaxClose)) return 'months_locked';
  return require('./books-year-past').howClosed(rows) || null;
}

/**
 * F4 (VERIFY-GF-MONEY-SECURITY, batch 1128) · THE ONE ANSWER to "is this month inside a closed tax period": the closed tax period it sits in ({ key, label, start, end, form }) or null.
 * A period is closed by the return's OWN records (books-period.returnStateFor: its set-off entry, or the months a close locked) — read here, never re-decided — and a month a close
 * stamped (the prefix) counts too, for a pack with no period table yet (AE before its stagger). A year close overwrites the prefix, so the entry is the record that survives.
 */
async function closedPeriodOf(handle, entity, shop, row) {
  if (!row || Number(row.period) < 1) return null;
  if (lockedByTaxClose(row)) return { label: String(row.reason).slice(CLOSE_LOCK_PREFIX.length) };
  const state = await require('./books-period').returnStateFor(handle, entity, shop, row.fiscal_year),
    day = Engines.ymd(row.start_date);
  const hit = state.periods.find((item) => item.closed && item.how !== 'year_closed' && item.how !== 'declared_lodged' && item.start <= day && day <= item.end);
  return hit ? { key: hit.key, label: hit.label, start: hit.start, end: hit.end, form: state.short } : null;
}
/** the tax periods of a year closed by a set-off entry (what a reopen of the year must not unlock) → [{ key, label, start, end }] */
async function setOffPeriodsOf(handle, entity, shop, fiscalYear) {
  const Period = require('./books-period'), state = await Period.returnStateFor(handle, entity, shop, fiscalYear);
  if (!state.periods.length) return [];
  /* ACC-657: a year close writes its own words over a close with nothing to set off, so its marker says whether to lock again. A year closed without a declaration waited for the quarter; one closed or declared on the owner's word did not, and there the last month says it (TAX_STOOD) */
  const { nil } = await Period.postedCloses(handle, entity, require('./books').packOf(shop).returns || {}, state.periods);
  const stood = async (item) => String(((await monthsCovered(handle, entity, shop, item)).pop().row || {}).reason).includes(require('./books-year-past').TAX_STOOD);
  const again = [];
  for (const item of state.periods) if (item.how === 'set_off' || (nil.has('gstclose:' + item.key) && (item.how === 'year_closed' || (item.how === 'declared_lodged' && (await stood(item)))))) again.push(item);
  return again;
}
/** F4: after a year is reopened, the months of those periods go back to soft-locked with the close's reason — the tax close outlives the year close (amending it is the explicit path in setPeriod) */
async function relockPeriods(handle, entity, shop, spans, by) {
  const done = [];
  for (const span of spans)
    for (const month of await monthsCovered(handle, entity, shop, span))
      if (month.row && month.row.status === 'open' && Number(month.row.period) >= 1) {
        await Store.setPeriodStatus(handle, entity, month.fiscal_year, month.period, 'soft_locked', by, CLOSE_LOCK_REASON(span));
        done.push({ fiscal_year: month.fiscal_year, period: month.period });
      }
  return done;
}

module.exports = { lockedByTaxClose, lockCovered, closedBefore, monthsClosedHow, rowsClosedHow, sealedSinceClose, sealedRows, keptClose, monthsCovered, nextMonth, closedPeriodOf, setOffPeriodsOf, relockPeriods };
