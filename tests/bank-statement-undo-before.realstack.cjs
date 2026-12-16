'use strict';
/**
 * tests/bank-statement-undo-before.realstack.cjs - the same file as bank-statement-undo.realstack.cjs, run for the world BEFORE b942 (the column journal_entry.file_id is dropped in the THROWAWAY database only).
 * OWNS      the proof that, before b942 has run, a posting with a statement id still posts (no link) and POST /bank/statements/:file_id/undo answers 503 BOOKS_NOT_MIGRATED in words, nothing reversed
 * FAILS WHEN  the undo answers anything but 503 before the migration, or the posting door breaks without the column
 * Run:      as the main file (DATABASE_URL as cb_app, ADMIN_DATABASE_URL on the same throwaway database); run the main file, then this one.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
process.env.UNDO_SCHEMA = 'before';
require('./bank-statement-undo.realstack.cjs');
