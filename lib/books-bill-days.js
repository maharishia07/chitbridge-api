/**
 * books-bill-days.js — THE CREDIT DAYS AND DUE DATE A NEW BILL IS DATED BY (BW-08 / FIN-81)
 * OWNER     cb-finance
 * RISK      money
 * OWNS      baseRefOf · ownBillOf · namedBillOf (the bill references a posting line carries) · creditDaysAtPosting (party days, else the shop default) · ownDueDate (a due date the line or event already carries)
 * CALLED BY lib/books.js billItemRows
 * FLOW      billItemRows ──▶ ownDueDate else creditDaysAtPosting ──▶ the engine's itemsOfBill
 * CARD      16-finance/books-posting
 */
'use strict';
/**
 * BW-08 / FIN-81: the credit days a NEW bill is dated by — the party's own, else the shop's default (finance-terms, the ONE resolver /dues and the party record read), else none (the bill date).
 * An issued bill keeps its due date (BW-03, decided): a later terms edit never moves it. The shop default is read inside a savepoint (no terms column yet = no default).
 */
async function creditDaysAtPosting(S, handle, entity, party_id, side) {
  const own = await S.terms(handle, entity, party_id, side);
  const FinanceTerms = require('./finance-terms');
  const shop = await require('../db').trySavepoint(handle, () => FinanceTerms.shopTerms(handle, entity), {}); /* before the terms column exists: no shop default */
  return FinanceTerms.resolve(shop, own || {}).credit_days.value; /* ONE party and ONE shop read — never the whole list, a bulk posting calls this per bill */
}
/** the due date a bill already carries: the line's own, else the event's; null = the credit days decide */
const ownDueDate = (ownBill, entryEvent) => (ownBill && ownBill.due_date) || entryEvent.due_date || null;
/** the document reference an entry's lines default to: its own reference, the bill a payment is against, the chit, the source; null = the entry's own id (no other row can hold it yet) */
function baseRefOf(entryEvent) {
  const isPayment = entryEvent.type === 'payment_received' || entryEvent.type === 'payment_made';
  const baseRef = entryEvent.doc_ref || (isPayment ? entryEvent.against_ref : null) || entryEvent.source_chit_id || entryEvent.source_ref || entryEvent.ref || null;
  return baseRef == null ? null : String(baseRef);
}
/** the bill an opening / manual line names for itself (line_refs, in the order handed in — CBPosting keeps it); null when it names none for this party */
function ownBillOf(entryEvent, l) {
  const lineRef = Array.isArray(entryEvent.line_refs) ? entryEvent.line_refs[l.line_no - 1] : null;
  return lineRef && String(lineRef.party || '') === String(l.party_id) && lineRef.bill_ref ? lineRef : null;
}
/** the bill reference a line is given by a person: its own bill's, else an opening bill's against_ref; null when it names none */
function namedBillOf(entryEvent, ownBill, signed) {
  if (ownBill) return String(ownBill.bill_ref);
  return signed > 0 && entryEvent.type === 'opening' && entryEvent.against_ref ? String(entryEvent.against_ref) : null;
}
module.exports = { creditDaysAtPosting, ownDueDate, baseRefOf, ownBillOf, namedBillOf };
