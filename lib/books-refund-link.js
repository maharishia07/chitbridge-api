/**
 * books-refund-link.js — the ONE helper for "a refund names its bill" when nothing is open on that bill to carry the link (the bill is paid in full): the party row of the refund lands on account with no link, so the
 * name is kept beside it in the books' change trail (books_change_log: insert-only, the database refuses an update or a delete, so a link can never vanish later).
 * OWNER     cb-accounting
 * CARD      16-finance/month-and-year-end
 * FLOW      books.paymentItemRows (a refund names a bill with nothing open) → keep → books_change_log → read → books-evidence.returnedAgainst → the credit-wait position
 * RISK      money
 * OWNS      keep(S, db, entity, { table, row_id, against, by }) the writer · read(S, db, entity, refs, table) the reader → Map(the refund's party ref → the bill it named) · TABLES (the kinds of refund that may keep a link)
 * CALLED BY lib/books.js paymentItemRows (writes, a supplier return naming a bill with nothing open) · lib/books-evidence.returnedAgainst (reads) · a customer refund of a sale (bank_sales_return) uses the same two functions with its own table, never a second copy
 * RULE      one refund names one bill: when several rows exist for the same refund the LATER row wins (order of the log: at, then id). An INTERIM home: the clean one is a nullable column on party_item (queue row in PM/area-queue/books-tax.md; a migration is a file for cb-db, live SQL is the owner's).
 * AUDIT     the row is in the change log file of the audit pack as: table_name = the refund's kind, row_id = the refund's party ref, field = against_bill, new = the bill's ref. A line the auditor can read, never hidden.
 */
'use strict';

const FIELD = 'against_bill';
const TABLES = Object.freeze(['purchase_return', 'bank_sales_return']);

/** keep the bill a refund names, beside the refund's party row (the same transaction as the refund itself) */
async function keep(S, db, entity, link) {
  if (TABLES.indexOf(link.table) < 0) throw new Error('books-refund-link: ' + link.table + ' is not a kind of refund that keeps a link');
  await S.logChange(db, entity, { by: link.by, table_name: link.table, row_id: String(link.row_id), field: FIELD, old: null, new: String(link.against) });
}

/** Map(refund's party ref → the bill ref it named) for those refunds of one kind; the later row wins */
async function read(S, db, entity, refs, table) {
  return S.returnLinks(db, entity, refs, table || TABLES[0]);
}

module.exports = { keep, read, FIELD, TABLES };
