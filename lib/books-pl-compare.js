/**
 * CARD 14-accounting/statements-tb-pandl-bs-party-statement
 * lib/books-pl-compare.js — requirements 14-16 (auditor, 27 Dec 2026): the P&L's last N months, quarters, half years or years side by side, with the change from each column to the next.
 *
 * OWNER     cb-reports
 * OWNS      rangeOf (the range GET /pl was asked for) · lastAsk (by + count + last + every → the spans, or the refusal's words) · readLast (one P&L per span) · finishLast (every column's lines, change and share)
 * CALLED BY lib/books-pl-columns askOf, for GET /pl?by=&count=&last=
 * FLOW      by, count, last ──▶ lastSpans ──▶ Books.profitAndLossMonths ──▶ columns ──▶ annotateLines ──▶ books-bs-shape.movedOf · books-report-period.shareOf
 * RISK      money
 * ⭐ NO NEW CALCULATION: the figures are the engine's, a change is movedOf (the balance sheet's own), a share is shareOf.
 * A column that is only part of its period gets NO change, with the reason (change_why); a period before the books has null figures, never 0.
 */
'use strict';
const { movedOf } = require('./books-bs-shape');
const reportPeriod = require('./books-report-period');

const SIDES = ['income', 'expense'];
const STILL_RUNNING = 'this period is still running, so a change would compare part of a period with a whole one';
const BOOKS_BEGAN = 'the books began inside this period or the one before it, so a change would compare part of a period with a whole one';
const refusal = (code, message) => ({ refuse: { status: 422, code, message } });
/** the same refusal thrown, for a reader that cannot answer it itself (trial balance, balance sheet, dues): ONE code for one mistake in every report (books-contract keeps it) */
const thrown = ({ code, message }) => Object.assign(new Error(message), { status: 422, code, say: message });

/**
 * requirement 17 · ?hide=<first days, comma separated>: the periods unticked on screen are not read, so every change is from the period shown before it. All unticked = all shown.
 */
function shownSpans(spans, hide, firstDayOf) {
  const unticked = String(hide || '').split(',').filter(Boolean);
  const kept = spans.filter((span) => !unticked.includes(firstDayOf(span)));
  return kept.length ? kept : spans;
}
/** count asked → { spans, from, to } (the report's own range is the last period) or { refuse }; not asked → null: today's answer unchanged */
function lastAsk(Books, req, today, shopDay = today) {
  const { byKindOf, lastSpans } = require('./books-pl-columns');
  const count = Number(req.query.count), by = byKindOf(req.query.by);
  if (!count) return null;
  if (!by) return refusal('BY_NEEDED', 'Pick months, quarters, half years or years to go with the number of periods.');
  if (req.query.from || req.query.to || req.query.preset) return refusal('BY_OR_DATES', 'Pick either a number of periods and the last one, or your own dates, not both.');
  const last = req.query.last && req.query.last < today ? req.query.last : today;
  const spans = shownSpans(lastSpans(require('./books-engines').packs(), Books.packOf(req.books), { by, count, last, every: req.query.every, today: shopDay }), req.query.hide, (span) => span.from);
  const { from, to } = spans[spans.length - 1];
  return { spans, from, to };
}
/**
 * The range GET /pl was asked for and what to compare it with: the last N periods, a preset of the pack's own year stepped with ‹ › (ACC-357), or from/to.
 * The comparison is always the same range last year, unless ?compare=period (the span before) or none.
 */
