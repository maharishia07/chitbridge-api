/**
 * tests/support/books-memory-reads.cjs — the in-memory twin's answers to three small SQL reads that the books logic makes through the db handle (not through a store function):
 * the shop's default terms and every customer's own, which of some entries are a live bill, and the entry numbers of some entries; and (FW-09) the day of the newest entry. OWNS: those three answers. CALLED BY: tests/support/books-memory.cjs (fakeDb.query).
 * CARD: docs/16-finance/README.md. answer(T, text, values) → { rows } or null when the text is none of the three (the caller goes on to its other reads).
 */
'use strict';
function answer(T, t, v) {
  if (t.includes('/* close-again:')) return require('./books-memory-close-again.cjs').answer(T, t, v); /* ACC-656 (lib/books-store-again): from this store's own entries and changes */
  /* FIN-R1: the shop's default terms and every customer's own (lib/finance-terms.customerTerms) — T.shopTerms · T.parties[].terms */
  if (/^SELECT terms FROM books_setting/.test(t.trim())) return { rows: [{ terms: T.shopTerms || null }] };
  if (/FROM customer_list WHERE owner_entity_id = \$1$/.test(t.trim()) && /customer_identity_id AS party_id/.test(t)) {
    return { rows: T.parties.filter((p) => p.customer && p.owner === (v || [])[0]).map((p) => ({ party_id: p.party_id, credit_days: p.credit_days == null ? null : p.credit_days,
      credit_limit_minor: p.credit_limit_minor == null ? null : String(p.credit_limit_minor), terms: p.terms || null })) };
  }
  /* R1-03 (lib/books-live-bill liveBillEntries): which of the asked entries are a live bill (sale_bill / purchase_bill, source chit:<id>, not reversed). The chit's own status is NOT modelled here: the real read is proved on Postgres (tests/r103-reverse-live-bill.realstack.cjs) */
  if (/^SELECT x.entry_id FROM journal_entry x/.test(t.trim())) {
    const asked = (v || [])[1] || [], mine = (T.entries || []).filter((h) => h.entity_id === (v || [])[0] && asked.indexOf(h.entry_id) >= 0);
    const live = (h) => (h.event_type === 'sale_bill' || h.event_type === 'purchase_bill') && /^chit:[0-9a-f-]{36}(:asset|:use)?$/.test(String(h.source_ref)) && !(T.entries || []).some((r) => r.reverses_entry_id === h.entry_id);
    return { rows: mine.filter(live).map((h) => ({ entry_id: h.entry_id })) };
  }
  /* AZ-F-03 (lib/books-bill-ref): the entry numbers of some entries; the rail bills' own numbers (books-store.billNos): no chit is held in memory */
  if (/^SELECT entry_id, entry_no FROM journal_entry WHERE entity_id = \$1 AND entry_id = ANY/.test(t.trim())) return { rows: (T.entries || []).filter((x) => x.entity_id === v[0] && v[1].indexOf(x.entry_id) >= 0).map((x) => ({ entry_id: x.entry_id, entry_no: x.entry_no })) };
  if (/^SELECT \(SELECT max\(h\.posting_date\)::text FROM journal_entry h WHERE h\.entity_id = \$1 AND h\.is_opening IS NOT TRUE\) AS day/.test(t.trim())) { const days = T.entries.filter((x) => x.entity_id === (v || [])[0] && !x.is_opening).map((x) => String(x.posting_date).slice(0, 10)).sort(); return { rows: [{ day: days.length ? days[days.length - 1] : null }] }; } /* FW-09 (lib/books-reach.newestEntryDay): the newest non-opening entry, null for a shop with none */
  return null;
}
module.exports = { answer };
