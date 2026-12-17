'use strict';
/**
 * lib/books-store-events.js — THE REVERSAL JOIN AND THE LINES OF ENTRIES OF GIVEN EVENT TYPES (split out of books-store.js, returns-speed-1217; the file-size ratchet holds books-store.js where it is).
 * OWNER     cb-speed
 * RISK      money (the figures a tax return reads)
 * OWNS      REVERSALS_SQL (the entry that reversed each entry, once per statement: PERF1) · entryLinesOfEvents(db, e, from, to, events)
 * CALLED BY lib/books-store.js (entryLines · the day book's statements share REVERSALS_SQL; entryLinesOfEvents is its export) · lib/books-credit-waits.js (linesUpTo)
 * FLOW      a date window + event types → those entries' lines, in the day book's order, with the entry that reversed each
 * CARD      14-accounting/README
 */
const REVERSALS_SQL = `(SELECT DISTINCT ON (x.reverses_entry_id) x.reverses_entry_id, x.entry_no, x.entry_id, x.narration FROM journal_entry x
                         WHERE x.entity_id = $1 AND x.reverses_entry_id IS NOT NULL ORDER BY x.reverses_entry_id, x.created_at)`;
/**
 * RETURNS SPEED (returns-speed-1217): the LINES of the entries of given EVENT TYPES in [from, to] — the columns a credit-waits read uses, and nothing else — in the order entryLines gives them
 * (posting day, entry no, line no), each with the entry that reversed it. The full entryLines statement joins every line to its chit, status, bank payment, tender, author and day bills; the tax-invoice
 * rule needs only purchases and purchase returns, so it asks for those entries alone: a three-year book read all 154,000 lines through that statement (15 s, more than the pool's statement timeout, a 500).
 */
async function entryLinesOfEvents(db, e, from, to, events) {
  const result = await db.query(
    `WITH win AS MATERIALIZED (SELECT h.entry_id, h.entry_no, h.posting_date, h.doc_date, h.event_type, h.source_chit_id, h.reverses_entry_id FROM journal_entry h
                                WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date AND h.event_type = ANY($4::text[]) OFFSET 0)
     SELECT h.entry_id, h.entry_no, h.posting_date, h.doc_date, h.event_type, h.source_chit_id, h.reverses_entry_id, rv.entry_id AS reversed_by_id,
            l.line_no, l.account_id, a.code, a.name AS account_name, a.role AS account_role, l.party_id, l.dr_minor, l.cr_minor, l.currency, l.tax_rate
       FROM win h JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = $1
       JOIN ledger_account a ON a.account_id = l.account_id
       LEFT JOIN ${REVERSALS_SQL} rv ON rv.reverses_entry_id = h.entry_id
      ORDER BY h.posting_date, h.entry_no, l.line_no`,
    [e, from, to, events]
  );
  return result.rows;
}
module.exports = { REVERSALS_SQL, entryLinesOfEvents };
