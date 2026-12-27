'use strict';
/**
 * lib/books-returns-periods.js — requirement 17: the last N BAS / GST returns side by side, each one the figures GET /returns gives for that period alone.
 *
 * OWNS      columnsOf(entity, shop, query, form) → { columns: [{ period, label, start, end, before_books, closed, lodged, boxes, net_minor, boxes_note }] }, the answer's `by_period`
 * CALLED BY routes/books.js GET /returns?count= (the route's own gate answers who may read: the same one as the page without count)
 * FLOW      the form's own period table ──▶ the last N ending at the period asked ──▶ each: the return read as alone (books-period.taxReturn) · a closed one: its stored close (books-period-taxed.lodgedEntry)
 * ⭐ A CLOSED PERIOD'S NET AND DATE COME FROM ITS TAX CLOSE, never worked again. Its boxes are worked from the books ONLY when nothing was posted into the period after the close AND the worked net
 *    equals the stored net to the cent (boxes_note 'agreed'). Otherwise no boxes: 'changed' (the books moved) or 'not_kept' (no close figures are stored). Never a worked box beside a net that differs.
 * CARD      14-accounting/books
 * OWNER     cb-reports
 * RISK      money
 */

/** the periods to show, oldest first: the last `count` of the form's own table ending no later than the one asked */
function spansOf(form, count) {
  const last = form.period && form.period.end;
  if (!last) return [];
  return (form.periods || []).filter((item) => item.end <= last).sort((first, second) => (first.end < second.end ? -1 : 1)).slice(-count);
}

const headingOf = (item) => ({ period: item.period, label: item.label, start: item.start, end: item.end, before_books: !!item.before_books, closed: !!item.closed });

/** nothing posted into the period after the moment it was closed: the books' own late-entry read, asked of every role the chart has */
async function untouched(handle, entity, item, closedAt) {
  const ctx = await require('./books').ledgerCtx(handle, entity);
  const roles = Array.from(new Set(ctx.chart.map((account) => account.role).filter(Boolean)));
  return !(await require('./books-store-late').lateTaxEntries(handle, entity, item.start, item.end, closedAt, roles, [])).length;
}

/** the column of a closed period, from its stored close; `alone` reads the worked return only when it may be shown */
async function closedColumn(handle, entity, shop, item, row, alone) {
  const pack = require('./books').packOf(shop);
  const lodged = await require('./books-period-taxed').lodgedEntry(handle, entity, pack, item, row);
  if (!lodged) return Object.assign(headingOf(item), { lodged: null, boxes: null, net_minor: null, boxes_note: 'not_kept' });
  const column = Object.assign(headingOf(item), { lodged: { closed_at: lodged.closed_at, net_minor: lodged.net_minor }, boxes: null, net_minor: lodged.net_minor, boxes_note: 'changed' });
  if (!(await untouched(handle, entity, item, lodged.closed_at))) return column;
  const worked = await alone(item);
  if (Math.max(0, Number(worked.net_minor)) !== lodged.net_minor) return column; /* a close holds a refund apart and carries 0 */
  return Object.assign(column, { boxes: worked.boxes, boxes_note: 'agreed' });
}

async function columnsOf(entity, shop, query, form) {
  const { withEntity } = require('../db'),
    Period = require('./books-period'),
    Rows = require('./books-box-rows'),
    store = require('./books-store');
  const spans = spansOf(form, Number(query.count));
  return withEntity(entity, async (handle) => {
    const alone = async (item) => Rows.returnReply(await Period.taxReturn(entity, shop, Object.assign({}, query, { period: item.period }), handle));
    const ready = await store.taxColumnsReady();
    const closes = ready.close && spans.length ? await store.taxClosesOf(handle, entity, spans.map((item) => 'gstclose:' + item.key)) : [];
    const byRef = new Map(closes.map((row) => [row.source_ref, row]));
    const columns = [];
    for (const item of spans) {
      const row = byRef.get('gstclose:' + item.key);
      if (item.before_books) columns.push(Object.assign(headingOf(item), { lodged: null, boxes: null, net_minor: null }));
      else if (row || item.closed) columns.push(await closedColumn(handle, entity, shop, item, row, alone));
      else {
        const worked = await alone(item);
        columns.push(Object.assign(headingOf(item), { lodged: null, boxes: worked.boxes, net_minor: worked.net_minor }));
      }
    }
    return { columns };
  });
}

module.exports = { columnsOf };
