// ID        FIN-218
// OWNS      openItems(handle, entity, setting) · addSuspense(addRow, count): the To do's row `suspense`.
// CALLED BY lib/books-todo.js (todo and its facts read).
// CARD      16-finance/books-todo
// OWNER     cb-accounting
// RISK      money (reads only: a count of items, nothing posts)
'use strict';
/**
 * WHAT IS IN SUSPENSE IS SUSPENSE'S OWN JOB (Athi, 28 Dec): a bank line parked there is answered for the bank, and the item is followed here, from the one reader of Suspense (lib/books-suspense.itemsAsAt), over all
 * postings, so a clearing entry dated ahead answers its item.
 */
/** the items in Suspense with something left on them */
async function openItems(handle, entity, setting) {
  const Books = require('./books');
  const chart = await Books.chartOf(handle, entity);
  const answer = await require('./books-suspense').itemsAsAt(handle, entity, chart.chart, '9999-12-31', Books.curOf(setting));
  return answer.items.filter((item) => item.open_minor !== 0).length;
}

/** the To do's row; nothing in Suspense, no row */
function addSuspense(addRow, count) {
  if (!count) return;
  const said = count === 1 ? '1 item is in Suspense. Say what it is.' : count + ' items are in Suspense. Say what they are.';
  addRow('suspense', count, said, { label: 'Open Suspense', screen: 'ledgers', call: 'GET /api/books/suspense/items' });
}

module.exports = { openItems, addSuspense };
