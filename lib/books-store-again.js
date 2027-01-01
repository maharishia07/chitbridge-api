/**
 * books-store-again.js — the reads behind closing a tax period again (ACC-656; a store file of its own: books-store.js may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      closeEntries · closeMarks · openedSince · closeDaysAfter · lastCloseAt
 * CALLED BY lib/books-period-again.js
 * FLOW      a period's close entries and change-log records → what was carried · a month's change-log row → opened as an amendment · later close days → the balances to look at
 * CARD      14-accounting/README
 * Read only. Nothing is worked out here: rows are carried. Each statement is tagged (close-again) so the in-memory stand-in can answer it from its own entries and changes.
 */
'use strict';

/** the entries a period's close wrote: the set-off under `base`, and any under `base:…` (again, advance) → [{ ref, entry_id, entry_no, at, carry }] */
async function closeEntries(db, e, base) {
  const found = await db.query(
    `SELECT /* close-again:entries */ source_ref AS ref, entry_id, entry_no, created_at AS at, tax_close AS carry FROM journal_entry WHERE entity_id = $1 AND (source_ref = $2 OR starts_with(source_ref, $2 || ':'))`,
    [e, base]
  );
  return found.rows;
}
/** the change-log rows of the closes that posted nothing → [{ ref, at, new }] */
async function closeMarks(db, e, table, field, prefix) {
  const found = await db.query(`SELECT /* close-again:marks */ row_id AS ref, at, new FROM books_change_log WHERE entity_id = $1 AND table_name = $2 AND field = $3 AND starts_with(row_id, $4)`, [e, table, field, prefix]);
  return found.rows;
}
/** was one of these months opened with words like `like` after `at`? */
async function openedSince(db, e, months, like, at) {
  const found = await db.query(`SELECT /* close-again:opened */ 1 FROM books_change_log WHERE entity_id = $1 AND table_name = 'fiscal_period' AND field = 'status' AND row_id = ANY($2::text[]) AND new LIKE $3 AND at > $4 LIMIT 1`, [
    e,
    months,
    like,
    at
  ]);
  return found.rows.length > 0;
}
/** the days after `end` on which a tax close set something off → [day] (an advance entry is dated by the payment, not by a period end) */
async function closeDaysAfter(db, e, end) {
  const found = await db.query(`SELECT /* close-again:days */ DISTINCT posting_date AS day FROM journal_entry WHERE entity_id = $1 AND starts_with(source_ref, 'gstclose:') AND event_type IS DISTINCT FROM 'tax_advance' AND posting_date > $2::date`, [e, end]);
  return found.rows.map((row) => row.day);
}

/** when one of these close references was last closed (its entry, a later close of the same period, a claim row or a nil close's record; never an advance entry) → time | null */
async function lastCloseAt(db, e, refs) {
  const found = await db.query(
    `SELECT /* close-again:last */ max(at) AS at FROM (SELECT created_at AS at FROM journal_entry WHERE entity_id = $1 AND starts_with(source_ref, 'gstclose:') AND regexp_replace(source_ref, ':again[0-9]+$', '') = ANY($2::text[])
      UNION ALL SELECT at FROM books_change_log WHERE entity_id = $1 AND table_name = 'tax_close' AND field IN ('credit_claimed', 'closed_again') AND regexp_replace(row_id, ':again[0-9]+$', '') = ANY($2::text[])) closes`,
    [e, refs]
  );
  return (found.rows[0] && found.rows[0].at) || null;
}

module.exports = { closeEntries, closeMarks, openedSince, closeDaysAfter, lastCloseAt };
