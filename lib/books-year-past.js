/**
 * books-year-past.js — THE YEARS BEFORE LAST CLOSE, OLDEST FIRST, WITHOUT RE-PREPARING THEIR RETURNS (PAST-YEARS, the owner 16 Nov 2026; the 150-client / 7-year measurement).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      closeRefusedAnswer · hardLockMonths · yearClosedWords (the answer, the lock and the words of a year close) · closedYearAnswer(…) (LODGED-LATER: the declaration on a year already closed) · yearCloseReason(fy, lodged) · lodgedOf(rows) · howClosed(rows) · howYearClosed(…) · withStates(…) · orderRefusal(…) · judge(…) · pastReturnYears(…) · returnYears(…) · periodsAcross(…) — the words a closed month carries and the three questions the year close asks of a PAST year
 * CALLED BY lib/books.js (yearState · closeYear) · lib/books-period.js (taxPeriodState · taxReturn) · lib/books-action.js (the adviser's year_close body)
 * FLOW      month rows of a year (and of every year before it) → is it closed · was it closed on the owner's word that its returns were lodged · is an older year still open
 * CARD      14-accounting/README
 *
 * ⭐ WHY A DECLARATION, NOT A RE-PREPARATION. A practice that moves in with years of history has lodged those returns long ago, outside these books. The year close used to wait for every return
 *   period of the year to be CLOSED here (a set-off entry, or months a tax close locked) and the tax close takes only last year and this year, so no older year could ever close. The owner (or the
 *   adviser, through the maker-checker year_close) now says "the returns of this year were lodged": a RECORDED FACT, not a switch — it is stored where the close already writes (the reason of
 *   every month it hard-locks, and the change log), nothing is posted, and a year closed without it is judged exactly as before. The books stay "Prepared, not lodged": the product never lodges.
 * ⚠️ PRODUCT POLICY, NOT LAW. Taking the owner's word that the returns were lodged is OUR rule for a year the shop moved in with; it is not drawn from, and cites, no tax statute (the ATO pages were not
 *   readable when this was built). The declaration is never a switch that changes a tax figure: nothing is posted, the books stay 'Prepared, not lodged', and the refusal without it is unchanged.
 * ⭐ ORDER. A closed year opens the next one at its carry (CBLedger.carryForward, computed from the year before): closing a year while an older one is open would let a late correction move a closed year's opening.
 *   So a year closes only when every earlier year the books hold is closed (previous_year_open) — last year too (20 Nov 2026).
 */
'use strict';

const CLOSE_PREFIX = 'Year close ';
const LODGED_WORDS = ' — returns lodged outside the books';

/** on a month the tax close had still locked when the year closed: a reopen reads it, since the year's words replace the close's (ACC-657) */
const TAX_STOOD = ' (tax period closed before)';
/** the reason every month of a year carries when it is hard locked; `lodged` when the returns were declared lodged; `byHand` sits between, so the start and the end still read */
const yearCloseReason = (fiscalYear, lodged, byHand, taxStood) => CLOSE_PREFIX + fiscalYear + (taxStood ? TAX_STOOD : '') + (byHand ? ' (locked by hand before: ' + byHand + ')' : '') + (lodged ? LODGED_WORDS : '');
/** one month row closed by a year close, and on the declaration */
const closedByYear = (row) => !!row && row.status === 'hard_locked' && String(row.reason || '').startsWith(CLOSE_PREFIX);
const lodgedRow = (row) => closedByYear(row) && String(row.reason).endsWith(LODGED_WORDS);

/** the months of a span (rows, null where the books hold none) → how the year close left them: 'declared_lodged' | 'year_closed' | null (not closed by a year close) */
function howClosed(monthRows) {
  const rows = monthRows || [];
  if (!rows.length || !rows.every(closedByYear)) return null;
  return rows.every(lodgedRow) ? 'declared_lodged' : 'year_closed';
}

