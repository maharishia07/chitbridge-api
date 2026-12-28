'use strict';
/**
 * lib/books-bank-moves.js — requirement 17: each bank account's first balance, money in, money out and last balance, period by period, with the change from each period to the next.
 *
 * OWNS      columnsOf(Books, handle, entity, { spans, booksStart, currency }) → { columns: [{ from, to, partial, before_books, change_why? }], accounts: [{ code, name, lines: [{ key, figures_minor, change_minor, change_bp }] }] }
 * CALLED BY routes/books.js GET /trial-balance?count=&moves=bank
 * FLOW      each span ──▶ books-tb-series.periodOf (opening and movement of every account) ──▶ the bank ledgers (cash-roles.isBankLedger) ──▶ books-pl-compare.movesOf
 * ⭐ NO NEW CALCULATION: the figures are the trial balance's own, a change is the P&L comparison's (movesOf), with its rule and its words for a part period.
 * CARD      14-accounting/statements-tb-pandl-bs-party-statement
 * OWNER     cb-reports
 * RISK      money
 */
const { isBankLedger } = require('./cash-roles');
const moneyOps = require('./books-money-ops');

/** the four lines of an account, and whether a rise is better (true), worse (false) or neither (null) */
const LINES = [['opening', null], ['in', true], ['out', false], ['closing', true]];

/** the figures of every account for one span; null where the span ends before the books start */
async function readSpan(Books, handle, entity, span, { booksStart, shared, currency }) {
  if (require('./books-start').isBefore(span.to, booksStart)) return null;
  const period = await require('./books-tb-series').periodOf(Books, handle, entity, { from: span.from, asOf: span.to, shared, currency });
  return period.figures;
}

/** one account's four figures in one span, debit less credit (an overdrawn bank reads below zero); the last balance is the first plus in less out, which is how periodOf makes them */
function figuresOf(figures, code, currency) {
  if (!figures) return { opening: null, in: null, out: null, closing: null };
  const moved = figures.get(code);
  if (!moved) return { opening: 0, in: 0, out: 0, closing: 0 }; /* periodOf leaves out only what did not move and stands at nil */
  const opening = moneyOps.diffMinor(moved.opening_dr_minor, moved.opening_cr_minor, currency);
  const closing = moneyOps.diffMinor(moneyOps.sumMinor([moved.period_dr_minor, opening], currency, (figure) => figure), moved.period_cr_minor, currency);
  return { opening, in: moved.period_dr_minor, out: moved.period_cr_minor, closing };
}

/** a column says when it is part of its period: still running, or the books began inside it */
function columnOf(span, booksStart) {
  if (require('./books-start').isBefore(span.to, booksStart)) return { from: span.from, to: span.to, before_books: true };
  const beganInside = !!booksStart && booksStart > span.from;
  return { from: span.from, to: span.to, partial: !!span.partial || beganInside, began_inside: beganInside };
}

/** every bank ledger's four lines across the spans, with the columns they stand under; reads only, the books are not written */
async function columnsOf(Books, handle, entity, { spans, booksStart, currency }) {
  const { movesOf, whyNot } = require('./books-pl-compare');
  const shared = await Books.ledgerCtx(handle, entity);
  const reads = [];
  for (const span of spans) reads.push(await readSpan(Books, handle, entity, span, { booksStart, shared, currency }));
  const marks = spans.map((span) => columnOf(span, booksStart));
  const banks = shared.chart.filter((account) => !account.is_group && isBankLedger(shared.chart, account));
  const accounts = banks.map((account) => {
    const each = reads.map((read) => figuresOf(read, String(account.code), currency));
    const lines = LINES.map(([key, better]) => {
      const figures = each.map((one) => one[key]), moves = movesOf(figures, marks, currency);
      return { key, better, figures_minor: figures, change_minor: moves.map((move) => (move ? move.change_minor : null)), change_bp: moves.map((move) => (move ? move.change_bp : null)) };
    });
    return { code: account.code, name: account.name, lines };
  });
  const columns = marks.map(({ began_inside: beganInside, ...column }, at) => (at > 0 && !column.before_books && whyNot(marks, at) ? Object.assign(column, { change_why: whyNot(marks, at) }) : column));
  return { columns, accounts };
}

module.exports = { columnsOf };
