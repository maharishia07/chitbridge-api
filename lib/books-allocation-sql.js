'use strict';
/**
 * lib/books-allocation-sql.js — the ONE SQL question "was this allocation row taken back?".
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      reversedSql(alias) → an EXISTS(...) over party_item: a reversal row (ref_kind 'reversal', reverses_kind 'allocation') points at the allocation row's item_id · notCreditNoteSql(alias) → the ONE test that an on-account row is not a credit note (a credit note is not money received) · heldRefOwners(db, e, accountId, refs) → [{ ref, party_id, undone }]: a document whose every opening entry was reversed
 * CALLED BY lib/books-cash-docs.js allocationRows (the GST shares) · lib/books-store.js paymentAllocations (the bank-line compare) · notCreditNoteSql: lib/books-cash-docs.js openPayments · lib/books-unmatched-receipts.js readRows
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * FLOW      party_item allocation row a ──▶ reversedSql('a') ──▶ true when a later reversal row names it; a payment's live bills are the rows where it is false
 */
/** `alias` is the table alias of the allocation row (a column list of party_item) in the caller's query; the text is a boolean expression */
function reversedSql(alias) {
  if (typeof alias !== 'string' || !/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('reversedSql: the alias must be a plain table alias, got ' + JSON.stringify(alias)); /* fail closed: the text goes into a query */
  return `EXISTS (SELECT 1 FROM party_item r WHERE r.entity_id = ${alias}.entity_id AND r.ref_kind = 'reversal' AND r.reverses_kind = 'allocation' AND r.reverses = ${alias}.item_id::text)`;
}
/** the ONE test "this on-account row is not a credit note": a credit note on account is a document the cash basis holds in its own words, never money received, so no reader counts it as a payment (18 Dec, xero3: four invoices read 'payment not yet allocated' because of one) */
function notCreditNoteSql(alias) {
  if (typeof alias !== 'string' || !/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('notCreditNoteSql: the alias must be a plain table alias, got ' + JSON.stringify(alias));
  return `${alias}.kind IS DISTINCT FROM 'credit_note'`;
}
/** the posting day of the row(s) in `where` that reversed something: the reversing entry's day. A cash-basis reader takes money back on THAT day, never on the day it was paid */
function reversalDaySql(where) {
  return `(SELECT je.posting_date::text FROM party_item rv JOIN journal_entry je ON je.entry_id = rv.entry_id WHERE ${where} ORDER BY je.posting_date LIMIT 1)`;
}
const allocationReversedOnSql = (alias) => reversalDaySql(`rv.entity_id = ${alias}.entity_id AND rv.ref_kind = 'reversal' AND rv.reverses_kind = 'allocation' AND rv.reverses = ${alias}.item_id::text`);
const billReversalSql = (alias) => `rv.entity_id = ${alias}.entity_id AND rv.ref_kind = 'reversal' AND rv.reverses_kind = 'bill' AND rv.ref = ${alias}.ref`;
const billReversedOnSql = (alias) => reversalDaySql(billReversalSql(alias));
const billReversalEntrySql = (alias) => `(SELECT rv.entry_id FROM party_item rv WHERE ${billReversalSql(alias)} AND rv.entry_id IS NOT NULL LIMIT 1)`;
/* undone: every entry that opened this reference for this party has been reversed, so the bill is no longer there to protect (books-store.itemOwners, with that one mark) */
const HELD_REFS_SQL = `SELECT p.ref, p.party_id, bool_and(EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = p.entity_id AND r.reverses_entry_id = p.entry_id)) AS undone
    FROM party_item p WHERE p.entity_id = $1 AND p.account_id = $2 AND p.ref = p.against_ref AND p.ref_kind <> 'reversal' AND p.ref = ANY($3::text[]) GROUP BY p.ref, p.party_id`;
/** who holds these references on one control account, and whether what they opened has been reversed → [{ ref, party_id, undone }] */
const heldRefOwners = async (db, e, accountId, refs) => (await db.query(HELD_REFS_SQL, [e, accountId, refs])).rows;

module.exports = { reversedSql, notCreditNoteSql, allocationReversedOnSql, billReversedOnSql, billReversalEntrySql, heldRefOwners };
