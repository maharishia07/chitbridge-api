-- b935_pay_run_line.sql — the per-person lines of an imported pay run (PPL-52, people; REQUIREMENT-PAYROLL-MIN M3 door A; coordinator decision 7 Dec 2026).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat (IF NOT EXISTS / DROP POLICY IF EXISTS). It touches no row of any existing table.
--    The api is correct BEFORE and AFTER this file runs: until it runs, a pay run with staff lines is refused in words (schema.hasTable decides, never a 500); the totals-only pay run is unchanged.
-- NUMBER. api develop ends at b931 (checked 7 Dec 2026); b932-b934 are reserved (employee_pay, pay_item, leave: PM/PLAN-LEAVE-PAYROLL-BUILD-2026-12-05.md) → b935. Rename before landing if another round took it.
-- LOOKED AT (DISCIPLINES 4a): journal_entry (no payload column: baseline 4006-4026), the books' insert-only tables, b925 (the RLS pattern), b854 (a column added by file for the books).
-- WHAT IT IS. pay_run_line: one row per person per posted pay run, written in the SAME transaction as the journal entry by lib/pay-run-staff.js (the only writer). Insert-only, like the books:
--    a wrong run is reversed (the reversal entry), never edited. The journal stays ONE summary entry; these rows are what a payslip, a year to date and the overlap check read.
--    PRIVACY: per-person pay is personal. Nothing reads this table yet; the reader that comes (payslip) must sit behind the owner-or-accountant gate and log access with code + request_id.
-- MONEY (CUR-1, amended 22 Dec 2026 before it was ever run): every figure of a row is in the run's own currency, `currency` (ISO 4217, NOT NULL), written from the journal entry's currency by lib/pay-run-staff.js store().
-- money-group: currency covers gross_minor, withheld_minor, super_minor, deductions_minor, net_minor
--    If a SIT box already ran an earlier version, just run this file again: it adds the columns and swaps the amounts CHECK (AMENDED 22 Dec 2026, PAY-DED-1, before it ever ran in production).
-- DEDUCTIONS (PAY-DED-1, AMENDED 22 Dec 2026): `deductions_minor` = post-tax amounts held back from the person's pay (a union fee, a loan repayment, child support): Fair Work Regulations 2009 reg 3.33(1)(c), 3.46(2). `net_minor` is the TAKE-HOME = gross - withheld - deductions,
--    the same figure the journal credits to wages payable. `deduction_items` names each one: [{label, amount_minor}], the sum must equal deductions_minor (pay_run_line_items_sum, below). Pre-tax salary sacrifice is NOT here: it reduces gross_minor already.
--    Each deduction is posted to its own liability (ledger role deductions_payable, engines AU pack 1.0.18), never to PAYG withholding payable.
-- OWNER: lib/pay-run-staff.js · tests/pay-run-staff.test.cjs · cb-db for the gate (DB-79), cb-compliance for the privacy points.
-- RETENTION: payroll records are kept 7 years (Fair Work Regulations 2009, note before reg 3.31; docs AU-PAYROLL-ROWS-VERIFIED.md): retain_until = period_to + 7 years; the ONLY delete is ops.f_pay_run_line_purge() (cb_ops), rows past retain_until; purge_test_entities skips the table.
-- FOR ATHI: run this file AS postgres (it must own the purge function). The function refuses to run without bypass: if its owner has neither BYPASSRLS nor superuser it raises, it never silently deletes 0 rows.
-- ROLL BACK (nothing else reads it): DROP FUNCTION IF EXISTS ops.f_pay_run_line_purge(); DROP TABLE IF EXISTS pay_run_line; DROP FUNCTION IF EXISTS public.pay_run_line_guard(); DROP FUNCTION IF EXISTS public.pay_run_line_items_sum(jsonb);
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'RLS enabled and forced' AS what, (SELECT count(*) FROM pg_class WHERE relname = 'pay_run_line' AND relrowsecurity AND relforcerowsecurity) = 1 AS ok
--    UNION ALL SELECT 'insert-only for cb_app', has_table_privilege('cb_app', 'pay_run_line', 'INSERT') AND NOT has_table_privilege('cb_app', 'pay_run_line', 'UPDATE') AND NOT has_table_privilege('cb_app', 'pay_run_line', 'DELETE')
--    UNION ALL SELECT 'purge function is definer, no PUBLIC execute', EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'ops' AND p.proname = 'f_pay_run_line_purge' AND p.prosecdef) AND NOT has_function_privilege('public', 'ops.f_pay_run_line_purge()', 'EXECUTE')
--    UNION ALL SELECT 'insert-only trigger', EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'pay_run_line_insert_only' AND NOT tgisinternal)
--    UNION ALL SELECT 'deductions columns and the items-sum function', (SELECT count(*) FROM information_schema.columns WHERE table_name = 'pay_run_line' AND column_name IN ('deductions_minor', 'deduction_items')) = 2 AND to_regprocedure('public.pay_run_line_items_sum(jsonb)') IS NOT NULL
--    UNION ALL SELECT 'two indexes and the unique key', (SELECT count(*) FROM pg_indexes WHERE tablename = 'pay_run_line' AND indexname IN ('pay_run_line_person_idx', 'pay_run_line_period_idx', 'pay_run_line_person_once')) = 3;
-- RLS: ENABLE + FORCE; policy on entity_id = the binding's app.current_entity, USING and WITH CHECK. cb_app SELECT, INSERT. cb_backup SELECT. cb_ops EXECUTE on the purge function only.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- the sum of a deduction breakdown: NULL (the CHECK reads NULL as refused: COALESCE(... , false)) unless it is a list of {label (1 to 60 characters), amount_minor (a whole number, not negative)}; [] sums to 0
CREATE OR REPLACE FUNCTION public.pay_run_line_items_sum(items jsonb) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN jsonb_typeof(items) <> 'array' THEN NULL
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(items) e
                  WHERE jsonb_typeof(e) <> 'object' OR jsonb_typeof(e -> 'label') IS DISTINCT FROM 'string' OR length(btrim(e ->> 'label')) NOT BETWEEN 1 AND 60
                     OR jsonb_typeof(e -> 'amount_minor') IS DISTINCT FROM 'number' OR (e ->> 'amount_minor') !~ '^[0-9]{1,15}$') THEN NULL
    ELSE (SELECT COALESCE(sum((e ->> 'amount_minor')::bigint), 0) FROM jsonb_array_elements(items) e)
  END $$;

