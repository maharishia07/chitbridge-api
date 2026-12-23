'use strict';
/**
 * lib/books-todo-order.js — THE ORDER OF THE TO DO (W-14, walk 2 Dec 2026, the owner: "late → due soon → tidy-ups, as Xero").
 * OWNER     cb-accounting
 * RISK      low (the order of rows; no figure, no row added or dropped)
 * OWNS      toneOf(row, today) · inWorkOrder(items, today)
 * CALLED BY lib/books-todo.js todo() (the last step) · tests/w14-return-due-next.test.cjs
 * CARD      14-accounting/gst-returns
 * FLOW      each row's own due days (items[].due) → late (a due day has passed, or the overdue return) · soon (a due day still ahead) · tidy (no due day) → a stable sort, the code order kept inside each
 * ⭐ THE TONE IS READ FROM THE ROW'S OWN DUE DAYS, never its kind alone (cb-critic 3 Dec): gst_due and the recurring items carry theirs, a bank difference has none (a tidy-up).
 */
const TONE_ORDER = { late: 0, soon: 1, tidy: 2 };
/** a due day as 'YYYY-MM-DD' (a pg date comes as a Date: the one date reader, books-engines.ymd) */
const dayOf = (value) => require('./books-engines').ymd(value);
/** late · soon · tidy, from the row's own due days */
function toneOf(row, today) {
  const dues = (row.items || []).map((item) => (item && item.due ? dayOf(item.due) : null)).filter(Boolean);
  if (row.kind === 'return_overdue' || row.kind === 'move_in_links_waiting' || dues.some((due) => due < today)) return 'late';
  return dues.length ? 'soon' : 'tidy';
}
/** the rows late → due soon → tidy-ups, the code order kept inside each group */
const inWorkOrder = (items, today) => items.map((row, at) => ({ row, at, rank: TONE_ORDER[toneOf(row, today)] })).sort((a, b) => a.rank - b.rank || a.at - b.at).map((entry) => entry.row);

module.exports = { toneOf, inWorkOrder };
