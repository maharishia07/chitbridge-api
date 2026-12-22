-- RUN-2026-12-22-b957-employee-pay.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte body of b957_employee_pay.sql; run ONE of the two on a database, never both.
-- schema-lint: allow R5 rate_currency is an ISO 4217 code, never an amount (the rate_ in its name is the rate of pay)
-- schema-lint: allow R8 byte-for-byte copy of b957_employee_pay.sql: Athi runs ONE of the two on a database, never both

-- b957_employee_pay.sql — a person's pay details (PPL-51, people; REQUIREMENT-PAYROLL-MIN M1; answers PM/PEOPLE-STATE-2026-12-21.md 5b Q1; plan docs/critique/people-pay-details-1222.md).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat. It touches no row of any existing table.
--    The api is correct BEFORE and AFTER this file runs: until it runs, GET /api/people/:id/pay answers available:false in words and PUT answers 409 in words (schema.hasTables), never a 500.
-- NUMBER. b957 and b958: the next free numbers (api develop's newest is b956, checked 22 Dec 2026; no open PR holds them; the plan's b932/b933 gaps were not used so the chain stays in order). Rename before landing if another round took them.
-- WHAT IT IS. One row per person per shop (PK entity_id + person_id = the actor's identity_id). NEUTRAL columns carry what every country needs (basis, rate, frequency, dates, bank, fund name, member no);
--    the country's own facts (AU: tax-free threshold claimed, TFN-declaration-HELD flag, scale, student loan, WHM, fund ABN/USI) sit in pack_json, written only through the per-pack key allowlist in lib/pay-details.js.
-- PRIVACY. NO TFN is stored: there is no column for one and the api refuses a TFN-shaped value; tfn_declaration_held is a FLAG that the employee's declaration is held in the shop's own records.
--    Bank details are bank_enc, an AES-256-GCM envelope (lib/vaultcrypto.js, fail closed without VAULT_ENC_KEY), never plaintext; reads show the last four only.
--    Who may read or write: the owner and the in-house accountant seat only (lib/pay-details.js payDetailsGate); firm seats and every other seat are refused.
-- MONEY (CUR-1, amended 22 Dec 2026 before it was ever run). rate_minor is whole minor units, per year when pay_basis = salary, per hour when hourly, and it CARRIES ITS OWN CURRENCY: rate_currency (ISO 4217, three capitals, NOT NULL).
--    The api fills it from the shop's stated money (lib/country-setup shopMoney) when the person is first saved, and checks the code against money's ISO list; it never converts. Amended in place: if a SIT box already ran the first version, drop the table there (DROP TABLE employee_pay) and run this file again.
-- RETENTION. Payroll records are kept 7 years (Fair Work Regulations 2009, note before reg 3.31; AU-PAYROLL-ROWS-VERIFIED.md). cb_app has NO DELETE. retain_until = end_date + 7 years, set by the api when a person leaves.
--    DESTRUCTION PATH (cb-compliance, 22 Dec): a later ops purge function in the style of ops.f_pay_run_line_purge (b935) removes rows past retain_until; it is NOT in this file (nothing can be past it before 2033);
--    it is listed for cb-db as a follow-up before the first row ages. Backups age out under cb-continuity's schedule.
-- OWNER: lib/pay-details.js · tests/pay-details.test.cjs · cb-db for the gate (DB-79), cb-compliance for the privacy points.
-- ROLL BACK (nothing else reads it): DROP TABLE IF EXISTS employee_pay;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'RLS enabled and forced' AS what, (SELECT count(*) FROM pg_class WHERE relname = 'employee_pay' AND relrowsecurity AND relforcerowsecurity) = 1 AS ok
--    UNION ALL SELECT 'cb_app has no DELETE', NOT has_table_privilege('cb_app', 'employee_pay', 'DELETE')
--    UNION ALL SELECT 'no column can hold a TFN', NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'employee_pay' AND column_name ~* '(tfn|tax_file)')
--    UNION ALL SELECT 'bank is not plaintext', NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'employee_pay' AND column_name ~* '(bsb|account_no|bank_account)');
-- RLS: ENABLE + FORCE; policy on entity_id = the binding's app.current_entity, USING and WITH CHECK. cb_app SELECT, INSERT, UPDATE. cb_backup SELECT.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS employee_pay (
  entity_id     uuid        NOT NULL,
  person_id     uuid        NOT NULL,                 -- the actor's identities.identity_id (a user id is never changed); the route proves the person belongs to the shop
  pay_basis     text        NOT NULL,
  rate_minor    bigint      NOT NULL,                 -- minor units of rate_currency: per year (salary) or per hour (hourly)
  rate_currency text        NOT NULL,                 -- ISO 4217, upper case: the money rate_minor is in (CUR-1); never the shop's by silence
  frequency     text        NOT NULL,
  start_date    date        NOT NULL,
  end_date      date,
  bank_enc      jsonb,                                -- vaultcrypto envelope of { routing, account }; null = none given
  fund_name     text,
  fund_ref      text,                                 -- the member number at the fund
  pack_json     jsonb       NOT NULL DEFAULT '{}'::jsonb, -- the country pack's own facts, by allowlist (AU: tax_free_threshold, tfn_declaration_held, scale, student_loan, whm, fund_abn, fund_usi)
  retain_until  date,                                 -- end_date + 7 years once the person has left
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid        NOT NULL,
  PRIMARY KEY (entity_id, person_id),
  CONSTRAINT employee_pay_basis CHECK (pay_basis IN ('salary', 'hourly')),
  CONSTRAINT employee_pay_rate CHECK (rate_minor >= 0),
  CONSTRAINT employee_pay_rate_currency CHECK (rate_currency ~ '^[A-Z]{3}$'),
  CONSTRAINT employee_pay_frequency CHECK (frequency IN ('weekly', 'fortnightly', 'monthly')),
  CONSTRAINT employee_pay_dates CHECK (end_date IS NULL OR end_date >= start_date),
  CONSTRAINT employee_pay_retention CHECK (retain_until IS NULL OR end_date IS NULL OR retain_until >= end_date + interval '7 years'));
-- the primary key (entity_id, person_id) serves every read (rule R8: no second index on a prefix)

ALTER TABLE employee_pay ENABLE ROW LEVEL SECURITY;  ALTER TABLE employee_pay FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON employee_pay;
CREATE POLICY own_rows ON employee_pay FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON employee_pay FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON employee_pay TO cb_app;
REVOKE DELETE ON employee_pay FROM cb_app;
GRANT SELECT ON employee_pay TO cb_backup;

COMMIT;
