/**
 * books-store-kind.js — the two readers of what a chit STATED about a sale (RW1-08 an export; G3 / G4 the line's kind), moved out of books-store.js because its size row may not grow (the text is moved, not changed).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      statedExportLines (the entries whose chit stated an export), statedKindLines (the 0% sales-ledger lines of the entries whose one chit names a kind)
 * CALLED BY lib/books-store.js (imports statedExportLines and exports it as before; every caller still asks the store)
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
    /* SPD-72: the window's entries first, their 0% lines on the sales ledger in one array read, each line's entry and its bill by key */
    `WITH win AS MATERIALIZED (SELECT h.entry_id FROM journal_entry h WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE AND h.source_chit_id IS NOT NULL AND COALESCE(cardinality(h.source_chit_ids), 0) <= 1 OFFSET 0),
     ln AS MATERIALIZED (SELECT l.entry_id, l.account_id, l.dr_minor, l.cr_minor FROM journal_line l WHERE l.entity_id = $1 AND l.entry_id = ANY(ARRAY(SELECT entry_id FROM win)) AND l.tax_rate ~ '^0+([.]0+)?$' AND l.account_id = ANY(ARRAY(SELECT account_id FROM ledger_account WHERE entity_id = $1 AND role = $5)))
     SELECT a.code, SUM(l.dr_minor)::bigint AS dr_minor, SUM(l.cr_minor)::bigint AS cr_minor
                              FROM ln l JOIN LATERAL (SELECT x.source_chit_id FROM journal_entry x WHERE x.entry_id = l.entry_id OFFSET 0) h ON true
                              JOIN LATERAL (SELECT y.business_json FROM chit_header y WHERE y.entity_id = $1 AND y.chit_id = h.source_chit_id OFFSET 0) c ON true
                              JOIN ledger_account a ON a.account_id = l.account_id
      WHERE COALESCE(c.business_json->'invoice'->'_cb'->>'export', '') <> 'stated'
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(c.business_json->'invoice'->'ItemList', '[]'::jsonb)) x(it) WHERE COALESCE(NULLIF(x.it->>'GstRt', ''), '0')::numeric = 0)
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(c.business_json->'invoice'->'ItemList', '[]'::jsonb)) WITH ORDINALITY x(it, n)
                         WHERE COALESCE(NULLIF(x.it->>'GstRt', ''), '0')::numeric = 0
                           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(c.business_json->'invoice'->'_cb'->'kinds', '[]'::jsonb)) k WHERE (k->>'line')::int = x.n - 1 AND k->>'kind' = $4))
      GROUP BY a.code`,
    [e, from, to, kind, salesRole]
  );
  return result.rows;
}
/**
 * RW1-08 (re-walk 25 Nov): the sales-ledger lines of the entries whose chit STATED itself an export (chit_header.business_json.invoice._cb.export = 'stated') and that carry no line on any tax role: a sale
 * posted before the 21 Nov export ledger fix sits on plain Sales with no tax, and books are insert-only. The return reads what the chit said, not which account it hit.
 * → [{ code, dr_minor, cr_minor }] on `salesRole`. A reversal of such an entry shares the chit and nets it away. Read only.
 */
async function statedExportLines(db, e, from, to, taxRoles, salesRole, kind) {
  if (kind && kind !== 'export') return statedKindLines(db, e, from, to, kind, salesRole);
  const result = await db.query(
    /* SPD-72: the window's entries first, of them the ones whose bill says 'stated' (most shops have none, then no line is read), their lines in one array read, the tax question once per entry over those lines.
       Never a join from the shop's side: a shop the database has not counted yet is walked line by entry. */
    `WITH ids AS MATERIALIZED (SELECT COALESCE(array_agg(account_id), '{}') AS tax_ids FROM ledger_account WHERE entity_id = $1 AND role = ANY($4::text[])),
     win AS MATERIALIZED (SELECT h.entry_id, h.source_chit_id FROM journal_entry h WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE AND h.source_chit_id IS NOT NULL OFFSET 0),
     said AS MATERIALIZED (SELECT c.chit_id FROM chit_header c WHERE c.entity_id = $1 AND c.chit_id = ANY(ARRAY(SELECT source_chit_id FROM win)) AND c.business_json->'invoice'->'_cb'->>'export' = 'stated'),
     ln AS MATERIALIZED (SELECT l.entry_id, l.account_id, l.dr_minor, l.cr_minor FROM journal_line l WHERE l.entity_id = $1 AND l.entry_id = ANY(ARRAY(SELECT entry_id FROM win WHERE source_chit_id IN (SELECT chit_id FROM said)))),
     tl AS (SELECT l.account_id, l.dr_minor, l.cr_minor, bool_or(l.account_id = ANY(ids.tax_ids)) OVER (PARTITION BY l.entry_id) AS taxed FROM ln l CROSS JOIN ids)
     SELECT a.code, SUM(l.dr_minor)::bigint AS dr_minor, SUM(l.cr_minor)::bigint AS cr_minor
                              FROM tl l JOIN ledger_account a ON a.account_id = l.account_id
                             WHERE NOT l.taxed AND a.role = $5
      GROUP BY a.code`,
    [e, from, to, taxRoles, salesRole]
  );
  return result.rows;
}
module.exports = { statedExportLines, statedKindLines };
