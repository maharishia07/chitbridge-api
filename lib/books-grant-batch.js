'use strict';
/**
 * lib/books-grant-batch.js — FIN-206: MAY A SERVER RUN WRITE A FIRM'S BATCH OF BANK LINES
 * OWNS      firmBatchOutcome(transaction, row, person, events)
 * OWNER     cb-accounting
 * CALLED BY nothing yet: the server run of a firm's batch (FIN-206); tests/firm-bank-batch.test.cjs
 * FLOW      the lines ──▶ all bank lines (lib/books-bank-body)? ──▶ may the person edit (lib/access)? ──▶ lib/books-grant finalOutcome, the one outcome every door asks
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * RISK      money
 */
// @stage tested
/**
 * FIN-206: firmBatchOutcome(transaction, row, person, events) → 'allowed' | the refusing outcome, for a firm's batch of bank lines with NO request object (a server run): the grant row, the person and the
 * seat are handed in. The same two tests the door makes: the list is bank lines only (books-bank-body.bankBatchLines) and finalOutcome (posting terms, grant state, assignment).
 * person = { identity (the firm's own person, as signed in), manager: boolean, owner: boolean }. row must be read fresh in this transaction, or a revoke between batches is missed.
 * ⚠️ NOT THE WHOLE DOOR. A caller still owes, as the request path does them: that the person still exists and may use a grant at all (mayUseGrant: a reports seat and a removed person are refused), owner and manager
 * read from the person's own row (never from the job's record), the first-write record (books-action alertBankFirst) and the grant stamp on the writes (reqctx.runActingFor).
 */
async function firmBatchOutcome(transaction, row, person, events) {
  if (!require('./books-bank-body').bankBatchLines(events)) return 'not_listed';
  if (!require('./access').canEdit(person && person.identity)) return 'read_only';
  return require('./books-grant').finalOutcome(transaction, row, { actor: person.identity.identity_id, owner: person.owner === true, manager: person.manager === true, role: require('./books-grant').ADVISER, method: 'POST', listed: true, bank_write: true });
}
module.exports = { firmBatchOutcome };
