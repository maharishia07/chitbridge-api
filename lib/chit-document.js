'use strict';
/**
 * lib/chit-document.js — "THE PRODUCT HOLDS THIS DOCUMENT": the ONE rule that says a source chit IS the document of the entry it posted (FW-07, walk 18 Dec; AW-14 before it).
 * OWNER     cb-accounting
 * RISK      low (a label and a count: no money is read or changed)
 * OWNS      isDocumentEntry(entry, chitRow, holder) · documentSql(entryAlias, chitAlias) · HELD_EVENTS
 * CALLED BY lib/books-evidence.js (kindsOf.none, the one "no file" count behind To do, Day book, Ledgers, BAS strip and Home; attach(), the chip of each row)
 * FLOW      an entry (sale_bill or purchase_bill, not reversed, not a reversal) + its ONE source chit + the shop that holds it → chit-paid.isMyInvoiceRow (the invoice I issued) or folder-inventory docOf bill_received (a bill that came over the rail) → held
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⭐ A sales invoice the shop made and a bill that arrived on the rail carry their document inside the chit (the frozen invoice). "No file" on them can never be fixed by the owner.
 *    NOT held (they stay "No file" with no cb_attachment): a payment or receipt entry that shares the chit, a reversed or reversal entry (a cancelled or rejected invoice is reversed by the books), a credit or debit note (docOf 'return'),
 *    an order or offer that is no counter bill, an entry of several chits (source_chit_ids: one missing file would hide), a general note or expense chit.
 *    "No tax invoice" (flag) is a different question and is never cleared by this: it is asked first by stateOf and counted apart.
 */
const FOLDERS = require('./folder-inventory');
const { isMyInvoiceRow } = require('./chit-paid');

/** the entry kinds whose chit is the bill itself: the sale bill and the purchase bill */
const HELD_EVENTS = ['sale_bill', 'purchase_bill'];

/** true when this entry is posted from a bill the product holds: entry { event_type, reverses_entry_id, reversed_by_id }, chitRow { purpose, sender_entity_id, business_json }, holder = the entity whose copy it is */
function isDocumentEntry(entry, chitRow, holder) {
  if (!entry || !chitRow || HELD_EVENTS.indexOf(entry.event_type) < 0 || (entry.source_chit_ids || []).length || entry.reverses_entry_id || entry.reversed_by_id) return false;
  return entry.event_type === 'sale_bill' ? isMyInvoiceRow(chitRow, holder) : FOLDERS.docOf(chitRow, holder) === 'bill_received'; /* a sale bill's document is the invoice I issued, a purchase bill's the bill I received: never crossed */
}

/**
 * the same rule as SQL: over a journal_entry alias and a chit_header alias (one source chit; entity_id = the holder). Built from folder-inventory's docSql so the classification stays one table;
 * tests/fw07-chit-document.test.cjs holds this text and isDocumentEntry to the same fixtures.
 */
function documentSql(entryAlias, chitAlias) {
  const je = entryAlias || 'je',
    ch = chitAlias || 'ch';
  const kind = `COALESCE((${FOLDERS.docSql(ch, ch)}), '')`;
  const issued = `(${kind} = 'bill_issued' OR (${ch}.purpose = 'invoice' AND ${ch}.sender_entity_id = ${ch}.entity_id))`;
  return `(${je}.event_type IN (${HELD_EVENTS.map((name) => "'" + name + "'").join(', ')}) AND ${je}.reverses_entry_id IS NULL
    AND NOT (${je}.entry_id = ANY (SELECT rv.reverses_entry_id FROM journal_entry rv WHERE rv.entity_id = ${je}.entity_id AND rv.reverses_entry_id IS NOT NULL))
    AND ${ch}.chit_id IS NOT NULL AND COALESCE(cardinality(${je}.source_chit_ids), 0) = 0
    AND ((${je}.event_type = 'sale_bill' AND ${issued}) OR (${je}.event_type = 'purchase_bill' AND ${kind} = 'bill_received')))`;
}

module.exports = { HELD_EVENTS, isDocumentEntry, documentSql };
