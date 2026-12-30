'use strict';
/**
 * lib/books-dues-periods.js — requirement 17: what customers owe and what the shop owes, by age, at the end of each of the last months, quarters, half years or years side by side.
 *
 * OWNS      columnsOf(req, entity, { asOf, sides, currency }) → { by, columns: [{ from, to, partial, before_books, customer, supplier }], cost_hidden? }, the answer's `by_period`
 * CALLED BY routes/books.js GET /dues?count= (the route's own gate answers who may read: the same one as the page without count)
 * FLOW      the periods (asked and refused as the profit and loss asks them) ──▶ each period's end day: the Dues page's own read of one side ──▶ the page's own age totals (books-dues pageExtras), with what the old books named no party for
 * ⭐ NO SECOND CALCULATION: nothing is aged or added here; a column is what that day's read says. A seat that may not see costs gets no supplier side.
 * CARD      14-accounting/books
 * OWNER     cb-reports
 * RISK      money
 */
const ROLES = { customer: 'debtors', supplier: 'creditors' };

/** one side at one day, by the Dues read and the Dues page's age totals; null when that side was not asked */
async function sideAt(handle, entity, req, { day, side, currency }) {
  const Dues = require('./books-dues');
  const { rows, notItemised } = await Dues.read(handle, entity, { req, byDay: false, fin: false, pay: false, sides: [ROLES[side]], asOf: day, partyNames: async () => new Map() });
  return Dues.pageExtras(false, false, rows, [ROLES[side]], currency, notItemised).aged_totals[side];
}

/** one period's column: not read when it ended before the books began */
async function columnOf(handle, entity, req, { span, booksStart, sides, currency }) {
  const before = require('./books-start').isBefore(span.to, booksStart);
  const column = { from: span.from, to: span.to, partial: !!span.partial, before_books: before, customer: null, supplier: null };
  for (const side of before ? [] : sides) column[side] = await sideAt(handle, entity, req, { day: span.to, side, currency });
  return column;
}

/** the sides this request is answered for: the ones asked, less the supplier side for a seat that may not see costs (the Dues page's own rule, lib/seat-cut) */
async function sidesFor(req, entity, sides) {
  const asked = Object.keys(ROLES).filter((side) => sides.includes(ROLES[side]));
  const { blindOf } = require('./seat-cut');
  const hidden = asked.includes('supplier') && (await blindOf(req, entity));
  return { read: hidden ? asked.filter((side) => side !== 'supplier') : asked, hidden };
}

/** the whole answer: each period of the question with both sides as its end day's read says them, in one shop-scoped read */
async function columnsOf(req, entity, { asOf, sides, currency }) {
  const { withEntity } = require('../db'),
    spans = require('./books-tb-series').periodsAsked(require('./books'), req, asOf); /* asked and refused as the trial balance and the profit and loss ask */
  const seen = await sidesFor(req, entity, sides);
  const columns = await withEntity(entity, async (handle) => {
    const booksStart = await require('./books-start').startOf(handle, entity, req.books);
    const out = [];
    for (const span of spans) out.push(await columnOf(handle, entity, req, { span, booksStart, sides: seen.read, currency }));
    return out;
  });
  return Object.assign({ by: req.query.by, columns }, seen.hidden ? { cost_hidden: true } : {});
}

module.exports = { columnsOf };