/** a period's months read from the books: how a YEAR CLOSE left them (howClosed) — async because it reads the month rows (books-period-lock) */
async function howYearClosed(handle, entity, setting, span, rows) {
  const { monthsCovered } = require('./books-period-lock');
  return howClosed((await monthsCovered(handle, entity, setting, span, rows)).map((month) => month.row));
}

/** the pack's period table + returnStatesFor's answer (one entry per financial year) → each period with `ended` and `state` ('set_off' | 'months_locked' | 'year_closed' | 'declared_lodged' | 'open') and `closed`; no state where no return is closed here (the shop charges no tax) */
function withStates(periods, years, today, booksStart) {
  const byCode = new Map(),
    all = [];
  years.forEach((year) => year.periods.forEach((item) => { byCode.set(item.period, item); all.push(item); }));
  /* RW1-10: a month asked for on a quarterly table is held by the period that covers it (its quarter: its own state, closed or not), so October says "overdue" once the 21 November due day has passed */
  const stateOf = (item) => byCode.get(item.period) || all.find((held) => held.start && held.end && held.start <= item.start && held.end >= item.end);
  /* YE-F-07: overdue = ended, its due day passed, and the books do not hold it closed (the same meaning as lib/return-overdue) */
  return periods.map((item) => {
    const held = stateOf(item);
    const before = require('./return-overdue').beforeBooks(item, booksStart); /* 1138: a period wholly before the books start is never overdue (the To do reads the same meaning through closedByMonths) */
    return Object.assign({}, item, { ended: !require('./books-report-period').stillRunning(item.end, today) }, item.end >= today && item.start <= today ? { part_to: today } : {}, before ? { before_books: true } : {}, held ? { state: held.how || 'open', closed: held.closed } : {}, held && require('./return-overdue').isOverdue(item, held.closed, today, booksStart) ? { overdue: true } : {});
  });
}

/**
 * MOVEIN-PAST-YEAR-2 (Athi 16 Dec, D1): a year wholly before the live floor that the books do not hold closed is HANDLED OUTSIDE ChitBridge: read-only, nothing to lock, reconcile or close, one sentence why.
 * The state yearState answers for it (no refusals, no warnings); closeYear refuses it in the same words.
 */
function outsideYear(setting, fiscalYear, months, rows, next) {
  const words = require('./books-start').outsideWords(setting);
  return { fiscal_year: fiscalYear, closed: false, months, can_close: false, can_close_if_lodged: false, waived: [], returns_lodged: false, reclosing: false, relodged: false, refusals: [], warnings: [], handled_outside: words, next, carry: null, rows };
}

/** twelve months, every one hard locked: the year is closed (the same test books.periodsOf and yearState use) */
const closedRows = (rows) => {
  const months = (rows || []).filter((row) => Number(row.period) >= 1);
  return months.length >= 12 && months.every((row) => row.status === 'hard_locked');
};

/**
 * the refusal "an older year is still open", or null. YEARCLOSE (20 Nov 2026, one lock date: Xero/QuickBooks): EVERY year is asked, last year included.
 * allRows = every fiscal_period row the books hold; an earlier year with rows that is not closed names the oldest such year.
 */
function orderRefusal(allRows, fiscalYear, pack, shopDay, E, addDays, outside) {
  const years = Array.from(new Set(allRows.map((row) => row.fiscal_year))).filter((year) => year < fiscalYear && !(outside && outside(year))).sort(); /* MOVEIN-PAST-YEAR-2: a year handled outside is never "open" */
  const open = years.find((year) => !closedRows(allRows.filter((row) => row.fiscal_year === year)));
  if (!open) return null;
  return { name: 'previous_year_open', why: 'Close ' + open + ' first — the years close oldest first, so each one opens at what the year before closed with.' };
}

