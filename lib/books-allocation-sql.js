'use strict';
/**
 * lib/books-allocation-sql.js — the ONE SQL question "was this allocation row taken back?".
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      lateDaySql(alias) · LATE_NOTE (a receipt taken back after its period was lodged) · reversedSql(alias) → an EXISTS(...) over party_item: a reversal row (ref_kind 'reversal', reverses_kind 'allocation') points at the allocation row's item_id · notCreditNoteSql(alias) → the ONE test that an on-account row is not a credit note (a credit note is not money received)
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
/** the note a LATE reversal row carries (a receipt taken back after its tax period was lodged: rule u, lib/move-in-assumed-links.js): the one word the cash reader and the planner share */
const LATE_NOTE = 'assumed:late';
/** a scalar: the day the late reversal of this allocation row was posted ('YYYY-MM-DD'), NULL when the row has no late reversal. The cash reader counts such an allocation on its own day AND takes it back on this day, so the lodged period is untouched */
function lateDaySql(alias) {
  if (typeof alias !== 'string' || !/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('lateDaySql: the alias must be a plain table alias, got ' + JSON.stringify(alias));
  return `(SELECT MIN(COALESCE(r.doc_date, r.created_at::date))::text FROM party_item r WHERE r.entity_id = ${alias}.entity_id AND r.ref_kind = 'reversal' AND r.reverses_kind = 'allocation' AND r.reverses = ${alias}.item_id::text AND r.note = '${LATE_NOTE}')`;
}
module.exports = { reversedSql, notCreditNoteSql, lateDaySql, LATE_NOTE };
