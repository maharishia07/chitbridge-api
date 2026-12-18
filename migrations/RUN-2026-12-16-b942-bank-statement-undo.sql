-- RUN-2026-12-16-b942-bank-statement-undo.sql (same text as b942; Athi runs it AS postgres in the SQL editor, SIT first, then production; never run by an agent)
-- b942_bank_statement_undo.sql — "Undo this statement" (Athi-approved bank flow, 16 Dec 2026, lane bank-undo-1216).
-- WHAT  (1) journal_entry.file_id: the kept statement file an entry was posted FROM (nullable; written at insert, the table is insert-only; an entry made before this file runs stays unlinked).
--       (2) bank_statement_file_event.event may now say 'undone' (the file's entries were reversed, who and when; the file row itself is never touched).
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat (IF NOT EXISTS, DROP CONSTRAINT IF EXISTS). No row is touched; no table is created, so RLS is unchanged (b872: ENABLE + FORCE + rls_entity on both
--       tables, cb_app SELECT and INSERT only). The api is correct BEFORE and AFTER: before it, POST /bank/statements/:file_id/undo answers 503 BOOKS_NOT_MIGRATED in words and posting simply writes no file_id.
-- LOOKED AT (DISCIPLINES 4a): journal_entry grant_id (b866) and by_name/by_firm (b871) are the same pattern (a nullable column added to the insert-only table, written on the SAME insert). Free number: b941 is the highest on origin/develop, no open branch uses b942+.
-- OWNER: lib/bank-statement-undo.js (the writer of the undo), lib/books-store.js insertEntry (writes file_id).
-- ROLL BACK (nothing depends on them once no undo has run; after an undo the 'undone' rows must go first):
--    DELETE is refused on the event table; so roll back only before the first undo: ALTER TABLE journal_entry DROP COLUMN IF EXISTS file_id; 
--    and re-add the old CHECK ('added','read','downloaded').
-- CHECK (read-only, all-true block; every row must read ok = true):
--    SELECT 'journal_entry.file_id exists' AS what, count(*) = 1 AS ok FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'journal_entry' AND column_name = 'file_id'
--    UNION ALL SELECT 'event check names undone', count(*) = 1 FROM pg_constraint WHERE conname = 'bank_statement_file_event_event_check' AND pg_get_constraintdef(oid) LIKE '%undone%'
--    UNION ALL SELECT 'file_id points at the kept file', count(*) = 1 FROM pg_constraint WHERE conname = 'journal_entry_file_id_fkey'
--    UNION ALL SELECT 'file_id index', count(*) = 1 FROM pg_indexes WHERE tablename = 'journal_entry' AND indexname = 'journal_entry_file_idx'
--    UNION ALL SELECT 'RLS still enabled and forced on the two statement tables', count(*) = 2 FROM pg_class WHERE oid IN ('public.bank_statement_file'::regclass, 'public.bank_statement_file_event'::regclass) AND relrowsecurity AND relforcerowsecurity;
-- RLS: no new table. journal_entry already has its entity policy; the new column rides it.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE journal_entry ADD COLUMN IF NOT EXISTS file_id uuid;
ALTER TABLE journal_entry DROP CONSTRAINT IF EXISTS journal_entry_file_id_fkey;
ALTER TABLE journal_entry ADD CONSTRAINT journal_entry_file_id_fkey FOREIGN KEY (file_id) REFERENCES bank_statement_file (id);
-- WHY: the undo reads "every live entry of this file" by (entity_id, file_id); most entries have none, so the index holds only the linked ones
CREATE INDEX IF NOT EXISTS journal_entry_file_idx ON journal_entry (file_id, entity_id) WHERE file_id IS NOT NULL;
COMMENT ON COLUMN journal_entry.file_id IS 'b942: the kept bank statement file this entry was posted from (null for every entry made before b942 and for entries not posted from a file); an undo of the file reverses exactly these';

ALTER TABLE bank_statement_file_event DROP CONSTRAINT IF EXISTS bank_statement_file_event_event_check;
ALTER TABLE bank_statement_file_event ADD CONSTRAINT bank_statement_file_event_event_check CHECK (event IN ('added', 'read', 'downloaded', 'undone'));


COMMIT;
