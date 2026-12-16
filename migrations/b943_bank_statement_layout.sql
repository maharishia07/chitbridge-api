-- b943_bank_statement_layout.sql — bank flow v2 (17 Dec 2026): the column layout an account's statements are read with is remembered in the Statements record.
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat (IF NOT EXISTS). One nullable column; no row is touched.
-- The api is correct BEFORE and AFTER this file runs: before it, a file is kept without its layout (lib/bank-statement-file.js checks schema.hasColumn) and the account list says layout null.
-- WHAT IT DOES. bank_statement_file.layout jsonb: { preset?: text, columns?: { date, description, debit, credit, amount, balance ...: column number or header word } }, the layout the owner read THIS file with.
--    The table is insert-only, so a layout is never edited: the account's layout is its NEWEST file's (api layoutsOf). Own migration by decision (16 Dec); it does not widen b872.
-- OWNER: lib/bank-statement-file.js. RLS: unchanged (the table keeps its rls_entity policy and its grants; a column adds none).
-- ROLL BACK: ALTER TABLE bank_statement_file DROP COLUMN IF EXISTS layout;
-- CHECK (read-only): SELECT count(*) = 1 AS ok FROM information_schema.columns WHERE table_name = 'bank_statement_file' AND column_name = 'layout';

BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE bank_statement_file ADD COLUMN IF NOT EXISTS layout jsonb CHECK (layout IS NULL OR (jsonb_typeof(layout) = 'object' AND pg_column_size(layout) <= 2000));
COMMENT ON COLUMN bank_statement_file.layout IS 'b943: the preset or column map this file was read with; the account''s layout is its newest file''s.';
COMMIT;
