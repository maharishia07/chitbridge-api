-- b962_employee_facts.sql — employment facts on a person's pay details, and the change history of those details (people; Fair Work Regulations 2009 reg 3.32(c)-(f) full/part-time and permanent/temporary/casual, reg 3.37 super election date, reg 3.44 a correction carries a note; audit B19, B25, B28, B38).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first, AFTER b957. Safe to repeat.
--    The api is correct BEFORE and AFTER: until it runs, PUT /:id/pay refuses the four new facts in words (schema.hasColumns) and writes no history.
-- NUMBER. b962 follows b961 (same slice).
-- WHAT IT IS. employee_pay gains four nullable facts: hours_basis (full_time | part_time), engagement (permanent | temporary | casual: the regs name two separate questions), ordinary_week_minutes (whole minutes, 0..10080; null = none agreed, e.g. a casual), fund_chosen_on (the date the employee chose the fund).
--    employee_pay_change = one row per field changed by a save: old and new value as text, who, when, an optional note. The bank is recorded as the field name only, with no value, ever. No TFN exists to record.
--    logAccess (a log line: who touched which field names) stays; this table holds the VALUES under the pay gate. Never write the same fact in both.
-- Test entities: purge_test_entities may wipe test seats' rows; follow-up ops purge listed for cb-db before 2033.
-- RETENTION. A change row ages with its person: purge together with employee_pay.retain_until (end_date + 7 years) in the later ops purge listed for cb-db; cb_app has no DELETE and no UPDATE.
-- OWNER: lib/pay-details.js · lib/pay-details-store.js · cb-db for the gate (DB-79).
-- ROLL BACK: DROP TABLE IF EXISTS employee_pay_change; ALTER TABLE employee_pay DROP COLUMN IF EXISTS hours_basis, DROP COLUMN IF EXISTS engagement, DROP COLUMN IF EXISTS ordinary_week_minutes, DROP COLUMN IF EXISTS fund_chosen_on;
-- CHECK (read-only): SELECT 'RLS enabled and forced' AS what, (SELECT count(*) FROM pg_class WHERE relname = 'employee_pay_change' AND relrowsecurity AND relforcerowsecurity) = 1 AS ok
--    UNION ALL SELECT 'change table is insert-only', NOT has_table_privilege('cb_app', 'employee_pay_change', 'UPDATE') AND NOT has_table_privilege('cb_app', 'employee_pay_change', 'DELETE');
-- RLS: ENABLE + FORCE; policy on entity_id = the binding's app.current_entity, USING and WITH CHECK. cb_app SELECT, INSERT. cb_backup SELECT.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE employee_pay
  ADD COLUMN IF NOT EXISTS hours_basis           text,
  ADD COLUMN IF NOT EXISTS engagement            text,
  ADD COLUMN IF NOT EXISTS ordinary_week_minutes integer,
  ADD COLUMN IF NOT EXISTS fund_chosen_on        date;
ALTER TABLE employee_pay DROP CONSTRAINT IF EXISTS employee_pay_facts;
ALTER TABLE employee_pay ADD CONSTRAINT employee_pay_facts CHECK (
  (hours_basis IS NULL OR hours_basis IN ('full_time', 'part_time'))
  AND (engagement IS NULL OR engagement IN ('permanent', 'temporary', 'casual'))
  AND (ordinary_week_minutes IS NULL OR ordinary_week_minutes BETWEEN 0 AND 10080)
  AND NOT (engagement = 'casual' AND hours_basis = 'full_time'));

CREATE TABLE IF NOT EXISTS employee_pay_change (
  id          uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  entity_id   uuid        NOT NULL,
  person_id   uuid        NOT NULL,
  field       text        NOT NULL,                  -- the pay-detail field name; for the bank, the name only
  old_value   text,                                  -- null for the bank and for a first value
  new_value   text,
  note        text,                                  -- reg 3.44: what was wrong, when a record is corrected
  changed_by  uuid        NOT NULL,
  changed_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT employee_pay_change_field CHECK (length(btrim(field)) > 0));
CREATE INDEX IF NOT EXISTS employee_pay_change_person ON employee_pay_change (entity_id, person_id, changed_at);

ALTER TABLE employee_pay_change ENABLE ROW LEVEL SECURITY;  ALTER TABLE employee_pay_change FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON employee_pay_change;
CREATE POLICY own_rows ON employee_pay_change FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON employee_pay_change FROM PUBLIC;
GRANT SELECT, INSERT ON employee_pay_change TO cb_app;
REVOKE UPDATE, DELETE ON employee_pay_change FROM cb_app;
GRANT SELECT ON employee_pay_change TO cb_backup;

COMMIT;
