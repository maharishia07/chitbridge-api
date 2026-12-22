/**
 * books-return-waiting.js — a cash-basis return says in words when the shop's move-in is still waiting for its last file (PLAN-ONCE-1222)
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      flagLinksWaiting(handle, entity, out) → { links_waiting: true, notes } | {} (words and one flag; no figure moves)
 * CALLED BY lib/books-return-tax-basis.js addBasisKeys
 * FLOW      move_in_import (newest general ledger proof: links_waiting) ──▶ move-in-proof.linksWaitingKeys ──▶ the return's notes (first) and links_waiting
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
'use strict';
/** the keys to add to a cash return's answer: the sentence first among its notes plus links_waiting: true; {} when nothing waits */
async function flagLinksWaiting(handle, entity, out) {
  const waiting = await require('./move-in-proof').linksWaitingKeys(handle, entity);
  return waiting.links_waiting ? { links_waiting: true, notes: [waiting.words].concat(out.notes || []) } : {};
}
module.exports = { flagLinksWaiting };
