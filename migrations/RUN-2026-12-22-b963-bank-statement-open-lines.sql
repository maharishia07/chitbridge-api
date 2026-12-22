-- RUN-2026-12-22-b963-bank-statement-open-lines.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte body of b963_bank_statement_open_lines.sql; run ONE of the two on a database, never both.
-- schema-lint: allow R8 byte-for-byte copy of b963_bank_statement_open_lines.sql: Athi runs ONE of the two on a database, never both

-- b963_bank_statement_open_lines.sql — how many lines of a kept statement still need an answer, kept by the SERVER (FW4-04, P2; lane fw4-02-second-bank-1222, 22 Dec 2026).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (gate DB-79, cb-db). Safe to repeat. It changes no existing row.
-- NUMBER. b963 follows b962 (highest on develop, 22 Dec 2026: attendance holds b961 and b962).
-- WHAT. (1) bank_statement_file_event.open_lines integer NULL: the number of lines of the file still to answer, as counted by the Bank page when it read the file (insert-only: each count is a new event row, the newest wins).
--       (2) the event check also names 'counted'.
--    The hub reads the newest count of each file from GET /bank/statement-files (open_lines: null = never counted, which the hub says as "Check the lines" and never as "Sign off").
-- BEFORE THE MIGRATION RUNS the api is correct: POST /bank/statement-files/:id/count is refused in words (503 STATEMENT_NOT_READY) and the list carries no open_lines key, so the web keeps its older reading.
-- OWNER: lib/bank-statement-file.js (noteLines, the list), lib/bank-statement-page.js (the page) · cb-finance · cb-db for the gate.
-- RLS / GRANTS: the event table already has RLS enabled and forced and the insert-only rule; ADD COLUMN adds none and touches none.
-- ROLL BACK: DELETE is refused on the event table, so roll back only before the first count: BEGIN; ALTER TABLE bank_statement_file_event DROP COLUMN open_lines; ALTER TABLE bank_statement_file_event DROP CONSTRAINT IF EXISTS bank_statement_file_event_event_check; ALTER TABLE bank_statement_file_event ADD CONSTRAINT bank_statement_file_event_event_check CHECK (event IN ('added', 'read', 'downloaded', 'undone')); COMMIT;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'open_lines exists, integer, nullable' AS what, (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'bank_statement_file_event' AND column_name = 'open_lines' AND is_nullable = 'YES' AND data_type = 'integer') = 1 AS ok
--    UNION ALL SELECT 'event check names counted', (SELECT count(*) FROM pg_constraint WHERE conname = 'bank_statement_file_event_event_check' AND pg_get_constraintdef(oid) LIKE '%counted%') = 1
--    UNION ALL SELECT 'RLS still enabled and forced on the event table', (SELECT count(*) FROM pg_class WHERE oid = 'public.bank_statement_file_event'::regclass AND relrowsecurity AND relforcerowsecurity) = 1;
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE bank_statement_file_event ADD COLUMN IF NOT EXISTS open_lines integer CHECK (open_lines IS NULL OR open_lines >= 0);
ALTER TABLE bank_statement_file_event DROP CONSTRAINT IF EXISTS bank_statement_file_event_event_check;
ALTER TABLE bank_statement_file_event ADD CONSTRAINT bank_statement_file_event_event_check CHECK (event IN ('added', 'read', 'downloaded', 'undone', 'counted'));
COMMIT;
