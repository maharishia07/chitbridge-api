'use strict';
/**
 * books-memory-settle.cjs — the in-memory books store's entrySettleAccount (BANK-TICK-SAME-AGAIN-1), the same meaning as lib/books-store.js entrySettleAccount.
 * OWNS      the ledger a receipt (debit side, dir 'in') or a payment out (credit side, dir 'out') went to, read from the entry's own lines → { account_id, code } | null:
 *           the line on the mode's role first (role argument; null matches a role-less account, as SQL IS NOT DISTINCT FROM), then the largest line, then the lowest line_no.
 * CALLED BY tests/support/books-memory.cjs (one line); the SQL twin has its bind-parameter case in tests/books-store-sql.test.cjs.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
function settleAccount(T, e, entryId, dir, role) {
  const side = dir === 'out' ? 'cr_minor' : 'dr_minor';
  const accountOf = (l) => T.accounts.find((a) => a.account_id === l.account_id) || {};
  const onRole = (l) => ((accountOf(l).role || null) === (role || null) ? 1 : 0);
  const rows = T.lines.filter((l) => l.entity_id === e && l.entry_id === entryId && l[side] > 0);
  const ranked = rows.slice().sort((x, y) => (onRole(y) - onRole(x)) || (y[side] - x[side]) || (x.line_no - y.line_no));
  return ranked.length ? { account_id: ranked[0].account_id, code: accountOf(ranked[0]).code } : null;
}
module.exports = settleAccount;
