/**
 * books-bill-days.js — THE CREDIT DAYS AND DUE DATE A NEW BILL IS DATED BY (BW-08 / FIN-81)
 * OWNER     cb-finance
 * RISK      money
 * OWNS      creditDaysAtPosting (party days, else the shop default) · ownDueDate (a due date the line or event already carries)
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
module.exports = { creditDaysAtPosting, ownDueDate };
