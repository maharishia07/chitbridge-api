'use strict';
/**
 * lib/books-returns-periods.js — requirement 17: the last N BAS / GST returns side by side, each one the figures GET /returns gives for that period alone.
 *
 * OWNS      columnsOf(entity, shop, query, form) → { columns: [{ period, label, start, end, before_books, closed, lodged, boxes, net_minor, boxes_note }] }, the answer's `by_period`
 * CALLED BY routes/books.js GET /returns?count= (the route's own gate answers who may read: the same one as the page without count)
 * FLOW      the form's own period table ──▶ the last N ending at the period asked ──▶ each: the return read as alone (books-period.taxReturn) · a closed one: its stored close (books-period-taxed.lodgedEntry)
 * ⭐ A CLOSED PERIOD'S NET AND DATE COME FROM ITS TAX CLOSE, never worked again. Its boxes are worked from the books ONLY when nothing was posted into the period after the close AND the worked net
 *    ties to the stored net to the cent, alone or less the credit the period before is stored as having held over (boxes_note 'agreed'). Otherwise no boxes: 'changed' ONLY when an entry of the period
 *    was posted after the close, else 'not_kept'. Never a worked box beside a net that does not tie.
 * CARD      14-accounting/books
 * OWNER     cb-reports
 * RISK      money
 */

/** the periods to show, oldest first: the last `count` of the form's own table ending no later than the one asked */
/** `every` 'year': the return that ends on the page and the one that began on the same day of each earlier year the period table holds, at most `count` */
function spansOf(form, count, every) {
  const last = form.period && form.period.end;
  if (!last) return [];
  const sameDay = (item) => every !== 'year' || item.start.slice(5) === form.period.start.slice(5);
  return (form.periods || []).filter((item) => item.end <= last && sameDay(item)).sort((first, second) => (first.end < second.end ? -1 : 1)).slice(-count);
}

const headingOf = (item) => ({ period: item.period, label: item.label, start: item.start, end: item.end, before_books: !!item.before_books, closed: !!item.closed });

/** nothing posted into the period after it was closed: the books' own late-entry read, asked of every role the chart has. The close's own entry is put aside by its own link (its reference),
 *  never by its time: the time read back is cut to the millisecond, so the close itself would read as posted after itself */
async function untouched(handle, entity, item, { closedAt, ref }) {
  const ctx = await require('./books').ledgerCtx(handle, entity);
  const roles = Array.from(new Set(ctx.chart.map((account) => account.role).filter(Boolean)));
  const own = await require('./books-store').entryBySource(handle, entity, ref);
  const late = await require('./books-store-late').lateTaxEntries(handle, entity, item.start, item.end, closedAt, roles, []);
  return late.every((entry) => !!own && entry.entry_id === own.entry_id);
}

/** the credit the period before held over, as ITS stored close says it (minor units); 0 when no close stored says one */
function heldOver(row) {
  const carried = row && row.tax_close && row.tax_close.answer && row.tax_close.answer.carried_minor;
  if (!carried) return 0;
  const currency = row.tax_close.currency;
  return require('./books-money-ops').sumMinor(Object.keys(carried), currency, (head) => carried[head]);
}

/** the worked net is the stored one: alone (a close holds a refund apart and carries 0), or less the credit the period before is stored as having held over */
function agrees(worked, stored, before) {
  const net = Number(worked.net_minor);
  return Math.max(0, net) === stored || (before > 0 && Math.max(0, require('./books-money-ops').diffMinor(net, before, worked.currency)) === stored);
}

/**
 * the column of a closed period, from its stored close; `alone` reads the worked return only when it may be shown. 'changed' is said only when an entry of the period was posted after the close;
 * where nothing moved and the figures still cannot be tied to the stored net, the boxes are 'not_kept'.
 */
