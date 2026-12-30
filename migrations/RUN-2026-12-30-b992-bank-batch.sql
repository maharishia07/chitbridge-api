-- b992_bank_batch.sql — batch upload of a bank statement: the server works through a kept file (Athi 30 Dec 2026; lane batch-1230).
-- schema-lint: allow R8 byte-for-byte copy of b992_bank_batch.sql: replayed after it the lint sees its indexes twice; Athi runs ONE of the two on a database, never both
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), a test box's own database first. Safe to repeat. It changes no existing row.
--    The api is correct BEFORE and AFTER this file runs: with no tables, or without BOOKS_BANK_BATCH=1, the batch door answers { on: false } and nothing else changes.
-- NUMBER. b992 (given by the coordinator).
-- money-group: currency covers amount_minor
-- WHAT. (1) bank_batch: one kept statement file being worked through: who started it (and under which grant), running / paused / finished / stopped, and the lease of the server that holds it.
--       (2) bank_batch_line: the lines the SERVER read from the kept file, one row each: its key, figure and where it stands (todo · added · there · wait). The line's words stay in the kept file and here for the person to read.
--       (3) ops.f_bank_batches_due(): which shops have a running batch (ids only), so the server's loop asks only those. Same shape as ops.f_books_enabled.
-- PRIVACY. RLS by business on both tables. RETENTION: they go with the business (cascade).
-- OWNER: lib/bank-batch.js · cb-finance, cb-db for the gate (DB-79).
-- ROLL BACK, then restart the api: DROP FUNCTION IF EXISTS ops.f_bank_batches_due(); DROP TABLE IF EXISTS bank_batch_line; DROP TABLE IF EXISTS bank_batch;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'RLS enabled and forced' AS what, bool_and(relrowsecurity AND relforcerowsecurity) AS ok FROM pg_class WHERE oid IN ('public.bank_batch'::regclass, 'public.bank_batch_line'::regclass)
--    UNION ALL SELECT 'cb_app may read, add and change, never delete', has_any_column_privilege('cb_app', 'bank_batch', 'UPDATE') AND has_any_column_privilege('cb_app', 'bank_batch_line', 'UPDATE') AND has_function_privilege('cb_app', 'ops.f_bank_batches_due()', 'EXECUTE') AND NOT has_table_privilege('cb_app', 'bank_batch', 'DELETE') AND NOT has_table_privilege('cb_app', 'bank_batch_line', 'DELETE')
--    UNION ALL SELECT 'backup reads', has_table_privilege('cb_backup', 'bank_batch', 'SELECT') AND has_table_privilege('cb_backup', 'bank_batch_line', 'SELECT');

