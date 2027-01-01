-- RUN-2026-12-30-b994-pay-run-money.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte body of b994_pay_run_money.sql; run ONE of the two on a database, never both.
-- schema-lint: allow R8 byte-for-byte copy of b994_pay_run_money.sql: Athi runs ONE of the two on a database, never both
-- b994_pay_run_money.sql — who was paid what on a pay run, and which run replaces which (people; payroll piece 1e, 30 Dec 2026).
--
-- ⚠️ NOT RUN anywhere. cb-db reads it first (gate DB-79). Test boxes only; production is Athi's (Supabase SQL editor, AS postgres). Safe to repeat. It edits no row.
--    The api is correct BEFORE and AFTER this file runs: until then the reads ask neither the table nor the columns (schema.hasTable / hasColumn) and old request bodies answer as before.
-- NUMBER. b994, given by the coordinator (b992 and b993 are held by other work).
-- WHAT. (1) pay_run_line.run_id: the run's lasting id (NULL reads as the line's own entry_id). pay_run_line.replaces_entry_id: the entry this run takes the place of. Both nullable, no backfill (the guard refuses UPDATE).
--       (2) pay_run_money: a row per money entry, run, person and kind, and one more each time a payment is named further, told apart by the once-only key of that naming (naming_key). kind paid = money that left for this person; to_advance / from_advance = the part of it moved to, or back from, what the person owes (ledger_code).
--           Insert-only. A row whose entry is reversed stops counting by the reader's own join, so nothing is ever edited.
-- money-group: currency covers amount_minor
-- PRIVACY. Per-person pay. person_key and employee_id are copied from the run line, with no key to any person table: a person who leaves keeps their rows.
-- RETENTION. retain_until is at least the run line's (7 years). The ONE delete path stays ops.f_pay_run_line_purge(), widened here to both tables. ⚠️ Running b935 again would put back its one-table purge: run this file after it.
-- OWNER: lib/pay-run-money.js · tests/pay-run-money.test.cjs · cb-db for the gate.
-- ROLL BACK (only while pay_run_money is empty), inside BEGIN; SET LOCAL lock_timeout = '5s'; ... COMMIT; : run b935's CREATE OR REPLACE FUNCTION ops.f_pay_run_line_purge() again; DROP TABLE IF EXISTS pay_run_money; DROP INDEX IF EXISTS pay_run_line_run_idx, pay_run_line_one_redo;
--    ALTER TABLE pay_run_line DROP COLUMN IF EXISTS run_id, DROP COLUMN IF EXISTS replaces_entry_id; then restart the api.
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'two columns' AS what, count(*) = 2 AS ok FROM information_schema.columns WHERE table_name = 'pay_run_line' AND column_name IN ('run_id', 'replaces_entry_id')
--    UNION ALL SELECT 'RLS enabled and forced', (SELECT count(*) FROM pg_class WHERE relname = 'pay_run_money' AND relrowsecurity AND relforcerowsecurity) = 1
--    UNION ALL SELECT 'insert-only for cb_app', has_table_privilege('cb_app', 'pay_run_money', 'INSERT') AND NOT has_table_privilege('cb_app', 'pay_run_money', 'UPDATE') AND NOT has_table_privilege('cb_app', 'pay_run_money', 'DELETE')
--    UNION ALL SELECT 'insert-only trigger', EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'pay_run_money_insert_only' AND NOT tgisinternal)
--    UNION ALL SELECT 'key holds the naming', (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = to_regclass('public.pay_run_money') AND contype = 'p') LIKE '%naming_key%';
-- RLS: ENABLE + FORCE; policy on entity_id = the binding's app.current_entity, USING and WITH CHECK. cb_app SELECT, INSERT. cb_backup SELECT.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE pay_run_line ADD COLUMN IF NOT EXISTS run_id uuid NULL;
ALTER TABLE pay_run_line ADD COLUMN IF NOT EXISTS replaces_entry_id uuid NULL;
-- WHY: the entries of one run, by its lasting id
CREATE INDEX IF NOT EXISTS pay_run_line_run_idx ON pay_run_line (entity_id, run_id);
-- WHY: two redos of one entry cannot both land
CREATE UNIQUE INDEX IF NOT EXISTS pay_run_line_one_redo ON pay_run_line (entity_id, replaces_entry_id, person_key) WHERE replaces_entry_id IS NOT NULL;