function rangeOf(Books, req, { shopDay, fyStartOf, dateQ }) {
  const fyMonth = Number(fyStartOf(shopDay).slice(5, 7)),
    many = lastAsk(Books, req, shopDay) /* count: the report's range is the last period */,
    picked = req.query.preset ? reportPeriod.periodOf({ preset: req.query.preset, step: req.query.step }, shopDay, fyMonth) : null;
  const to = (many && many.to) || (picked ? picked.to : dateQ(req.query.to, shopDay)),
    from = (many && many.from) || (picked ? picked.from : dateQ(req.query.from, fyStartOf(to))),
    compareKind = ['year', 'period', 'none'].includes(req.query.compare) ? req.query.compare : 'year';
  return { shopDay, many, picked, from, to, compareKind };
}
/** one column per span, oldest first; a span wholly before the books start is said so and carries no figure, one they began inside is partial */
async function readLast(Books, handle, entity, spans, booksStart) {
  const startLib = require('./books-start');
  const open = spans.filter((span) => !startLib.isBefore(span.to, booksStart));
  const reads = await Books.profitAndLossMonths(handle, entity, open);
  return spans.map((span) => {
    const read = reads[open.indexOf(span)];
    if (!read) return { from: span.from, to: span.to, before_books: true, income_minor: null, expense_minor: null, profit_minor: null, read: { income: [], expenses: [] } };
    const beganInside = !!booksStart && booksStart > span.from;
    return { from: span.from, to: span.to, partial: !!span.partial || beganInside, began_inside: beganInside, income_minor: read.total_income_minor, expense_minor: read.total_expenses_minor, profit_minor: read.profit_minor, read };
  });
}
/** why the column at `at` has no change from the one before it, else null */
function whyNot(columns, at) {
  if (columns[at - 1].before_books) return 'the period before this one is before your books';
  if (columns[at].partial) return columns[at].began_inside ? BOOKS_BEGAN : STILL_RUNNING;
  return columns[at - 1].began_inside ? BOOKS_BEGAN : null;
}
/** how each column moved from the one before: none for the first, for a part period, or where either has no figure */
function movesOf(figures, columns, currency) {
  return figures.map((now, at) => (at > 0 && !whyNot(columns, at) && now != null && figures[at - 1] != null ? movedOf(now, figures[at - 1], currency) : null));
}
/** a ledger or head with no figure in the period the report itself shows, listed because a column holds it */
const emptyLine = (from) => Object.assign({}, from, { amount_minor: 0, prior_minor: null, change_minor: null, change_bp: null, change_over: false, share_bp: null, prior_share_bp: null });
/** every head and ledger any column holds is a line of the report, so the rows add up to every column's total */
function addMissing(lines, columns, side) {
  const key = side === 'income' ? 'income' : 'expenses';
  columns.forEach((column) => (column.read[key] || []).forEach((head) => {
    let mine = lines.find((item) => item.line === head.line);
    if (!mine) lines.push((mine = Object.assign(emptyLine(head), { accounts: [] })));
    (head.accounts || []).forEach((account) => {
      if (!mine.accounts.some((item) => String(item.code) === String(account.code))) mine.accounts.push(emptyLine(account));
    });
  }));
}
/** one line's columns (a ledger or a head): the change and share of each */
function annotate(line, columns, currency) {
  line.columns_minor = line.columns_minor.map((figure, at) => (columns[at].before_books ? null : figure));
  const moves = movesOf(line.columns_minor, columns, currency);
  line.columns_change_minor = moves.map((move) => (move ? move.change_minor : null));
  line.columns_change_bp = moves.map((move) => (move ? move.change_bp : null));
  line.columns_change_over = moves.map((move) => !!(move && move.change_over));
  line.columns_share_bp = line.columns_minor.map((figure, at) => reportPeriod.shareOf(figure, columns[at].income_minor, currency));
}
/** the answer's columns: each total with its change, its share of that column's income and, where there is no change, why */
function totalsOf(columns, currency) {
  const out = columns.map(({ read, began_inside: beganInside, ...column }, at) => (at > 0 && !column.before_books && whyNot(columns, at) ? Object.assign(column, { change_why: whyNot(columns, at) }) : column));
  ['income', 'expense', 'profit'].forEach((word) => {
    const figures = out.map((column) => column[word + '_minor']), moves = movesOf(figures, columns, currency);
    out.forEach((column, at) => {
      column[word + '_change_minor'] = moves[at] ? moves[at].change_minor : null;
      column[word + '_change_bp'] = moves[at] ? moves[at].change_bp : null;
      column[word + '_share_bp'] = reportPeriod.shareOf(figures[at], columns[at].income_minor, currency);
    });
  });
  return out;
}
/** the answer with every column: annotateLines = books-pl-columns' own (it lays a column's figures on the lines) */
function finishLast(answer, columns, { annotateLines, flat, currency }) {
  SIDES.forEach((side) => {
    const lines = answer.by_line[side];
    addMissing(lines, columns, side);
    annotateLines(lines, columns, side, flat, currency);
    lines.forEach((head) => (head.accounts || []).concat(head).forEach((line) => annotate(line, columns, currency)));
  });
  return totalsOf(columns, currency);
}

module.exports = { shownSpans, thrown, lastAsk, rangeOf, readLast, finishLast, movesOf, whyNot, STILL_RUNNING, BOOKS_BEGAN };
