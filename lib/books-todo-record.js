/**
 * lib/books-todo-record.js — the To do row for bills the books WAIT on (kind bills_waiting_to_post), split out of books-todo.js (its size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      addRecordWaits(addRow, count, rows)
 * CALLED BY lib/books-todo.js (todo)
 * FLOW      books-store waitingCount.record (the ONE count Home, /health and the accounts card say) + the open Waiting rows that ask 'record' ──▶ one row, no figures, no rule
 * CARD      16-finance/books-todo
 * ACC-285: a bill the books decline (a payment that is over or short of its tax invoice, a locked month, a tender with no ledger, a credit with no customer) is parked as a Waiting row whose
 * `todo` is 'record'. Home and /health counted it; the owner's To do did not, so a declined bill was findable only by opening the Waiting list. Nothing is counted or decided here.
 */
'use strict';

/** the plural words of a count: "1 bill is" / "3 bills are" */
const plural = (count, one, many) => count + ' ' + (count === 1 ? one : many);

/**
 * addRecordWaits(addRow, count, rows) — one row: how many bills the books wait on, and the first of them by id / chit / reference. `count` is waitingCount.record (never a length of `rows`:
 * the page of rows is capped, the count is not). Left out at 0, like every kind.
 */
function addRecordWaits(addRow, count, rows) {
  addRow(
    'bills_waiting_to_post',
    count,
    plural(count, 'bill is', 'bills are') + ' waiting in your books. The Waiting list says why for each one: fix what it asks, or record it by hand, and it posts.',
    { label: 'Open the bills', screen: 'waiting', call: 'GET /api/books/health' },
    (rows || []).map((item) => ({ id: item.id, chit_id: item.source_chit_id || null, ref: item.source_ref || null }))
  );
}

module.exports = { addRecordWaits };