-- an earlier form of the table is never run over (only a test database can hold one)
DO $$ BEGIN
  IF to_regclass('public.pay_run_money') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'pay_run_money' AND column_name = 'naming_key') THEN
    RAISE EXCEPTION 'b994 NOT RUN: an earlier form of pay_run_money is here (test database only): drop it and run again';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS pay_run_money (
  entity_id    uuid        NOT NULL,
  entry_id     uuid        NOT NULL,                 -- the journal entry that moved the money (a payment, or an advance journal), by value
  run_id       uuid        NOT NULL,                 -- the run's lasting id
  person_key   text        NOT NULL,                 -- copied from the run line, never worked out from a name
  employee_id  uuid        NOT NULL,              -- money is per person only for a person with an id; a line known by name alone has none
  kind         text        NOT NULL,
  amount_minor bigint      NOT NULL,
  currency     text        NOT NULL,                 -- ISO 4217: the money of amount_minor (CUR-1)
  ledger_code  text,                                 -- the person's advance ledger, on an advance move
  retain_until date        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  naming_key   text        NOT NULL DEFAULT 'entry',  -- the caller's once-only key for a naming; 'entry' for the rows written with their own entry
  PRIMARY KEY (entity_id, entry_id, run_id, person_key, kind, naming_key),
  CONSTRAINT pay_run_money_naming CHECK (length(naming_key) BETWEEN 1 AND 200),
  CONSTRAINT pay_run_money_kind CHECK (kind IN ('paid', 'to_advance', 'from_advance')),
  CONSTRAINT pay_run_money_amount CHECK (amount_minor > 0),
  CONSTRAINT pay_run_money_currency CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT pay_run_money_person CHECK (length(btrim(person_key)) > 0),
  CONSTRAINT pay_run_money_ledger CHECK (kind = 'paid' OR length(btrim(coalesce(ledger_code, ''))) > 0));
-- WHY: what has moved on one run
CREATE INDEX IF NOT EXISTS pay_run_money_run_idx ON pay_run_money (entity_id, run_id);

ALTER TABLE pay_run_money ENABLE ROW LEVEL SECURITY;  ALTER TABLE pay_run_money FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON pay_run_money;
CREATE POLICY own_rows ON pay_run_money FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON pay_run_money FROM PUBLIC, cb_app, cb_backup;
GRANT SELECT, INSERT ON pay_run_money TO cb_app;
REVOKE UPDATE, DELETE, TRUNCATE ON pay_run_money FROM cb_app; /* insert-only, said for itself: default privileges once handed these out (b765) */
GRANT SELECT ON pay_run_money TO cb_backup;
-- the same guard as the run lines: no UPDATE ever; a DELETE only of a past-retention row inside the purge's flag
DROP TRIGGER IF EXISTS pay_run_money_insert_only ON pay_run_money;
CREATE TRIGGER pay_run_money_insert_only BEFORE DELETE OR UPDATE ON pay_run_money FOR EACH ROW EXECUTE FUNCTION public.pay_run_line_guard();

CREATE OR REPLACE FUNCTION ops.f_pay_run_line_purge() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE removed integer; moved integer;
BEGIN
  -- own_rows grants no DELETE: the purge deletes only because its owner bypasses RLS. Without that it would delete 0 rows silently, so refuse loudly.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolbypassrls OR rolsuper)) THEN
    RAISE EXCEPTION 'ops.f_pay_run_line_purge needs an owner with BYPASSRLS or superuser (% has neither); it refuses to run rather than delete nothing.', current_user;
  END IF;
  PERFORM set_config('cb.pay_run_line_purge', 'on', true);
  DELETE FROM pay_run_line WHERE retain_until < current_date;
  GET DIAGNOSTICS removed = ROW_COUNT;
  DELETE FROM pay_run_money WHERE retain_until < current_date;
  GET DIAGNOSTICS moved = ROW_COUNT;
  PERFORM set_config('cb.pay_run_line_purge', 'off', true);
  RETURN removed + moved;
END $$;
REVOKE ALL ON FUNCTION ops.f_pay_run_line_purge() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.f_pay_run_line_purge() TO cb_ops;

COMMIT;
