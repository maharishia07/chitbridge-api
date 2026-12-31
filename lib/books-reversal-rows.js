'use strict';
/**
 * lib/books-reversal-rows.js — THE PARTY ROWS A REVERSAL WRITES (moved out of lib/books.js, which may only shrink).
 * OWNS      reversalRowsOf (the engine's reverseItems for every document the original entry's rows came from) · ofThisEntry (the rows the engine is handed when another entry stands under the same reference)
 * CALLED BY lib/books.js writeReversalItems (a reversal, a correction, a cancelled chit, a returned cheque)
 * FLOW      the original's rows ──▶ per document: the party's rows, locked ──▶ ofThisEntry ──▶ CBReceivables.reverseItems ──▶ item rows to write
 * CARD      14-accounting/books-posting
 * OWNER     cb-accounting
 * RISK      money
 */
const money = require('./books-money-ops');
const engines = require('./books-engines');

const NOT_A_DOCUMENT = ['allocation', 'status', 'reversal'];
/**
 * Two entries can stand under ONE reference (one supplier's number typed on two bills), and the engine reverses by reference. So it is handed only THIS entry's own row of the document.
 * Money already set against the number stays set while what is left under it covers it; else it is all released, back on account. One entry under the reference: the rows as they are.
 */
function ofThisEntry(all, ref, entryId) {
  const undone = new Set(all.filter((row) => row.ref_kind === 'reversal').map((row) => String(row.reverses)));
  const live = all.filter((row) => row.against_ref === ref && !undone.has(String(row.item_id)));
  const documentRows = live.filter((row) => row.ref === ref && !NOT_A_DOCUMENT.includes(row.ref_kind));
  const others = documentRows.filter((row) => String(row.entry_id) !== String(entryId));
  if (!others.length || others.length === documentRows.length) return all;
  const paid = live.filter((row) => row.ref_kind === 'allocation' && row.ref !== ref);
  const total = (rows) => Math.abs(money.sumByKey(rows.map((row) => row.amount_minor), others[0].currency));
  const heldBack = total(paid) <= total(others) ? others.concat(paid) : others;
  return all.filter((row) => !heldBack.includes(row));
}

/**
 * reversalRowsOf(tools, handle, entity, { documents, entryId, on, stamp }) → the party rows that reverse every document the original entry's rows came from.
 * `tools` = { lockedItems, engine } handed in, so this file never requires its parent. FIN-64 (engines 1.75.2): reversing a bill also releases the payment allocated to it. When ONE entry holds
 * a bill and its payment for the same party, the second reverseItems call must see the first call's reversal rows, or the allocation is released twice; the engine skips any row already named by a
 * reversal, so its own output is fed back in, per party and account.
 */
async function reversalRowsOf({ lockedItems, engine }, handle, entity, { documents, entryId, on, stamp }) {
  const refs = new Map();
  (documents || []).forEach((item) => {
    if (item.ref_kind !== 'status') refs.set(item.party_id + '|' + item.account_id + '|' + item.ref, item);
  });
  const rows = [],
    madeFor = new Map();
  for (const doc of refs.values()) {
    const all = await lockedItems(handle, entity, doc.party_id, doc.account_id); /* C3 */
    const partyKey = doc.party_id + '|' + doc.account_id,
      madeBefore = madeFor.get(partyKey) || [];
    const reversals = engine.reverseItems(ofThisEntry(all, doc.ref, entryId).concat(madeBefore), doc.ref, on);
    madeFor.set(partyKey, madeBefore.concat(reversals));
    reversals.forEach((row) => rows.push(engines.itemRow(row, doc.account_id, stamp)));
  }
  return rows;
}

module.exports = { reversalRowsOf };
