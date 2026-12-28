// ID        FIN-218
// OWNS      openItems(handle, entity, setting, req) · addSuspense(addRow, found): the To do's row `suspense`.
// CALLED BY lib/books-todo.js (todo and its facts read).
// CARD      16-finance/books-todo
// OWNER     cb-accounting
// RISK      money (reads only: a count and an amount, nothing posts)
'use strict';
/**
 * WHAT IS IN SUSPENSE IS SUSPENSE'S OWN JOB (Athi, 28 Dec): a bank line parked there is answered for the bank, and the item is followed here, from the one reader of Suspense (lib/books-suspense.itemsAsAt), over all
 * postings, so a clearing entry dated ahead answers its item.
 */
/** the items in Suspense with something left on them → { count, amount } : the open amounts added, never netted; `amount` in words only for a reader of the books' figures (GET /suspense/items' own cost rule), else null */
async function openItems(handle, entity, setting, req) {
  const Books = require('./books'), currency = Books.curOf(setting);
  const chart = await Books.chartOf(handle, entity);
  const answer = await require('./books-suspense').itemsAsAt(handle, entity, chart.chart, '9999-12-31', currency);
  const open = answer.items.filter((item) => item.open_minor !== 0);
  if (!open.length || !req || (await require('./cost').isCostBlind(req, entity))) return { count: open.length, amount: null };
  const total = require('./books-money-ops').sumMinor(open, currency, (item) => item.open_minor);
  return { count: open.length, amount: require('./money-words').moneyWords(total, currency) };
}

/** the To do's row; nothing in Suspense, no row. `view` names the list on the Bank page (#bank/suspense) */
function addSuspense(addRow, found) {
  if (!found || !found.count) return;
  const { count, amount } = found;
  const what = (count === 1 ? '1 item is' : count + ' items are') + ' in Suspense' + (amount ? ', ' + amount : '');
  addRow('suspense', count, what + '. Say what ' + (count === 1 ? 'it is.' : 'they are.'), { label: 'Open Suspense', screen: 'bank', view: 'suspense', call: 'GET /api/books/suspense/items' });
}

module.exports = { openItems, addSuspense };
