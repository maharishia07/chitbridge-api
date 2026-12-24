/**
 * books-store-gstclass.js — the tax of the entries that ALSO carry a line on given ledger roles (split out of books-store.js, whose size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      taxOfEntriesWith(db, e, from, to, taxRole, roles) → { net_minor }
 * CALLED BY lib/books-period-taxed.js addTaxedRows (AU BAS G10: the GST of the capital purchases, read from the posted journal, never recomputed)
 * FLOW      db handle from withEntity → ONE statement, driven from the (few) entries that carry a capital line, never a per-entry EXISTS over the whole window (cashflow reads it once per return period) → the net of their tax-role lines
 * CARD      14-accounting/README
 * A read only: the net (Dr − Cr) of the lines on `taxRole` of the entries in a date range that also have a line on one of `roles`. A reversal carries the same lines the other way, so it nets the posting away.
 * ⚠ the SQL is proved on the in-memory twin here and on a real Postgres by the S41 integration job, not on the laptop.
 */
'use strict';
/** the net (Dr − Cr) of the entity's `taxRole` lines over the entries posted in the date range that also carry a line on one of `roles` (opening entries left out) → { net_minor } */
async function taxOfEntriesWith(db, e, from, to, taxRole, roles) {
  const result = await db.query(
    `WITH cap AS MATERIALIZED (
       SELECT DISTINCT c.entry_id
         FROM journal_line c JOIN ledger_account b ON b.account_id = c.account_id AND b.entity_id = c.entity_id
        WHERE c.entity_id = $1 AND b.role = ANY($5::text[]))
     SELECT COALESCE(SUM(l.dr_minor - l.cr_minor), 0)::bigint AS net_minor
       FROM cap
       JOIN journal_entry h ON h.entry_id = cap.entry_id AND h.entity_id = $1
       JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = h.entity_id
       JOIN ledger_account a ON a.account_id = l.account_id AND a.role = $4
      WHERE h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.is_opening IS NOT TRUE`,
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
/**
 * RETURNS SPEED (returns-speed-1217): the LINES of the entries of given EVENT TYPES in [from, to] — the columns a credit-waits read uses, and nothing else — in the order entryLines gives them
 * (posting day, entry no, line no), each with the entry that reversed it and that reversal's posting day (reversed_on). The full entryLines statement joins every line to its chit, status, bank payment, tender, author and day bills; the tax-invoice
 * rule needs only purchases and purchase returns, so it asks for those entries alone: a three-year book read all 154,000 lines through that statement (15 s, more than the pool's statement timeout, a 500).
 */
async function entryLinesOfEvents(db, e, from, to, events) {
  const result = await db.query(
    `WITH win AS MATERIALIZED (SELECT h.entry_id, h.entry_no, h.posting_date, h.doc_date, h.event_type, h.source_chit_id, h.reverses_entry_id FROM journal_entry h
                                WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.event_type = ANY($4::text[]) OFFSET 0)
     SELECT h.entry_id, h.entry_no, h.posting_date, h.doc_date, h.event_type, h.source_chit_id, h.reverses_entry_id, rv.entry_id AS reversed_by_id, rvh.posting_date AS reversed_on,
            l.line_no, l.account_id, a.code, a.name AS account_name, a.role AS account_role, l.party_id, l.dr_minor, l.cr_minor, l.currency, l.tax_rate
       FROM win h JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = $1
       JOIN ledger_account a ON a.account_id = l.account_id
       LEFT JOIN ${require('./books-store').REVERSALS_SQL} rv ON rv.reverses_entry_id = h.entry_id
       LEFT JOIN journal_entry rvh ON rvh.entity_id = $1 AND rvh.entry_id = rv.entry_id   /* basclose-1224: the reversal's own posting day (the standing dates a reversal's effect by it); the shared REVERSALS_SQL text stays as the golden replay holds it */
      ORDER BY h.posting_date, h.entry_no, l.line_no`,
    [e, from, to, events]
  );
  return result.rows;
}
module.exports = { taxOfEntriesWith, taxOfEvents, entryLinesOfEvents };