/** ACC-380: the year's latest log record is a reopen (newer than its last close) → the year is being CLOSED AGAIN; and whether the returns were declared lodged when it was reopened */
const reopenedOf = (last) => !!last && last.field === 'year_reopened';
const lodgedWhenReopened = (last) => reopenedOf(last) && String(last.old || '').endsWith(LODGED_WORDS);

/**
 * the year close's PAST-YEARS questions, asked of the refusals yearState has built (mutates them): the older-year order (unshifted), the owner's word that the open returns were lodged
 * (the return_open refusal is dropped), and — ACC-380, CLOSE THE YEAR AGAIN (20 Nov 2026) — a year the owner REOPENED (p.last, the change log's latest year record): its months are open on purpose and its
 * tax periods were all closed before the reopen, so months_open and return_open are waived and the close that follows re-locks the months, which re-closes those periods (they read closed through the year close).
 * A period closed by its set-off entry stays closed; a declaration of lodged returns made before the reopen is kept (`relodged`: the close writes the same words), never lost; a year never reopened is judged as before.
 * → { can_close_if_lodged, waived, returns_lodged, closing_ok (the engine's answer, or the reopened year's with only months_open in the way), reclosing, relodged }. p = { open, lodged, closingOk, stopNames, allRows, fiscalYear, pack, shopDay, E, addDays, last }
 */
function judge(refusals, p) {
  const older = orderRefusal(p.allRows, p.fiscalYear, p.pack, p.shopDay, p.E, p.addDays, p.outside);
  if (older) refusals.unshift(older);
  const reclosing = reopenedOf(p.last), closingOk = p.closingOk || (reclosing && onlyMonthsOpen(refusals, p.stopNames));
  const waived = p.lodged && p.open.length ? p.open : [];
  dropWaived(refusals, reclosing, waived.length > 0);
  const stops = refusals.filter((x) => p.stopNames.includes(x.name) && x.name !== 'return_open');
  const yearRows = p.allRows.filter((row) => row.fiscal_year === p.fiscalYear); /* LODGED-LATER: the declaration, read back through the one reader (howClosed), for the status */
  return { can_close_if_lodged: closingOk && !stops.length && p.open.length > 0 && !reclosing, waived, returns_lodged: closedRows(yearRows) && howClosed(yearRows) === 'declared_lodged', closing_ok: closingOk, reclosing, relodged: lodgedWhenReopened(p.last), reopened_for: require('./books-reason').reopenReasonOf(p.last) };
}
/** the refusals the owner's word (lodged) or a reopen (closing again) waives are taken out, in place */
function dropWaived(refusals, reclosing, lodged) {
  const dropped = reclosing ? ['return_open', 'months_open'] : lodged ? ['return_open'] : [];
  if (dropped.length) refusals.splice(0, refusals.length, ...refusals.filter((x) => !dropped.includes(x.name)));
}
/** the engine refused a REOPENED year for nothing but its open months (or for what yearState names itself): the close again may go ahead */
const onlyMonthsOpen = (refusals, stopNames) => refusals.every((x) => x.name === 'months_open' || stopNames.includes(x.name));

/** the financial years the BAS list names: the two it always had (last year and this year) and every year the books hold rows for, oldest first, at most 31 (the carry's own reach) */
function pastReturnYears(bookYears, last, current) {
  return Array.from(new Set([].concat((bookYears || []).slice(-31), [last, current]))).sort();
}

/** the financial years a tax period list and a tax close look at: last year and this year by the PACK's financial year, and every year the books hold */
function returnYears(pack, onDay, bookYears) {
  const engines = require('./books-engines'), packs = engines.packs(), fiscalYear = packs.fiscalYearOf(onDay, pack);
  const before = packs.fiscalYearOf(require('./books').addDays(packs.fyRange(fiscalYear, pack).start, -1), pack);
  return pastReturnYears(bookYears, before, fiscalYear);
}

