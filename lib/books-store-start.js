'use strict';
/**
 * lib/books-store-start.js — THE SQL OF "BOOKS START ON" (MOVEIN-PAST-YEAR-1, 16 Dec 2026): what a move-in's start day is gated on, and the one purpose filter of the chits that should reach the ledger.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      POSTING_CHIT_SQL (the ONE purpose filter: the sweep's UNPOSTED_FROM in books-store and emptyFacts read it) · keepLiveFrom · emptyFacts · lastPostedDay (ACC-107: the journal's latest day, for GET /health)
 * CALLED BY lib/books-store.js (re-exported on it: startFacts) · lib/books-backfill.js (moveInStartPlan, lowerForMoveIn)
 * FLOW      moveInStartPlan -> emptyFacts (chits, entries, opening, closed months, sign-offs of the window) -> startGate (books-empty mode) -> keepLiveFrom + lowerStart
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
/** the chits that SHOULD reach the ledger: the ONE purpose filter (alias h = chit_header) */
const POSTING_CHIT_SQL = `(h.purpose IN ('invoice', 'credit_note', 'debit_note', 'expense', 'income')
                                    OR (h.purpose IN ('order', 'offer', 'subscription') AND h.business_json ? 'bill_no')
                                    OR (h.purpose = 'general' AND h.business_json ->> 'kind' = 'payment_received'))`;

/** MOVEIN-PAST-YEAR-1: keep the day the shop's own books began, once (needs b938): the first lowering stores the enabled_at it found, a later one keeps it */
async function keepLiveFrom(db, e, ts) {
  await db.query('UPDATE books_setting SET live_from = COALESCE(live_from, $2::timestamptz) WHERE entity_id = $1', [e, ts]);
}
/** the facts the "books empty" start gate reads, in one place: posting chits of [fromTs, toTs) (entry or not), entries dated in [newDay, oldDay), entries of the opening period, months not open, statement sign-offs before it */
async function emptyFacts(db, e, fromTs, toTs, newDay, oldDay) {
  const chits = await db.query(`SELECT count(*)::int AS n FROM chit_header h WHERE h.entity_id = $1 AND h.role <> 'Draft' AND h.created_at >= $2::timestamptz AND h.created_at < $3::timestamptz AND ${POSTING_CHIT_SQL}`, [e, fromTs, toTs]);
  const entries = await db.query(`SELECT count(*) FILTER (WHERE posting_date >= $2::date AND posting_date < $3::date)::int AS inside, count(*) FILTER (WHERE period = 0)::int AS opening FROM journal_entry WHERE entity_id = $1`, [e, newDay, oldDay]);
  const closed = await db.query(`SELECT count(*)::int AS n FROM fiscal_period WHERE entity_id = $1 AND period >= 1 AND status <> 'open'`, [e]);
  const signed = await require('../db').trySavepoint(db, () => require('./bank-rec-log').signedBefore(db, e, oldDay), 0); /* the sign-off table is bank-rec-log's alone (one-reader-tables) */
  return { chits: chits.rows[0].n, entries_in_window: entries.rows[0].inside, opening: entries.rows[0].opening, closed: closed.rows[0].n, signed_off: signed };
}

/** ACC-107: the latest posting day in this shop's journal as YYYY-MM-DD, or null when nothing is posted (journal_entry_date_idx answers it) */
async function lastPostedDay(db, e) {
  const queryResult = await db.query('SELECT max(posting_date) AS day FROM journal_entry WHERE entity_id = $1', [e]);
  return (queryResult.rows[0] && require('./books-engines').ymd(queryResult.rows[0].day)) || null;
}

module.exports = { POSTING_CHIT_SQL, lastPostedDay, startFacts: { keepLiveFrom, emptyFacts } };
