'use strict';
/**
 * tests/support/books-memory-bank-line.cjs — FIN-207: what the in-memory books answer the bank line's reads (lib/bank-source-ref), in memory.
 * In memory no bill carries a bank line, and no chit claim and no proposal is held: an entry holds its line by its source reference or by the payment it posted.
 * answer(fakeDb, t, v) → { rows } | null (not a bank-line read)
 */
function held(store, v) {
  const [entity, ref] = v;
  const entries = (store && store.entries) || [];
  const paid = ((store && store.payments) || []).filter((p) => p.entity_id === entity && p.client_ref === ref).map((p) => 'pay:' + p.payment_id);
  const forms = v[2].concat((v[4] || []).map((id) => 'chit:' + id), paid);
  const reversed = (entry) => entries.some((other) => other.entity_id === entity && other.reverses_entry_id === entry.entry_id);
  return entries
    .filter((entry) => entry.entity_id === entity && forms.indexOf(entry.source_ref) >= 0 && !entry.reverses_entry_id && !reversed(entry))
    .sort((a, b) => (b.source_ref === v[3]) - (a.source_ref === v[3]))
    .slice(0, 1)
    .map((entry) => ({ entry_id: entry.entry_id, entry_no: entry.entry_no, posting_date: entry.posting_date, source_ref: entry.source_ref }));
}
function answer(fakeDb, t, v) {
  if (t.includes('/* bank-bills */')) return { rows: [{ at: null, bills: null }] };
  if (t.includes('/* bank-line */')) return { rows: held(fakeDb.T, v) };
  return null;
}
module.exports = { answer };