/**
 * A pack whose period table is asked by CALENDAR year: the caller's own years, and those the financial years above touch (NZ: on 1 January last year's April to December is still "last year").
 * Of an added year only the periods that END inside one of those financial years are listed (a period over 31 March belongs to the year it ends in; a year between, that no books hold, is not listed). rowsOfYear(year) answers that year's periods.
 */
function periodsAcross(pack, onDay, bookYears, own, rowsOfYear) {
  const engines = require('./books-engines'), packs = engines.packs();
  const spans = returnYears(pack, onDay, bookYears).map((fiscalYear) => packs.fyRange(fiscalYear, pack)).map((range) => ({ start: engines.ymd(range.start), end: engines.ymd(range.end) }));
  const touched = spans.flatMap((span) => [span.start, span.end].map((day) => Number(day.slice(0, 4))));
  const inside = (row) => spans.some((span) => row.end >= span.start && row.end <= span.end);
  return Array.from(new Set(own.concat(touched))).sort().flatMap((year) => (own.includes(year) ? rowsOfYear(year) : rowsOfYear(year).filter(inside)));
}

/**
 * LODGED-LATER (Athi 16 Nov 2026 · found on sit-grund): filing comes AFTER the books are closed, so `returns_lodged:true` on a year ALREADY closed records the declaration if it is not recorded yet:
 * the same words the closing call writes on every month (yearCloseReason) and a change-log record, with who and when. Nothing is posted, no period is reopened, a repeat writes nothing.
 * The answer carries the state (`returns_lodged`, read back through howClosed, the one reader) and `declared` (true only on the call that wrote it). Withdrawing a declaration is not built (backlog).
 */
async function closedYearAnswer(handle, entity, fiscalYear, by, state, opts, store) {
  const alreadyDeclared = howClosed(state.rows) === 'declared_lodged';
  const declare = !!(opts && opts.returnsLodged) && !alreadyDeclared;
  if (declare) {
    for (const r of state.rows) {
      if (r.status !== 'hard_locked') continue;
      const words = closedByYear(r) ? String(r.reason).replace(LODGED_WORDS, '') + LODGED_WORDS : yearCloseReason(fiscalYear, true, handWords(r));
      await store.setPeriodStatus(handle, entity, fiscalYear, Number(r.period), 'hard_locked', by, words);
    }
    await store.logChange(handle, entity, { by, table_name: 'fiscal_period', row_id: fiscalYear, field: 'returns_lodged', old: 'not recorded', new: 'returns lodged outside the books, said after the close: ' + fiscalYear });
  }
  return { ok: true, duplicate: !declare, declared: declare, returns_lodged: alreadyDeclared || declare, fiscal_year: fiscalYear, next: state.next };
}

/**
 * YE-F-06 · returnStage(period, prepared) → { code, words } — the ONE stage of a return period, from the state the books give it (never a second word beside it):
 * declared_lodged (the owner said so at the year close) · overdue (ended, due day passed, not closed) · closed (its close or its year close ran) · prepared. ChitBridge never lodges, so every word but the first keeps "not lodged".
 */
function returnStage(period, prepared) {
  const p = period || {};
  if (p.state === 'declared_lodged') return { code: 'declared_lodged', words: 'Lodged, as you said' };
  if (p.ended === false && p.part_to) return { code: 'part', words: 'So far — this period has not ended', to: p.part_to }; /* P2-4: a part period is never 'prepared, not lodged - lodge it' */
  if (p.overdue) return { code: 'overdue', words: 'Overdue — ' + String(prepared).charAt(0).toLowerCase() + String(prepared).slice(1) };
  if (p.closed) return { code: 'closed', words: 'Closed — ' + String(prepared).charAt(0).toLowerCase() + String(prepared).slice(1) };
  return { code: 'prepared', words: prepared };
}

/**
 * YE-F-06 · closedWith(event, rows, carry, readsMoney, currency) → the evidence of a CLOSED year, from what the books stored: { at, by, by_name, how: 'declared_lodged' | 'year_closed' | null, profit_minor? } — when it closed, by whom, whether the returns were declared lodged outside the books, and the profit carried (only for a seat that reads money).
 * A read of stored words: nothing is recomputed (profit_minor is the carry-forward's own).
 */
