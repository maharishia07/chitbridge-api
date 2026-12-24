-- RUN-2026-12-24-b966-payroll-columns-converge.sql — the hand-run copy of b966 (Supabase SQL editor, as postgres). The text below is b966, unchanged.

-- b966_payroll_columns_converge.sql — forward fix: a database that ran an EARLIER version of b935 or b957 gets the payroll columns those files gained later (cb-db, 24 Dec 2026).
-- schema-lint: allow R5 rate_currency is an ISO 4217 code, never an amount (the rate_ in its name is the rate of pay)
--
-- WHY. b935 and b957 were amended before production ran them (22 Dec 2026: currency, rate_currency, deductions_minor, deduction_items). The ledger never re-runs a file it has recorded, so SIT boxes that ran the first text kept
--    the old tables: pay run and year-to-date answered 500 there. On a database built from the current b935/b957 (production, a fresh database) this file changes NOTHING.
-- RUN AS postgres (Supabase SQL editor, or tools/migrate.cjs as the owner). Safe to repeat. Adds only; no row is removed.
-- MONEY. pay_run_line.currency of an existing row is copied from that row's OWN journal entry (journal_entry.currency, the source lib/pay-run-staff.js writes it from). Nothing is guessed or defaulted: a row without an entry stops the file.
--    employee_pay.rate_currency of an existing row has no source to copy from, so the file STOPS and says so.
-- money-group: currency covers gross_minor, withheld_minor, super_minor, deductions_minor, net_minor
-- money-group: rate_currency covers rate_minor
-- The one UPDATE needs pay_run_line's insert-only trigger off for this transaction only; it is switched back on before COMMIT, and a failure rolls the switch back with everything else.
-- ROLL BACK: none needed where it changed nothing. On a box it converged: the columns may stay (b935/b957 define them).
-- CHECK (read-only, must read ok = true):
--    SELECT 'payroll columns' AS what, (SELECT count(*) FROM information_schema.columns WHERE (table_name, column_name) IN (('pay_run_line','currency'), ('pay_run_line','deductions_minor'), ('pay_run_line','deduction_items'), ('employee_pay','rate_currency')) AND is_nullable = 'NO') = 4 AS ok
--    UNION ALL SELECT 'insert-only trigger is on', EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'pay_run_line_insert_only' AND tgenabled = 'O');
-- RLS: no new table; the policies, grants and triggers of b935 and b957 apply to the added columns.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- pay_run_line is under FORCE RLS: without bypass the copy below would see no rows and say nothing
DO $$ BEGIN IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN RAISE EXCEPTION 'b966 needs an owner with BYPASSRLS (run it as postgres)'; END IF; END $$;

-- the same body as b935: a table made by its first text has no items CHECK and no function
CREATE OR REPLACE FUNCTION public.pay_run_line_items_sum(items jsonb) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN jsonb_typeof(items) <> 'array' THEN NULL
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(items) e
                  WHERE jsonb_typeof(e) <> 'object' OR jsonb_typeof(e -> 'label') IS DISTINCT FROM 'string' OR length(btrim(e ->> 'label')) NOT BETWEEN 1 AND 60
                     OR jsonb_typeof(e -> 'amount_minor') IS DISTINCT FROM 'number' OR (e ->> 'amount_minor') !~ '^[0-9]{1,15}$') THEN NULL
    ELSE (SELECT COALESCE(sum((e ->> 'amount_minor')::bigint), 0) FROM jsonb_array_elements(items) e)
  END $$;

DO $$
DECLARE copied bigint;
BEGIN
  IF to_regclass('public.pay_run_line') IS NULL THEN RAISE NOTICE 'b966: no pay_run_line table (b935 has not run): nothing to do for it'; RETURN; END IF;
  ALTER TABLE public.pay_run_line ADD COLUMN IF NOT EXISTS deductions_minor bigint NOT NULL DEFAULT 0;
  ALTER TABLE public.pay_run_line ADD COLUMN IF NOT EXISTS deduction_items jsonb NOT NULL DEFAULT '[]'::jsonb;
  ALTER TABLE public.pay_run_line ADD COLUMN IF NOT EXISTS currency text;
  IF EXISTS (SELECT 1 FROM public.pay_run_line WHERE currency IS NULL) THEN
    ALTER TABLE public.pay_run_line DISABLE TRIGGER pay_run_line_insert_only;
    UPDATE public.pay_run_line p SET currency = e.currency FROM public.journal_entry e WHERE e.entry_id = p.entry_id AND e.entity_id = p.entity_id AND p.currency IS NULL;
    GET DIAGNOSTICS copied = ROW_COUNT;
    ALTER TABLE public.pay_run_line ENABLE TRIGGER pay_run_line_insert_only;
    RAISE NOTICE 'b966: % pay run line(s) took the currency of their journal entry', copied;
    IF EXISTS (SELECT 1 FROM public.pay_run_line WHERE currency IS NULL) THEN RAISE EXCEPTION 'b966: a pay run line has no journal entry to take its currency from; nothing was changed'; END IF;
  END IF;
  ALTER TABLE public.pay_run_line ALTER COLUMN currency SET NOT NULL;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.pay_run_line'::regclass AND conname = 'pay_run_line_amounts' AND pg_get_constraintdef(oid) LIKE '%deductions_minor%') THEN
    ALTER TABLE public.pay_run_line DROP CONSTRAINT IF EXISTS pay_run_line_amounts;
    ALTER TABLE public.pay_run_line ADD CONSTRAINT pay_run_line_amounts CHECK (gross_minor > 0 AND withheld_minor >= 0 AND deductions_minor >= 0 AND withheld_minor + deductions_minor <= gross_minor AND super_minor >= 0 AND net_minor = gross_minor - withheld_minor - deductions_minor);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.pay_run_line'::regclass AND conname = 'pay_run_line_deduction_items') THEN
    ALTER TABLE public.pay_run_line ADD CONSTRAINT pay_run_line_deduction_items CHECK (COALESCE(public.pay_run_line_items_sum(deduction_items) = deductions_minor, false));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.pay_run_line'::regclass AND conname = 'pay_run_line_currency') THEN
    ALTER TABLE public.pay_run_line ADD CONSTRAINT pay_run_line_currency CHECK (currency ~ '^[A-Z]{3}$');
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.employee_pay') IS NULL THEN RAISE NOTICE 'b966: no employee_pay table (b957 has not run): nothing to do for it'; RETURN; END IF;
  ALTER TABLE public.employee_pay ADD COLUMN IF NOT EXISTS rate_currency text;
  IF EXISTS (SELECT 1 FROM public.employee_pay WHERE rate_currency IS NULL) THEN
    RAISE EXCEPTION 'b966: employee_pay has rows without rate_currency. A rate''s money is never assumed and nothing was changed. First: ALTER TABLE employee_pay ADD COLUMN IF NOT EXISTS rate_currency text; then UPDATE each row with its own ISO 4217 code; then run this file again';
  END IF;
  ALTER TABLE public.employee_pay ALTER COLUMN rate_currency SET NOT NULL;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.employee_pay'::regclass AND conname = 'employee_pay_rate_currency') THEN
    ALTER TABLE public.employee_pay ADD CONSTRAINT employee_pay_rate_currency CHECK (rate_currency ~ '^[A-Z]{3}$');
  END IF;
END $$;

COMMIT;
