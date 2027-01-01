/**
 * tests/support/books-memory-reads.cjs — the in-memory twin's answers to the small SQL reads that the books logic makes through the db handle (not through a store function):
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
  /* requirement 5 (lib/own-transfer NEAR_SQL): a standing move between two of the given bank ledgers within 14 days */
  if (/^SELECT 1 FROM journal_entry j\s+JOIN journal_line f ON[\s\S]*JOIN journal_line t ON/.test(t.trim())) return { rows: nearMove(T, v) };
  if (/^SELECT h\.entry_no, h\.posting_date::text AS posting_date, h\.source_ref, h\.narration, r\.entry_no AS reverses_no, SUM/.test(t.trim())) return { rows: suspenseRows(T, v) };
  return null;
}
function nearMove(T, v) {
  const banks = v[1], days = (h) => Math.abs(Date.parse(h.posting_date) - Date.parse(v[2])) <= 14 * 86400000, on = (h) => (T.lines || []).filter((l) => l.entry_id === h.entry_id && banks.indexOf(l.account_id) >= 0);
  const move = (T.entries || []).some((h) => h.entity_id === v[0] && !h.reverses_entry_id && days(h) && on(h).some((f) => f.cr_minor > 0 && on(h).some((to) => to.dr_minor > 0 && to.account_id !== f.account_id)));
  return move ? [{ one: 1 }] : [];
}
/** lib/books-suspense rowsOf: what was posted on the Suspense ledgers up to a day, per entry, a zero net left out */
function suspenseRows(T, v) {
  const day = (d) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);
  const rows = (T.entries || []).filter((h) => h.entity_id === v[0] && day(h.posting_date) <= v[2]).map((h) => {
    const lines = (T.lines || []).filter((l) => l.entry_id === h.entry_id), mine = lines.filter((l) => v[1].indexOf(l.account_id) >= 0), back = h.reverses_entry_id && (T.entries || []).find((x) => x.entry_id === h.reverses_entry_id);
    return { entry_no: h.entry_no, posting_date: day(h.posting_date), source_ref: h.source_ref || null, narration: h.narration, reverses_no: back ? back.entry_no : null,
      signed_minor: mine.reduce((sum, l) => sum + Number(l.cr_minor || 0) - Number(l.dr_minor || 0), 0), other_accounts: Array.from(new Set(lines.filter((l) => v[1].indexOf(l.account_id) < 0).map((l) => String(l.account_id)))) };
  });
  return rows.filter((row) => row.signed_minor !== 0).sort((a, b) => (a.posting_date + a.entry_no < b.posting_date + b.entry_no ? -1 : 1));
}
module.exports = { answer };
