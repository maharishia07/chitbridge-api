-- RUN-2026-12-27-b978-chit-header-order-links.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte body of b978_chit_header_order_links.sql; run ONE of the two on a database.
-- FOR ATHI, in plain words.
--   WHAT IT DOES: lets the database find the papers of one order (bills, delivery notes) directly, instead of reading every paper of the shop. No figure, paper or stock count changes.
--   WHILE IT RUNS: sending and billing wait, and so does opening any list of papers. Run it at a quiet time. If the database is busy it gives up after 5 seconds, changes nothing, and can be run again.
--   HOW LONG: on a test server with 65,745 paper rows the table was locked for 4.2 and 4.9 seconds (two runs): 2.6 to 2.8 s adding the columns, 0.2 s the two indexes, 1.3 to 1.7 s the ANALYZE.
--             That server ran without waiting for the disk (fsync off), so allow more on the live database: expect sending and billing to wait for some seconds.
--   HOW TO GO BACK: run ALTER TABLE chit_header DROP COLUMN IF EXISTS order_from, DROP COLUMN IF EXISTS against_chit; then restart the api.
--
-- schema-lint: allow R8 byte-for-byte copy of b978_chit_header_order_links.sql: Athi runs ONE of the two on a database, never both

-- b978_chit_header_order_links.sql — OPS-142: a paper's order (business_json order.from) and what it is against (against.chit_id) as columns an index can serve under row security.
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat. It changes no value: the two columns are computed by the database from business_json.
--    The api must check the columns are there and behave as before while they are not.
-- WHY COLUMNS. Under row security the app role cannot search an index on business_json -> ... ->> ... (those operators are not leakproof), so an expression index would cost writes and serve nothing.
--    A stored column compared with = is searchable.
-- LOCK. Adding the columns REWRITES chit_header: no chit can be read or written until COMMIT. Seconds at today's size; run it when quiet. It waits at most 5 s to get the lock.
-- OWNER: cb-operations (lib/stock-handover) · cb-db for the gate (DB-79).
-- ROLL BACK: ALTER TABLE chit_header DROP COLUMN IF EXISTS order_from, DROP COLUMN IF EXISTS against_chit; (their indexes go with them), then restart the api.
-- CHECK (read-only, must read ok = true):
--    SELECT 'two columns and two indexes' AS what,
--           (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'chit_header' AND column_name IN ('order_from', 'against_chit') AND is_generated = 'ALWAYS') = 2
--       AND (SELECT count(*) FROM pg_indexes WHERE tablename = 'chit_header' AND indexname IN ('chit_header_order_from_ix', 'chit_header_against_ix')) = 2 AS ok;

BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE chit_header
  ADD COLUMN IF NOT EXISTS order_from text GENERATED ALWAYS AS (business_json -> 'order' ->> 'from') STORED,
  ADD COLUMN IF NOT EXISTS against_chit text GENERATED ALWAYS AS (business_json #>> '{against,chit_id}') STORED;
CREATE INDEX IF NOT EXISTS chit_header_order_from_ix ON chit_header (entity_id, order_from) WHERE order_from IS NOT NULL;
CREATE INDEX IF NOT EXISTS chit_header_against_ix ON chit_header (entity_id, against_chit) WHERE against_chit IS NOT NULL;
ANALYZE chit_header;
COMMIT;