CREATE TABLE IF NOT EXISTS pay_run_line (
  line_id       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id     uuid        NOT NULL,
  entry_id      uuid        NOT NULL,                 -- the journal entry of the run (by value; the books are insert-only, so no FK is needed to keep it)
  employee_id   uuid,                             -- the person's own id when the import carried one (cannot be backfilled later); person_key stays the duplicate/overlap key
  person_key    text        NOT NULL,                 -- the trimmed, lower-cased person id, else name: the ONE key the duplicate and overlap checks use
  person_name   text        NOT NULL,
  class         text        NOT NULL DEFAULT 'wages', -- wages | salary, as the entry's debit class
  period_from   date        NOT NULL,
  period_to     date        NOT NULL,
  currency      text        NOT NULL,                 -- ISO 4217: the money of the four figures below (CUR-1)
  gross_minor   bigint      NOT NULL,
  withheld_minor bigint     NOT NULL,                 -- the payroll tool's figure: nothing here is calculated
  super_minor   bigint      NOT NULL DEFAULT 0,
  deductions_minor bigint   NOT NULL DEFAULT 0,       -- post-tax amounts held back (PAY-DED-1); not tax: posted to deductions_payable
  deduction_items jsonb     NOT NULL DEFAULT '[]'::jsonb, -- [{label, amount_minor}] adding up to deductions_minor
  net_minor     bigint      NOT NULL,                 -- the TAKE-HOME: gross - withheld - deductions
  retain_until  date        NOT NULL,                 -- period_to + 7 years: the day this row may go, by ops.f_pay_run_line_purge() ONLY
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pay_run_line_amounts CHECK (gross_minor > 0 AND withheld_minor >= 0 AND deductions_minor >= 0 AND withheld_minor + deductions_minor <= gross_minor AND super_minor >= 0 AND net_minor = gross_minor - withheld_minor - deductions_minor),
  CONSTRAINT pay_run_line_deduction_items CHECK (COALESCE(public.pay_run_line_items_sum(deduction_items) = deductions_minor, false)),
  CONSTRAINT pay_run_line_currency CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT pay_run_line_period CHECK (period_from <= period_to),
  CONSTRAINT pay_run_line_retention CHECK (retain_until >= period_to + interval '7 years'),
  CONSTRAINT pay_run_line_key CHECK (length(btrim(person_key)) > 0),
  CONSTRAINT pay_run_line_person_once UNIQUE (entity_id, entry_id, person_key),
  CONSTRAINT pay_run_line_class CHECK (class IN ('wages', 'salary')));
