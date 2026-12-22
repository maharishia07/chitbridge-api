// @stage tested
// @stage-note [BOOKS · MOVE IN · POSTED DATE] a moved-in journal keeps the day its SOURCE system posted it (Xero "Posted Date"), beside the journal's own date. Stored and readable; no figure reads it yet.
'use strict';
/**
 * lib/books-source-posted.js — WHEN THE SOURCE SYSTEM POSTED A MOVED-IN JOURNAL (b959, lane posted-date-1222; the owner's decision of 22 Dec: a cash-basis GST receipt reversed after its period was lodged reports in the period POSTED).
 * OWNER     cb-connect
 * RISK      money (a stored fact a later rule reads; this file changes no figure)
 * OWNS      postedAtOf(text) (their cell → 'YYYY-MM-DD' | 'YYYY-MM-DD HH:MM' | null) · within(postedAt, run) · column(values) (the source_posted_at column of the ONE entry insert) · readMany(db, entity, entryIds) (the reader) · ready()
 * CALLED BY lib/move-in-ledger.js (postedAtOf in the plan, within around the post) · lib/books-store.js optionalEntryColumns (column)
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * FLOW      their "Posted Date" cell ──▶ postedAtOf (never guessed, never the journal's own date) ──▶ within(…) ──▶ Books.postEntry ──▶ insertEntry appends the column ──▶ journal_entry.source_posted_at (insert-only)
 * ⭐ A side channel because Books.postEntry hands the insert nothing about the source; the same shape as books-item-stamp. QuickBooks' journal export carries no such column: its journals keep NULL ("not said").
 *   Before b959 runs ready() is false and nothing changes. A journal already moved in is a duplicate (source_ref) and keeps what it has.
 */
const { AsyncLocalStorage } = require('async_hooks');
const named = new AsyncLocalStorage();
const DAY_AND_MINUTE = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2}))?/;

const ready = async () => require('./schema').hasColumn('journal_entry', 'source_posted_at');

/** their cell → 'YYYY-MM-DD' (a date-only cell) | 'YYYY-MM-DD HH:MM' | null (blank, not a real day, or a layout this does not read: never guessed) */
function postedAtOf(text) {
  const day = require('./move-in').isoDate(text),
    clock = DAY_AND_MINUTE.exec(String(text == null ? '' : text).trim());
  if (!day) return null;
  const hour = clock && clock[2] !== undefined ? Number(clock[2]) : null,
    minute = clock && clock[3] !== undefined ? Number(clock[3]) : null;
  if (hour === null) return day;
  return hour < 24 && minute < 60 ? day + ' ' + clock[2] + ':' + clock[3] : day;
}

/** a stored posted day or day-and-minute ('YYYY-MM-DD' or 'YYYY-MM-DD HH:MM') → its day, or null: the one reader for a rule that compares days */
const dayOf = (stamp) => { const hit = DAY_AND_MINUTE.exec(String(stamp == null ? '' : stamp).trim()); return hit ? hit[1] : null; };

/** run `run` with `postedAt` named for the entry header it writes (null names nothing) */
const within = (postedAt, run) => named.run(postedAt || null, run);

/** the extra insert column when a posted date is named and b959 has run; pushes its value → { columns, marks } */
async function column(values) {
  const postedAt = named.getStore();
  if (!postedAt || !(await ready())) return { columns: '', marks: '' };
  values.push(postedAt);
  return { columns: ', source_posted_at', marks: ',$' + values.length + '::timestamp' };
}

/** the stored posted dates of some entries → Map entry_id → 'YYYY-MM-DD HH:MM' | null (an entry with none, or before b959, reads null) */
async function readMany(db, entity, entryIds) {
  const out = new Map((entryIds || []).map((id) => [String(id), null]));
  if (!out.size || !(await ready())) return out;
  const found = await db.query(
    `SELECT entry_id, to_char(source_posted_at, 'YYYY-MM-DD HH24:MI') AS posted_at FROM journal_entry WHERE entity_id = $1 AND entry_id = ANY($2::uuid[]) AND source_posted_at IS NOT NULL`,
    [entity, Array.from(out.keys())]
  );
  found.rows.forEach((row) => out.set(String(row.entry_id), row.posted_at));
  return out;
}

module.exports = { ready, postedAtOf, dayOf, within, column, readMany };
