/**
 * books-store-kind.js — the BAS reader of 0% sales lines by the line's stated kind (G3 / G4), moved out of books-store.js because its size row may not grow (the text is moved, not changed).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      statedKindLines (a read of the 0% sales-ledger lines of the entries whose one chit names a kind)
 * CALLED BY lib/books-store.js statedExportLines (imported there; every caller still asks the store)
 * FLOW      db handle from withEntity → one SELECT → rows { code, dr_minor, cr_minor } → nothing written
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⚠️ Nothing here writes journal_entry / journal_line / account_balance / party_item: the ONE journal writer stays lib/books-store.js.
 */
'use strict';
/**
 * ACC-290 (G3 / G4 follow the line's kind, as G2 follows a stated export): the 0% sales-ledger lines of the entries whose ONE chit names `kind` (gst_free · input_taxed) on EVERY 0% item of its invoice
 * (invoice._cb.kinds[].line is the 0-based ItemList index). Never guessed: an entry covering more than one chit (day close), a chit with a 0% item that names no kind or another kind, and a stated export
 * (the export reader above took it) are left where they are. → [{ code, dr_minor, cr_minor }]. A reversal shares the chit and its lines carry the rate, so it nets. Read only.
 */
async function statedKindLines(db, e, from, to, kind, salesRole) {
  const result = await db.query(
    `SELECT a.code, SUM(l.dr_minor)::bigint AS dr_minor, SUM(l.cr_minor)::bigint AS cr_minor
       FROM journal_entry h JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = h.entity_id JOIN ledger_account a ON a.account_id = l.account_id
       JOIN chit_header c ON c.entity_id = h.entity_id AND c.chit_id = h.source_chit_id
      WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE AND a.role = $5
        AND l.tax_rate ~ '^0+([.]0+)?$' AND COALESCE(cardinality(h.source_chit_ids), 0) <= 1
        AND COALESCE(c.business_json->'invoice'->'_cb'->>'export', '') <> 'stated'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(c.business_json->'invoice'->'ItemList', '[]'::jsonb)) x(it) WHERE COALESCE(NULLIF(x.it->>'GstRt', ''), '0')::numeric = 0)
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(c.business_json->'invoice'->'ItemList', '[]'::jsonb)) WITH ORDINALITY x(it, n)
                         WHERE COALESCE(NULLIF(x.it->>'GstRt', ''), '0')::numeric = 0
                           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(c.business_json->'invoice'->'_cb'->'kinds', '[]'::jsonb)) k WHERE (k->>'line')::int = x.n - 1 AND k->>'kind' = $4))
      GROUP BY a.code`,
    [e, from, to, kind, salesRole]
  );
  return result.rows;
}
module.exports = { statedKindLines };
