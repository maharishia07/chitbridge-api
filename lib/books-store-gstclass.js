/**
 * books-store-gstclass.js — the tax of the entries that ALSO carry a line on given ledger roles (split out of books-store.js, whose size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      taxOfEntriesWith(db, e, from, to, taxRole, roles) → { net_minor } · statedExportLines(db, e, from, to, taxRoles, salesRole) → rows
 * CALLED BY lib/books-period-taxed.js addTaxedRows (AU BAS G10: the GST of the capital purchases, read from the posted journal, never recomputed)
 * FLOW      db handle from withEntity → ONE statement over the window's entries → the net of their tax-role lines
 * CARD      14-accounting/README
 * A read only: the net (Dr − Cr) of the lines on `taxRole` of the entries in a date range that also have a line on one of `roles`. A reversal carries the same lines the other way, so it nets the posting away.
 * ⚠ the SQL is proved on the in-memory twin here and on a real Postgres by the S41 integration job, not on the laptop.
 */
'use strict';
/** the net (Dr − Cr) of the entity's `taxRole` lines over the entries posted in the date range that also carry a line on one of `roles` (opening entries left out) → { net_minor } */
async function taxOfEntriesWith(db, e, from, to, taxRole, roles) {
  /* SPD-60: the window's entries FIRST (date index), their lines by ONE array read of the entry index, the role ids ONCE (MATERIALIZED): the old shape (JOIN + EXISTS per entry) was left to the planner,
     which on a book whose statistics were half gathered chose a plan that hit the 15 s statement timeout (EXPLAIN on a 541-entry shop; the overview then read the figure as unreadable). Same rows, same net. */
  const result = await db.query(
    `WITH ids AS MATERIALIZED (SELECT COALESCE(array_agg(account_id) FILTER (WHERE role = $4), '{}') AS tax_ids, COALESCE(array_agg(account_id) FILTER (WHERE role = ANY($5::text[])), '{}') AS with_ids FROM ledger_account WHERE entity_id = $1),
     win AS MATERIALIZED (SELECT h.entry_id FROM journal_entry h WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE OFFSET 0),
     ln AS MATERIALIZED (SELECT l.entry_id, l.account_id, l.dr_minor, l.cr_minor FROM journal_line l WHERE l.entity_id = $1 AND l.entry_id = ANY(ARRAY(SELECT entry_id FROM win))),
     carries AS MATERIALIZED (SELECT DISTINCT l.entry_id FROM ln l CROSS JOIN ids WHERE l.account_id = ANY(ids.with_ids))
     SELECT COALESCE(SUM(l.dr_minor - l.cr_minor), 0)::bigint AS net_minor
       FROM ln l CROSS JOIN ids
      WHERE l.account_id = ANY(ids.tax_ids) AND l.entry_id IN (SELECT entry_id FROM carries)`,
    [e, from, to, taxRole, roles]
  );
  return { net_minor: Number((result.rows[0] || {}).net_minor || 0) };
}
/**
 * ACC-417: the Dr and Cr totals of the entity's `taxRole` lines over the entries of the given EVENT TYPES (the pack's returns.adjustments.events: credit note, return, purchase return, write-off), opening entries left out.
 * The event type is stored on every entry, so old entries read too. → { dr_minor, cr_minor }
 */
async function taxOfEvents(db, e, from, to, taxRole, events) {
  const result = await db.query(
    `SELECT COALESCE(SUM(l.dr_minor), 0)::bigint AS dr_minor, COALESCE(SUM(l.cr_minor), 0)::bigint AS cr_minor
       FROM journal_entry h
       JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = h.entity_id
       JOIN ledger_account a ON a.account_id = l.account_id AND a.role = $4
      WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE AND h.event_type = ANY($5::text[])`,
    [e, from, to, taxRole, events]
  );
  const row = result.rows[0] || {};
  return { dr_minor: Number(row.dr_minor || 0), cr_minor: Number(row.cr_minor || 0) };
}
/** RW1-08: the sales-ledger lines of the entries whose chit STATED itself an export and that carry no line on any tax role (moved here from books-store.js, docs there) → [{ code, dr_minor, cr_minor }] */
async function statedExportLines(db, e, from, to, taxRoles, salesRole) {
  /* NOT IN is safe here: journal_line.entry_id is NOT NULL (migrations/000_baseline_2026-10-21.sql:4038), so no NULL can empty the NOT IN. */
  /* SPD-60: window-first like taxedOnlyLines below: the entries of the window and their chits (date index), their lines by ONE array read, the roles resolved once. The old shape (JOIN + EXISTS + NOT EXISTS per entry)
     was left to the planner: on a book with half-gathered statistics it re-scanned every tax line for every entry (0.9 s per read, seven reads per overview). Same rows, same sums. */
  const result = await db.query(
    `WITH ids AS MATERIALIZED (SELECT COALESCE(array_agg(account_id) FILTER (WHERE role = ANY($4::text[])), '{}') AS tax_ids, COALESCE(array_agg(account_id) FILTER (WHERE role = $5), '{}') AS sales_ids FROM ledger_account WHERE entity_id = $1),
     win AS MATERIALIZED (SELECT h.entry_id, h.source_chit_id FROM journal_entry h WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE AND h.source_chit_id IS NOT NULL OFFSET 0),
     stated AS MATERIALIZED (SELECT w.entry_id FROM win w WHERE EXISTS (SELECT 1 FROM chit_header c WHERE c.entity_id = $1 AND c.chit_id = w.source_chit_id AND c.business_json->'invoice'->'_cb'->>'export' = 'stated')),
     ln AS MATERIALIZED (SELECT l.entry_id, l.account_id, l.dr_minor, l.cr_minor FROM journal_line l WHERE l.entity_id = $1 AND l.entry_id = ANY(ARRAY(SELECT entry_id FROM stated))),
     taxed AS MATERIALIZED (SELECT DISTINCT l.entry_id FROM ln l CROSS JOIN ids WHERE l.account_id = ANY(ids.tax_ids))
     SELECT a.code, SUM(l.dr_minor)::bigint AS dr_minor, SUM(l.cr_minor)::bigint AS cr_minor
       FROM ln l CROSS JOIN ids JOIN ledger_account a ON a.account_id = l.account_id
      WHERE l.account_id = ANY(ids.sales_ids) AND l.entry_id NOT IN (SELECT entry_id FROM taxed)
      GROUP BY a.code`,
    [e, from, to, taxRoles, salesRole]
  );
  return result.rows;
}
module.exports = { taxOfEntriesWith, taxOfEvents, statedExportLines };