BEGIN;
SET LOCAL lock_timeout = '5s';
-- an earlier, unreleased form of these tables (a test database only) would be passed over without a word by IF NOT EXISTS: stop loudly instead, nothing changed
DO $$ BEGIN
  IF (to_regclass('public.bank_batch') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.bank_batch') AND attname = 'total_lines' AND NOT attisdropped))
     OR (to_regclass('public.bank_batch_line') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.bank_batch_line') AND attname = 'currency' AND NOT attisdropped)) THEN
    RAISE EXCEPTION 'b992 NOT RUN: an earlier form of bank_batch / bank_batch_line is in this database. On a test database: DROP TABLE bank_batch_line; DROP TABLE bank_batch; then run this file again. Nothing was changed.';
  END IF;
END $$;

/* the key an account reference needs: a plain key on account_id is checked without row security and would accept another shop's account (the same index b988 makes) */
CREATE UNIQUE INDEX IF NOT EXISTS ledger_account_entity_account_uq ON public.ledger_account (entity_id, account_id);

CREATE TABLE IF NOT EXISTS bank_batch (
  entity_id     uuid        NOT NULL,
  id            uuid        NOT NULL DEFAULT gen_random_uuid(),
  account_id    uuid        NOT NULL,
  account_code  text        NOT NULL CHECK (char_length(account_code) <= 20),
  currency      text        NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  source        text        NOT NULL DEFAULT 'file' CHECK (source IN ('file', 'bank')),   -- 'bank': lines read from a bank, later
  file_id       uuid,                                                                     -- the kept statement the lines were read from
  file_name     text        NOT NULL CHECK (char_length(file_name) <= 200),
  total_lines   integer     NOT NULL CHECK (total_lines > 0 AND total_lines <= 10000),
  state         text        NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'paused', 'finished', 'stopped')),
  why           text        CHECK (why IS NULL OR char_length(why) <= 300),               -- why it was paused by the server, in words
  by_id         uuid        NOT NULL,
  by_name       text,
  grant_id      uuid,                                                                     -- set when that person acts for a firm
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  lease_until   timestamptz,                                                              -- the server working on it; lapses after a crash
  turn_at       timestamptz,                                                              -- its last turn: the longest waiting goes next
  CONSTRAINT bank_batch_pkey PRIMARY KEY (entity_id, id)
);
-- the keys stand outside CREATE TABLE (a table already there would skip them without a word) and are added only when missing (a re-run takes no lock on identities)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_batch_entity_fkey' AND conrelid = 'public.bank_batch'::regclass) THEN
    ALTER TABLE public.bank_batch ADD CONSTRAINT bank_batch_entity_fkey FOREIGN KEY (entity_id) REFERENCES public.identities (identity_id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_batch_account_fkey' AND conrelid = 'public.bank_batch'::regclass) THEN
    ALTER TABLE public.bank_batch ADD CONSTRAINT bank_batch_account_fkey FOREIGN KEY (entity_id, account_id) REFERENCES public.ledger_account (entity_id, account_id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS bank_batch_account ON bank_batch (entity_id, account_id);
CREATE INDEX IF NOT EXISTS bank_batch_list ON bank_batch (entity_id, created_at DESC);
-- one unfinished batch of a kept file at a time
CREATE UNIQUE INDEX IF NOT EXISTS bank_batch_file_open ON bank_batch (entity_id, file_id) WHERE state IN ('running', 'paused');

CREATE TABLE IF NOT EXISTS bank_batch_line (
  entity_id     uuid        NOT NULL,
  batch_id      uuid        NOT NULL,
  n             integer     NOT NULL,
  ref           text        NOT NULL CHECK (ref LIKE 'bank:%' AND char_length(ref) <= 80),
  line_date     date        NOT NULL,
  side          text        NOT NULL CHECK (side IN ('in', 'out')),
  amount_minor  bigint      NOT NULL CHECK (amount_minor > 0),
  currency      text        NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  description   text        CHECK (char_length(description) <= 500),
  reference     text        CHECK (char_length(reference) <= 140),
  state         text        NOT NULL DEFAULT 'todo' CHECK (state IN ('todo', 'added', 'there', 'wait')),
  reason        text        CHECK (reason IS NULL OR char_length(reason) <= 60),
  tries         smallint    NOT NULL DEFAULT 0,
  entry_id      uuid,
  done_at       timestamptz,
  CONSTRAINT bank_batch_line_pkey PRIMARY KEY (entity_id, batch_id, n)
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_batch_line_batch_fkey' AND conrelid = 'public.bank_batch_line'::regclass) THEN
    ALTER TABLE public.bank_batch_line ADD CONSTRAINT bank_batch_line_batch_fkey FOREIGN KEY (entity_id, batch_id) REFERENCES public.bank_batch (entity_id, id) ON DELETE CASCADE;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS bank_batch_line_state ON bank_batch_line (entity_id, batch_id, state, n);

ALTER TABLE bank_batch ENABLE ROW LEVEL SECURITY;  ALTER TABLE bank_batch FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rls_entity ON bank_batch;
CREATE POLICY rls_entity ON bank_batch FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
ALTER TABLE bank_batch_line ENABLE ROW LEVEL SECURITY;  ALTER TABLE bank_batch_line FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rls_entity ON bank_batch_line;
CREATE POLICY rls_entity ON bank_batch_line FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);

REVOKE ALL ON bank_batch, bank_batch_line FROM PUBLIC;
REVOKE ALL ON bank_batch, bank_batch_line FROM cb_app;
REVOKE ALL ON bank_batch, bank_batch_line FROM cb_backup;
GRANT SELECT, INSERT ON bank_batch, bank_batch_line TO cb_app;
GRANT UPDATE (state, why, finished_at, lease_until, turn_at) ON bank_batch TO cb_app;
GRANT UPDATE (state, reason, tries, entry_id, done_at) ON bank_batch_line TO cb_app;
GRANT SELECT ON bank_batch, bank_batch_line TO cb_backup;

DROP FUNCTION IF EXISTS ops.f_bank_batches_due();
CREATE OR REPLACE FUNCTION ops.f_bank_batches_due() RETURNS TABLE(entity_id uuid)
  LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
  AS $$ SELECT b.entity_id FROM bank_batch b WHERE b.state = 'running' GROUP BY b.entity_id ORDER BY min(COALESCE(b.turn_at, b.created_at)) $$;
REVOKE ALL ON FUNCTION ops.f_bank_batches_due() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.f_bank_batches_due() TO cb_app;

COMMIT;
