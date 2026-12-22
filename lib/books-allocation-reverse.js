// @stage tested
// @stage-note [BOOKS · PARTY ITEMS · LATE REVERSAL] a receipt taken back AFTER its tax period was lodged: its assumed allocations get a DATED reversal row (the day the reversal was posted), so the lodged period is untouched and the decrease lands later.
'use strict';
/**
 * lib/books-allocation-reverse.js — THE DATED REVERSAL ROWS OF A RECEIPT'S ASSUMED ALLOCATIONS (lane rule-u-lodged-1222; the owner's decision of 22 Dec: PM/ATHI-DECISIONS.md, GST Act 1999 s29-20(1)).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      reversalRows(items, creditRef, day) (pure) → the engine-shaped reversal rows of every live ASSUMED allocation half of that receipt, dated `day`
 * CALLED BY lib/books.js writeAllocationReversal (the ONE writer; event type 'allocation_reversal') · lib/move-in-ledger.js lateReverseTo
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * FLOW      move-in-assumed-links plan (lateReversals) ──▶ lateReverseTo ──▶ Books.postEntry('allocation_reversal') ──▶ these rows (ref_kind 'reversal', reverses_kind 'allocation', note assumed:late) ──▶ books-cash-docs reads the allocation on its own day AND its take-back on `day`
 * ⭐ Same shape as the engine's reversalOfRow_ (lib/receivables.js: the amount negated, the row it reverses named by item_id), so the invoice reopens and the receipt returns to account through the engine's own sums; no new row kind, no negative allocation (outstanding() refuses one).
 *   Only rows stamped `assumed:` are taken back: an allocation the owner made by hand is never touched here.
 */
const { LATE_NOTE } = require('./books-allocation-sql');

/** the live assumed allocation halves of `creditRef` (both the invoice halves and the receipt's own half) as dated reversal rows; [] when there is none */
function reversalRows(items, creditRef, day) {
  const done = new Set((items || []).filter((one) => one.ref_kind === 'reversal' && one.reverses_kind === 'allocation').map((one) => String(one.reverses)));
  return (items || [])
    .filter((one) => one.ref_kind === 'allocation' && String(one.ref) === String(creditRef) && String(one.note || '').startsWith('assumed:') && !done.has(String(one.item_id)) && !require('./books-money-ops').isZeroMinor(one.amount_minor))
    .map((one) => ({ party: one.party, side: one.side, ref_kind: 'reversal', kind: one.kind, ref: one.ref, against_ref: one.against_ref, amount_minor: -Number(one.amount_minor), currency: one.currency, date: day, reverses: one.item_id, reverses_kind: 'allocation' }));
}

/** the ONE writer's branch (Books.postEntry type 'allocation_reversal'): the rows put through the books' own item writer; deps are books.js's own helpers */
async function write(handle, entity, event, deps) {
  const acct = await deps.controlOf(handle, entity, event.side), day = deps.isoDay(event.date);
  if (!day) throw deps.refuse('A late reversal needs the day the reversal was posted.');
  const rows = reversalRows(await deps.lockedItems(handle, entity, event.party, acct.account_id), event.credit_ref, day);
  if (!rows.length) throw deps.refuse('Nothing to take back.');
  await deps.putItems(handle, entity, rows.map((item) => deps.engines.itemRow(item, acct.account_id, { by: event.by, currency: item.currency })));
  return { ok: true, items: rows.length };
}

module.exports = { reversalRows, write, LATE_NOTE };