-- A table made by an earlier version of this file converges here: the two columns, then the CHECKs swapped (existing rows have no deductions, so they pass).
ALTER TABLE pay_run_line ADD COLUMN IF NOT EXISTS deductions_minor bigint NOT NULL DEFAULT 0;
ALTER TABLE pay_run_line ADD COLUMN IF NOT EXISTS deduction_items jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE pay_run_line DROP CONSTRAINT IF EXISTS pay_run_line_amounts;
ALTER TABLE pay_run_line ADD CONSTRAINT pay_run_line_amounts CHECK (gross_minor > 0 AND withheld_minor >= 0 AND deductions_minor >= 0 AND withheld_minor + deductions_minor <= gross_minor AND super_minor >= 0 AND net_minor = gross_minor - withheld_minor - deductions_minor);
ALTER TABLE pay_run_line DROP CONSTRAINT IF EXISTS pay_run_line_deduction_items;
ALTER TABLE pay_run_line ADD CONSTRAINT pay_run_line_deduction_items CHECK (COALESCE(public.pay_run_line_items_sum(deduction_items) = deductions_minor, false));
-- WHY: a shop's pay runs for a period (the payslip reader, PPL-56)
CREATE INDEX IF NOT EXISTS pay_run_line_period_idx ON pay_run_line (entity_id, period_from, period_to);
-- WHY: the overlap check and a person's year to date read by person and period
CREATE INDEX IF NOT EXISTS pay_run_line_person_idx ON pay_run_line (entity_id, person_key, period_from);
-- a run's lines are read by (entity_id, entry_id): pay_run_line_person_once (entity_id, entry_id, person_key) already leads with those two columns (rule R8: no second index on a prefix)

ALTER TABLE pay_run_line ENABLE ROW LEVEL SECURITY;  ALTER TABLE pay_run_line FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON pay_run_line;
CREATE POLICY own_rows ON pay_run_line FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON pay_run_line FROM PUBLIC;
GRANT SELECT, INSERT ON pay_run_line TO cb_app;
REVOKE UPDATE, DELETE ON pay_run_line FROM cb_app;
GRANT SELECT ON pay_run_line TO cb_backup;
-- Insert-only for every role, postgres included, EXCEPT the one legal exit: a row past retain_until, deleted by ops.f_pay_run_line_purge() (below), which sets a transaction-local flag.
-- An UPDATE is never allowed (a wrong run is reversed). No test-data or other purge may delete here (purge_test_entities skips this table).
CREATE OR REPLACE FUNCTION public.pay_run_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('cb.pay_run_line_purge', true) = 'on' AND OLD.retain_until < current_date THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Pay run lines are insert-only for 7 years: % on % is refused — correct with a reversing entry.', TG_OP, TG_TABLE_NAME;
END $$;
DROP TRIGGER IF EXISTS pay_run_line_insert_only ON pay_run_line;
CREATE TRIGGER pay_run_line_insert_only BEFORE DELETE OR UPDATE ON pay_run_line FOR EACH ROW EXECUTE FUNCTION public.pay_run_line_guard();
-- no DELETE policy: the purge function below runs as its owner (definer), and the trigger above lets only past-retention rows go inside its flag. cb_app has no DELETE grant at all.
DROP POLICY IF EXISTS retention_purge ON pay_run_line;
CREATE OR REPLACE FUNCTION ops.f_pay_run_line_purge() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE removed integer;
BEGIN
  -- own_rows grants no DELETE: the purge deletes only because its owner bypasses RLS. Without that it would delete 0 rows silently, so refuse loudly.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolbypassrls OR rolsuper)) THEN
    RAISE EXCEPTION 'ops.f_pay_run_line_purge needs an owner with BYPASSRLS or superuser (% has neither); it refuses to run rather than delete nothing.', current_user;
  END IF;
  PERFORM set_config('cb.pay_run_line_purge', 'on', true);
  DELETE FROM pay_run_line WHERE retain_until < current_date;
  GET DIAGNOSTICS removed = ROW_COUNT;
  PERFORM set_config('cb.pay_run_line_purge', 'off', true);
  RETURN removed;
END $$;
REVOKE ALL ON FUNCTION ops.f_pay_run_line_purge() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.f_pay_run_line_purge() TO cb_ops;

COMMIT;