async function closedColumn(handle, entity, item, { row, rowBefore, alone }) {
  const pack = item.pack;
  const lodged = await require('./books-period-taxed').lodgedEntry(handle, entity, pack, item, row);
  if (!lodged) return Object.assign(headingOf(item), { lodged: null, boxes: null, net_minor: null, boxes_note: 'not_kept' });
  const column = Object.assign(headingOf(item), { lodged: { closed_at: lodged.closed_at, net_minor: lodged.net_minor }, boxes: null, net_minor: lodged.net_minor });
  if (!(await untouched(handle, entity, item, { closedAt: lodged.closed_at, ref: row.source_ref }))) return Object.assign(column, { boxes_note: 'changed' });
  const worked = await alone(item);
  if (!agrees(worked, lodged.net_minor, heldOver(rowBefore))) return Object.assign(column, { boxes_note: 'not_kept' });
  return Object.assign(column, { boxes: worked.boxes, boxes_note: 'agreed' });
}

/** the change of each box (by its code, beside the boxes, which stay the return read alone) and of the net from the column before: the P&L comparison's own rule (no change for a period still running, or beside one without figures) */
function withChanges(columns, today, currency) {
  const { movesOf, whyNot } = require('./books-pl-compare');
  const marks = columns.map((column) => ({ before_books: !!column.before_books, partial: column.end >= today }));
  const boxOf = (column, code) => (column.boxes || []).find((box) => String(box.code) === String(code));
  return columns.map((column, at) => {
    if (!at) return column;
    const earlier = columns[at - 1], pair = [marks[at - 1], marks[at]];
    const moveOf = (now, before) => movesOf([before, now], pair, currency)[1];
    const box_changes = {};
    (column.boxes || []).forEach((box) => {
      const old = boxOf(earlier, box.code), move = old ? moveOf(box.amount_minor, old.amount_minor) : null;
      if (move) box_changes[box.code] = { change_minor: move.change_minor, change_bp: move.change_bp };
    });
    const netMove = moveOf(column.net_minor, earlier.net_minor);
    const noChange = whyNot(marks, at); /* the P&L comparison's own words for a period with no change */
    return Object.assign({}, column, { box_changes, net_change_minor: netMove ? netMove.change_minor : null, net_change_bp: netMove ? netMove.change_bp : null }, noChange ? { change_why: noChange } : {});
  });
}

/** the returns asked side by side, oldest first: each with its boxes and net as the books hold it or as it was lodged, and the change from the one before */
async function columnsOf(entity, shop, query, form, today) {
  const { withEntity } = require('../db'),
    Period = require('./books-period'),
    Rows = require('./books-box-rows'),
    store = require('./books-store');
  const spans = require('./books-pl-compare').shownSpans(spansOf(form, Number(query.count), query.every), query.hide, (item) => item.start), pack = require('./books').packOf(shop);
  const table = (form.periods || []).slice().sort((first, second) => (first.end < second.end ? -1 : 1));
  const before = (item) => table[table.findIndex((one) => one.period === item.period) - 1]; /* sum-ok: the place before, no money */
  const refOf = (item) => 'gstclose:' + form.form + ':' + item.period; /* the close's own reference (books-period closeSpan) */
  return withEntity(entity, async (handle) => {
    const alone = async (item) => Rows.returnReply(await Period.taxReturn(entity, shop, Object.assign({}, query, { period: item.period }), handle));
    const ready = await store.taxColumnsReady();
    const wanted = Array.from(new Set(spans.flatMap((item) => [before(item), item]).filter(Boolean).map(refOf)));
    const closes = ready.close && wanted.length ? await store.taxClosesOf(handle, entity, wanted) : [];
    const byRef = new Map(closes.map((row) => [row.source_ref, row]));
    const rowOf = (item) => item && byRef.get(refOf(item));
    const columns = [];
    for (const item of spans) {
      const row = rowOf(item);
      if (item.before_books) columns.push(Object.assign(headingOf(item), { lodged: null, boxes: null, net_minor: null }));
      else if (row || item.closed) columns.push(await closedColumn(handle, entity, Object.assign({ pack }, item), { row, rowBefore: rowOf(before(item)), alone }));
      else {
        const worked = await alone(item);
        columns.push(Object.assign(headingOf(item), { lodged: null, boxes: worked.boxes, net_minor: worked.net_minor }));
      }
    }
    return { columns: withChanges(columns, today, form.currency) };
  });
}

module.exports = { columnsOf, spansOf, withChanges };
