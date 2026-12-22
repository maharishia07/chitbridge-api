/**
 * books-return-waiting.js — a cash-basis return says in words when the shop's move-in is still waiting for its last file (PLAN-ONCE-1222)
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      flagLinksWaiting(handle, entity, out) → { links_waiting: true, notes } | {} (words and one flag; no figure moves)
 *           addLinksWaiting(addRow, waiting) · the To do row move_in_links_waiting (same words as the return; the button opens Move in)
 * CALLED BY lib/books-return-tax-basis.js addBasisKeys · lib/books-todo.js todo
 * FLOW      move_in_import (newest general ledger proof: links_waiting) ──▶ move-in-proof.linksWaitingKeys ──▶ the return's notes (first) and links_waiting
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
'use strict';
/** the keys to add to a cash return's answer: the sentence first among its notes plus links_waiting: true; {} when nothing waits */
async function flagLinksWaiting(handle, entity, out) {
  const waiting = await require('./move-in-proof').linksWaitingKeys(handle, entity);
  return waiting.links_waiting ? { links_waiting: true, notes: [waiting.words].concat(out.notes || []) } : {};
}
/** the To do row for a shop still waiting for its last move-in file: one row, the return's own sentence, the button opens Move in (PLAN-ONCE-WEB-1); nothing when no file waits */
function addLinksWaiting(addRow, waiting) {
  if (!waiting) return;
  addRow('move_in_links_waiting', 1, require('./move-in-proof').LINKS_WAITING_WORDS, { label: 'Add the last file', screen: 'movein', call: 'POST /api/books/move-in/import' });
}
module.exports = { flagLinksWaiting, addLinksWaiting };