function closedWith(event, monthRows, carry, readsMoney, currency) {
  const e = event || {};
  return Object.assign({ at: e.at || null, by: e.by || null, by_name: e.by_name || null, how: howClosed((monthRows || []).filter((row) => Number(row.period) >= 1)) }, readsMoney && carry && carry.profit_minor != null ? { profit_minor: carry.profit_minor, currency: currency || null } : {}); /* a money figure carries its currency */
}

/** the answer of a close the period engine refused: named, nothing written (a year handled outside the books says so first) */
function closeRefusedAnswer(fiscalYear, state) {
  const refusals = state.handled_outside ? [{ name: 'handled_outside', why: state.handled_outside }] : state.refusals;
  return { ok: false, fiscal_year: fiscalYear, refusals, next: state.next };
}
/** every month of the year the year close has not yet closed goes to hard_locked with its words, a lock by hand too (ACC-648: hand words stay behind the year's, and in the change log) */
async function hardLockMonths(store, handle, entity, fiscalYear, by, state) {
  const lodged = state.waived.length > 0 || state.relodged;
  for (const r of state.rows) {
    if (closedByYear(r)) continue;
    await store.setPeriodStatus(handle, entity, fiscalYear, Number(r.period), 'hard_locked', by, yearCloseReason(fiscalYear, lodged, handWords(r), require('./books-period-lock').lockedByTaxClose(r)));
  }
}
/** the words a person typed when locking the month, or null (open, no words, or a tax close's own) */
function handWords(row) {
  const { lockedByTaxClose } = require('./books-period-lock');
  if (row.status === 'open') return null;
  if (!lockedByTaxClose(row)) return row.reason || null;
  const typed = /\(locked by hand: (.*)\)$/.exec(row.reason); /* words typed by a hard lock over the close (ACC-657) stay behind the year close's */
  return typed ? typed[1] : null;
}
/** the words the change log keeps for a closed year: closed (again), carried to the next year, and the returns lodged outside the books */
function yearClosedWords(state) {
  const again = state.reopened_for ? ' again' : '';
  const outside = state.waived.length ? '; returns lodged outside the books: ' + state.waived.join(', ') : '';
  return 'closed' + again + ' — carried to ' + state.next + outside;
}

/** the year's status answer: closed or not (with the closed year's evidence), what a close would refuse or warn, the months and the next step */
function statusAnswer(req, yearState, closedEvent, currency) {
  return {
    fiscal_year: yearState.fiscal_year,
    closed: yearState.closed,
    ...(yearState.closed ? { closed_with: closedWith(closedEvent, yearState.rows, yearState.carry, req.reads_money, currency) } : {}), /* YE-F-06: the closed year's evidence */ returns_lodged: yearState.returns_lodged === true, reclosing: yearState.reclosing === true && !yearState.closed,
    can_close: yearState.can_close && !yearState.closed, can_close_if_lodged: yearState.can_close_if_lodged && !yearState.closed,
    refusals: yearState.closed ? [] : yearState.refusals,
    warnings: yearState.closed ? [] : yearState.warnings || [],
    months: yearState.months, ...(yearState.handled_outside ? { handled_outside: yearState.handled_outside } : {}), /* MOVEIN-PAST-YEAR-2: the one sentence why */
    next: yearState.next
  };
}

module.exports = { TAX_STOOD, statusAnswer, closeRefusedAnswer, hardLockMonths, yearClosedWords, outsideYear, returnStage, closedWith, closedYearAnswer, howYearClosed, withStates, CLOSE_PREFIX, LODGED_WORDS, yearCloseReason, closedByYear, lodgedRow, howClosed, closedRows, orderRefusal, judge, reopenedOf, pastReturnYears, returnYears, periodsAcross };
