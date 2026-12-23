-- RUN-2026-12-22-b959-posted-date-lodged-on.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte body of b959_posted_date_lodged_on.sql; run ONE of the two on a database, never both.
-- schema-lint: allow R8 byte-for-byte copy of b959_posted_date_lodged_on.sql: Athi runs ONE of the two on a database, never both

-- schema-lint: allow R4 source_posted_at is the SOURCE file's own clock (Xero Posted Date carries no zone): timestamptz would invent an instant nobody gave; read as a date and minute, never compared with an instant
-- b959_posted_date_lodged_on.sql — two stored facts, data only, no figure reads them yet (lane posted-date-1222, 22 Dec 2026; Athi's decision of 22 Dec: a cash-basis GST receipt reversed after its period was lodged reports in the period POSTED).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (gate DB-79, cb-db). Safe to repeat. It changes no existing row and no existing column.
-- NUMBER. b959 follows b958 (highest on develop, 22 Dec 2026).
-- WHAT. (1) journal_entry.source_posted_at — the day (and minute, when their file says it) the SOURCE system posted a moved-in journal: Xero's "Posted Date" column of the journal export. NULL = the file did not say (every entry
--    that exists today; every QuickBooks file: its journal export carries no such column). timestamp WITHOUT time zone: the file carries no zone, and a date-only file reads as that day at 00:00. Never guessed, never defaulted to the
--    journal's own date. journal_entry is insert-only (books_insert_only), so the value rides on the SAME insert (lib/books-source-posted.js); an entry already moved in is a duplicate and keeps NULL.
--    (2) fiscal_period.lodged_on — the day the OWNER says the return covering this month was lodged. NULL = not said. Nothing in this migration sets it: no backfill, never inferred from a tax close ("Prepared, not lodged")
--    or from locked_at. A year closed with the owner's word "returns lodged outside the books" is still read from its reason (books-year-past.lodgedRow); this column is the DAY, which that word never carried.
-- BEFORE THE MIGRATION RUNS the api is correct: lib/books-source-posted.ready() and lib/books-lodged-mark.ready() read the schema; until then nothing is stored and the readers answer "not said".
-- OWNER: lib/books-source-posted.js (cb-connect) · lib/books-lodged-mark.js (cb-accounting) · cb-db for the gate.
-- RLS / GRANTS: both tables already have RLS enabled and forced and their own grants; ADD COLUMN adds none and touches none (cb_app keeps no DELETE on either).
-- ROLL BACK: BEGIN; ALTER TABLE journal_entry DROP COLUMN source_posted_at; ALTER TABLE fiscal_period DROP COLUMN lodged_on; COMMIT;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'journal_entry.source_posted_at exists, nullable, no default' AS what, (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'journal_entry' AND column_name = 'source_posted_at' AND is_nullable = 'YES' AND column_default IS NULL AND data_type = 'timestamp without time zone') = 1 AS ok
--    UNION ALL SELECT 'fiscal_period.lodged_on exists, nullable, no default', (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'fiscal_period' AND column_name = 'lodged_on' AND is_nullable = 'YES' AND column_default IS NULL AND data_type = 'date') = 1
--    UNION ALL SELECT 'RLS still forced on both', (SELECT count(*) FROM pg_class WHERE relname IN ('journal_entry', 'fiscal_period') AND relrowsecurity AND relforcerowsecurity) = 2
--    UNION ALL SELECT 'cb_app has no DELETE on either table', NOT has_table_privilege('cb_app', 'public.journal_entry', 'DELETE') AND NOT has_table_privilege('cb_app', 'public.fiscal_period', 'DELETE');
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE journal_entry ADD COLUMN IF NOT EXISTS source_posted_at timestamp without time zone;
ALTER TABLE fiscal_period ADD COLUMN IF NOT EXISTS lodged_on date;
COMMENT ON COLUMN journal_entry.source_posted_at IS 'b959 — when the source system (Xero: Posted Date) posted a moved-in journal; NULL = not said. Data only: no figure reads it yet.';
COMMENT ON COLUMN fiscal_period.lodged_on IS 'b959 — the day the owner says the return covering this month was lodged; NULL = not said. Never inferred; data only: no figure reads it yet.';
COMMIT;
