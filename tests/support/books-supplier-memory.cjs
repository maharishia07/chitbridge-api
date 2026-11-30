/**
 * tests/support/books-supplier-memory.cjs — the in-memory store's answer to the supplier terms read (lib/finance-terms supplierTerms, ACC-412), the twin of the customer_list one in books-memory.cjs.
 * OWNS answer(T, sql, v) → { rows } or null · CALLED BY tests/support/books-memory.cjs (query) · the rows are the parties flagged supplier for the asked owner
 */
'use strict';
function answer(T, sql, v) {
  if (!/FROM supplier_list WHERE owner_entity_id = \$1$/.test(String(sql).trim()) || !/supplier_entity_id AS party_id/.test(sql)) return null;
  return { rows: (T.parties || []).filter((p) => p.supplier && p.owner === (v || [])[0]).map((p) => ({ party_id: p.party_id, credit_days: p.credit_days == null ? null : p.credit_days, terms: p.terms || null })) };
}
module.exports = { answer };
