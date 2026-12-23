-- RUN-2026-12-23-b965-pay-run-line-facts.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Same body, after this header, as b965_pay_run_line_facts.sql; run ONE of the two on a database, never both.
-- schema-lint: allow R8 the same body, after this header, as b965_pay_run_line_facts.sql: Athi runs ONE of the two on a database, never both
-- schema-lint: allow R5 rate_currency is an ISO 4217 code, never an amount (the rate_ in its name is the rate of pay)

-- b965_pay_run_line_facts.sql — pay_run_line keeps what a payslip and a year to date need: the pay day, the rate, the hours and the named earnings (people; payroll build S06a, 23 Dec 2026).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (a box's own test DB only). Safe to repeat (ADD COLUMN IF NOT EXISTS). It touches no row of any existing table and adds only NULLABLE columns.
--    The api is correct BEFORE and AFTER this file runs: the widened insert (lib/pay-run-line-facts.js) is used only when the shop's payroll_suite flag is on AND schema.hasColumn('pay_run_line', 'pay_date'); otherwise store() issues exactly the statements it issues today (cb-critic C2), so a circle Pay run never fails on a deploy before this runs.
-- NUMBER. b965: held for payroll S06a (b964 is the paid link, b968 the server leave lane; api develop's newest was b963 on 23 Dec 2026). cb-db to confirm before landing.
-- WHAT IT IS. Nine nullable columns on pay_run_line, written in the SAME insert as the row (the table is insert-only for cb_app, so a later UPDATE could not add them): pay_date (the pay day: posting date, printed on the payslip), rate_minor with rate_currency (the person's rate when worked out),
--    hours_hundredths (typed hours, 7600 = 76.00 h) OR ordinary_minutes / overtime_minutes (approved attendance weeks), earned_minor (ordinary earnings), overtime_minor and sacrifice_minor (the named items the person typed). A line of an imported or totals-only run keeps NULL in all nine: nothing is guessed.
-- money-group: rate_currency covers rate_minor
-- money-group: currency covers earned_minor, overtime_minor, sacrifice_minor
-- PRIVACY. The same as the row: per-person pay; the one reader is the payslip (S08) behind payDetailsGate. RLS, grants, the insert-only trigger, retain_until and the purge function of b935 apply unchanged to the new columns.
-- RETENTION. Unchanged: retain_until = period_to + 7 years (b935); the new columns go with the row.
-- OWNER: lib/pay-run-line-facts.js · tests/pay-run-line-facts.test.cjs · cb-db for the gate (DB-79).
-- ROLL BACK (nothing reads the columns yet): ALTER TABLE pay_run_line DROP CONSTRAINT IF EXISTS pay_run_line_rate_with_currency; ALTER TABLE pay_run_line DROP COLUMN IF EXISTS pay_date, DROP COLUMN IF EXISTS rate_minor, DROP COLUMN IF EXISTS rate_currency, DROP COLUMN IF EXISTS hours_hundredths, DROP COLUMN IF EXISTS ordinary_minutes, DROP COLUMN IF EXISTS overtime_minutes, DROP COLUMN IF EXISTS earned_minor, DROP COLUMN IF EXISTS overtime_minor, DROP COLUMN IF EXISTS sacrifice_minor;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'nine facts columns' AS what, (SELECT count(*) FROM information_schema.columns WHERE table_name = 'pay_run_line' AND column_name IN ('pay_date', 'rate_minor', 'rate_currency', 'hours_hundredths', 'ordinary_minutes', 'overtime_minutes', 'earned_minor', 'overtime_minor', 'sacrifice_minor')) = 9 AS ok
--    UNION ALL SELECT 'still insert-only for cb_app', has_table_privilege('cb_app', 'pay_run_line', 'INSERT') AND NOT has_table_privilege('cb_app', 'pay_run_line', 'UPDATE') AND NOT has_table_privilege('cb_app', 'pay_run_line', 'DELETE');

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE pay_run_line
  ADD COLUMN IF NOT EXISTS pay_date         date,
  ADD COLUMN IF NOT EXISTS rate_minor       bigint  CONSTRAINT pay_run_line_rate_minor_nonneg CHECK (rate_minor IS NULL OR rate_minor >= 0),
  ADD COLUMN IF NOT EXISTS rate_currency    text    CONSTRAINT pay_run_line_rate_currency_iso CHECK (rate_currency IS NULL OR rate_currency ~ '^[A-Z]{3}$'),
  ADD COLUMN IF NOT EXISTS hours_hundredths integer CONSTRAINT pay_run_line_hours_positive CHECK (hours_hundredths IS NULL OR hours_hundredths > 0),
  ADD COLUMN IF NOT EXISTS ordinary_minutes integer CONSTRAINT pay_run_line_ordinary_minutes_nonneg CHECK (ordinary_minutes IS NULL OR ordinary_minutes >= 0),
  ADD COLUMN IF NOT EXISTS overtime_minutes integer CONSTRAINT pay_run_line_overtime_minutes_nonneg CHECK (overtime_minutes IS NULL OR overtime_minutes >= 0),
  ADD COLUMN IF NOT EXISTS earned_minor     bigint  CONSTRAINT pay_run_line_earned_nonneg CHECK (earned_minor IS NULL OR earned_minor >= 0),
  ADD COLUMN IF NOT EXISTS overtime_minor   bigint  CONSTRAINT pay_run_line_overtime_nonneg CHECK (overtime_minor IS NULL OR overtime_minor >= 0),
  ADD COLUMN IF NOT EXISTS sacrifice_minor  bigint  CONSTRAINT pay_run_line_sacrifice_nonneg CHECK (sacrifice_minor IS NULL OR sacrifice_minor >= 0);

-- a rate has its currency beside it (cb-db 23 Dec): both or neither; a named table constraint, added once
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pay_run_line_rate_with_currency' AND conrelid = 'pay_run_line'::regclass) THEN
    ALTER TABLE pay_run_line ADD CONSTRAINT pay_run_line_rate_with_currency CHECK ((rate_minor IS NULL) = (rate_currency IS NULL));
  END IF;
END $$;

COMMIT;
