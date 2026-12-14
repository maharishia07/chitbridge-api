'use strict';
/**
 * lib/books-allocation-sql.js — the ONE SQL question "was this allocation row taken back?".
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      reversedSql(alias) → an EXISTS(...) over party_item: a reversal row (ref_kind 'reversal', reverses_kind 'allocation') points at the allocation row's item_id
 * CALLED BY lib/books-cash-docs.js allocationRows (the GST shares) · lib/books-store.js paymentAllocations (the bank-line compare)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * FLOW      party_item allocation row a ──▶ reversedSql('a') ──▶ true when a later reversal row names it; a payment's live bills are the rows where it is false
 */
/** `alias` is the table alias of the allocation row (a column list of party_item) in the caller's query; the text is a boolean expression */
function reversedSql(alias) {
  if (typeof alias !== 'string' || !/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('reversedSql: the alias must be a plain table alias, got ' + JSON.stringify(alias)); /* fail closed: the text goes into a query */
  return `EXISTS (SELECT 1 FROM party_item r WHERE r.entity_id = ${alias}.entity_id AND r.ref_kind = 'reversal' AND r.reverses_kind = 'allocation' AND r.reverses = ${alias}.item_id::text)`;
}
module.exports = { reversedSql };
