'use strict';
/**
 * lib/books-todo-order.js — THE ORDER OF THE TO DO (W-14, walk 2 Dec 2026, the owner: "late → due soon → tidy-ups, as Xero").
 * OWNER     cb-accounting
 * RISK      low (the order of rows; no figure, no row added or dropped)
 * OWNS      toneOf(row, today) · inWorkOrder(items, today), which also says on each row its group, the day it is by (`by`) and how far that is (`days`, negative = past): the To do page paints what it is told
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
const MS_PER_DAY = 86400000;
/** the row's earliest due day; none for the late customers, whose items are only the first few of them (the page says "Now") */
function byOf(row) {
  if (row.kind === 'customers_late') return null;
  return (row.items || []).map((item) => (item && item.due ? dayOf(item.due) : null)).filter(Boolean).sort()[0] || null;
}
/** the row with its group and, when it has a day, that day and the whole days to it (a count of days, not money) */
function placed(row, today) {
  const by = byOf(row);
  return Object.assign({}, row, { group: toneOf(row, today) }, by ? { by, days: Math.round((Date.parse(by) - Date.parse(dayOf(today))) / MS_PER_DAY) } : {});
}
/** the rows late → due soon → tidy-ups, the code order kept inside each group */
const inWorkOrder = (items, today) => items.map((row, at) => ({ row: placed(row, today), at, rank: TONE_ORDER[toneOf(row, today)] })).sort((a, b) => a.rank - b.rank || a.at - b.at).map((entry) => entry.row);

module.exports = { toneOf, inWorkOrder };
