-- b991_journal_line_note.sql — a description on each line of a journal entry (auditor requirement 11).
--
-- ⚠️ NOT RUN anywhere. cb-db reads it first (gate DB-79). Test boxes only; production is Athi's (Supabase SQL editor, AS postgres).
-- WHY. A journal entry holds one narration; a person writing a journal of several lines has no place to say what each line is. No column of journal_line holds words (cost_centre, counter_id, outlet_id and
--      offer_id are ids of other things).
-- WHAT. One nullable column journal_line.note (text, at most 200 characters). No default, no index, no backfill: every posted line reads NULL, which shows nothing.
-- ORDER. Any time: an api that does not know the column never writes it; the api that does asks for the column before it writes (hasColumn, as tax_code b945 and offer_id b928).
-- LOOKED AT (DISCIPLINES 4a): journal_line is insert-only (books_insert_only): ADD COLUMN is not an UPDATE. Table grants and RLS cover the new column as they are.
-- RE-RUN is safe. LOCK. lock_timeout 5s.
-- ROLL BACK (loses the words): BEGIN; SET LOCAL lock_timeout = '5s'; ALTER TABLE public.journal_line DROP COLUMN IF EXISTS note; COMMIT;  then restart the api (it remembers that the column was there).
-- CHECK (read-only, must read ok = true):
--    SELECT 'column exists, text, nullable' AS what, count(*) = 1 AS ok FROM information_schema.columns WHERE table_name = 'journal_line' AND column_name = 'note' AND data_type = 'text' AND is_nullable = 'YES'
--    UNION ALL SELECT 'length check', count(*) = 1 FROM pg_constraint WHERE conname = 'journal_line_note_short';
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.journal_line ADD COLUMN IF NOT EXISTS note text NULL;
ALTER TABLE public.journal_line DROP CONSTRAINT IF EXISTS journal_line_note_short;
ALTER TABLE public.journal_line ADD CONSTRAINT journal_line_note_short CHECK (note IS NULL OR char_length(note) <= 200) NOT VALID;
COMMIT;
