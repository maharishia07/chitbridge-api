'use strict';
/**
 * lib/books-cheque-return.js — BB-P1-1: a cheque the bank sent back, as the Bank page posts it (the owner's reversal of the cleared receipt, POST /entries/:id/reverse).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      holdReturnLine (FIN-236: the returned line is held) · chequeOf (the cheque payment an entry was posted for) · reversalDocumentsOf (the party documents a reversal undoes: the entry's own rows, plus that cheque's document) · givenDay (the day the person gives a reversal, held to the typed-date rules) · returnedRows (the 'bounced' status row, MADE not written, of a cheque payment whose cleared receipt was reversed: lib/books.js is the one journal writer)
 * CALLED BY lib/books.js writeReversal and its writeReversalItems (the one reversal writer); `helpers` is books.js's own helpers handed in (typedDate, refuse, isoDay, S, E, controlOf, paySide, lockedItems), so nothing is copied
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * FLOW      reverseEntry { date? } → givenDay (typed-date gate, never before the receipt, a locked month refuses) → writeReversal mirror → writeReversalItems: chequeOf → reversalDocumentsOf → the engine's reverseItems (the cheque's money row and every allocation made from it: the bills are owed again) → returnedRows → books.js writes them (cheque payments only)
 * ⚠️ Only a person's reversal (owner: true, reverseEntry) carries a day or writes the status row: the cheque bounce STEP (writeChequeStep) is not an owner reversal and keeps writing its own single row.
 */

/** the day a person's reversal is dated on, or null (none given, or not a person's reversal: the original's month, as before); refused in words before the ledger began, ahead of the shop's tomorrow, or before the entry it reverses */
function givenDay(helpers, setting, pack, orig, entryEvent) {
  const day = entryEvent.owner === true && entryEvent.returned_on ? helpers.isoDay(entryEvent.returned_on) : null;
  if (!day) return null;
  helpers.typedDate(setting, pack, day, false);
  if (day < helpers.isoDay(orig.posting_date)) throw helpers.refuse('A reversal cannot be dated before the entry it reverses (' + helpers.isoDay(orig.posting_date) + ').');
  return day;
}

/** the cheque payment an entry was posted for (source pay:<id>, mode 'cheque') with its control account, or null: one read for a cash or bank receipt, none for any other entry */
async function chequeOf(helpers, handle, entity, orig) {
  const ref = String(orig.source_ref || '');
  if (!/^pay:/.test(ref)) return null;
  const payment = await helpers.S.payment(handle, entity, ref.slice(4));
  if (!payment || payment.mode !== 'cheque') return null;
  const acct = await helpers.controlOf(handle, entity, await helpers.paySide(handle, entity, payment.party_id, payment.direction, { payment_id: payment.payment_id }));
  return { ref, payment, acct };
}

/**
 * the party documents a reversal of `orig` undoes: the rows written WITH the entry (orig.items), and for the receipt of a CLEARED CHEQUE (`cheque` from chequeOf) the cheque's own document too.
 * WHY (demo5 finding 2, 24 Dec 2026): a cheque's money row is written by the cheque step before its journal (payment_id, no entry_id), so orig.items is empty for that receipt and the reversal undid
 * nothing in the party list: the ledger owed the bill again while Dues still read it paid. The engine says a cleared cheque that comes back is reverseItems(items, ref): this hands it the ref,
 * and reverseItems undoes the money row and every allocation made from it (customer or supplier side alike).
 * → rows shaped as lib/books-reversal-rows.js reversalRowsOf reads them ({ party_id, account_id, ref, ref_kind }); a document already among orig.items is not added twice.
 */
function reversalDocumentsOf(orig, cheque) {
  const own = orig.items || [];
  if (!cheque || own.some((item) => item.ref_kind !== 'status' && item.ref === cheque.ref)) return own;
  return own.concat({ party_id: cheque.payment.party_id, account_id: cheque.acct.account_id, ref: cheque.ref, ref_kind: 'advance' });
}

/**
 * the reversal of the receipt of a CHEQUE payment (entry source pay:<id>, payment mode 'cheque': a cash or bank receipt has the same source_ref and stops after one read) also writes the cheque's 'bounced' status row, after the
 * reversal rows, so Dues and GET /cheques read it bounced. itemsOfCheque refuses cleared → bounced (receivables.js), so the row is made with statusItem directly; a cheque already reading bounced gets none. → the item rows to write ([] or one); the CALLER inserts them (books-writer: the store's journal writes are called from lib/books.js only)
 */
async function returnedRows(helpers, handle, entity, cheque, on, by) {
  if (!cheque) return [];
  const { ref, payment, acct } = cheque;
  const mine = (await helpers.lockedItems(handle, entity, payment.party_id, acct.account_id)).filter((item) => item && item.ref === ref);
  if (!mine.length || mine.some((item) => item.ref_kind === 'status' && item.status === 'bounced')) return [];
  const row = helpers.E.receivables().statusItem({ ref, party: mine[0].party, side: mine[0].side, currency: mine[0].currency }, 'bounced', on);
  return [helpers.E.itemRow(row, acct.account_id, { payment_id: payment.payment_id, by })];
}

/** FIN-236: the person's press names the bank line the cheque came back on: it is looked at and locked before anything is written, and never posted where the line cannot be held (b971) */
async function holdReturnLine(helpers, handle, entity, entryEvent) {
  if (!entryEvent.bank_ref) return;
  if (!(await require('./schema').hasTable('books_bank_line'))) throw helpers.refuse('This server cannot yet keep a bank line from being entered twice, so nothing was posted. Ask for the update (b971), then return the cheque from the Bank page.');
  await require('./books-event-guard').holdLine(handle, entity, entryEvent);
}

module.exports = { givenDay, chequeOf, reversalDocumentsOf, returnedRows, holdReturnLine };
