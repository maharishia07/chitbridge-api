-- RUN-2026-12-23-b964-attendance-week-paid.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte body of b964_attendance_week_paid.sql; run ONE of the two on a database, never both.
-- schema-lint: allow R8 byte-for-byte copy of b964_attendance_week_paid.sql: Athi runs ONE of the two on a database, never both

-- b964_attendance_week_paid.sql — the paid link of an approved attendance week: a week is named in ONE posted pay run (people; payroll build S02, 23 Dec 2026; closes data/pay-door-register.json blockers_before_live).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (a box's own test DB only). Safe to repeat. It touches no row of any existing table.
--    The api is correct BEFORE and AFTER this file runs: the writer (lib/attendance-paid.js) is skipped unless the shop's payroll_suite flag is on AND schema.hasTable('attendance_week_paid'), so a circle Pay run never fails on a deploy before this runs.
-- NUMBER. b964: next free (api develop's newest is b963, checked 23 Dec 2026; b968 is reserved for the server leave lane (api #2084); b965-b967 are held for payroll S04-S06). cb-db gave b964 a GO on 23 Dec 2026.
-- WHAT IT IS. attendance_week_paid: one row per (approved week, posted pay run), written in the SAME transaction as the run's lines by lib/pay-run-staff.js store. Insert-only, like pay_run_line: a wrong run is
--    REVERSED (the reversal entry) and its weeks are free again, because the api's check ignores a link whose entry has a reversal (the same not-reversed join pay_run_line's overlap check uses). The link is a NEW table,
--    not a column on attendance_week, so that table keeps its one-way grants (b961: UPDATE only on the reversal columns).
-- PRIVACY. Which weeks were paid is personal data about a person's pay: no reader here is a route; the one reader is the writer's own check (lib/attendance-paid.js). RLS by shop.
-- RETENTION. retain_until = week_start + 2564 days, the same figure b961 gives the week (7 years, Fair Work Regulations 2009 note to Part 3-6 Div 3 Subdiv 1; cb-country to confirm the pack's period). Nothing deletes it: a later ops purge, listed for cb-db, only past retain_until.
-- OWNER: lib/attendance-paid.js · tests/attendance-paid.test.cjs · cb-db for the gate (DB-79).
-- ROLL BACK (nothing else reads it): DROP FUNCTION IF EXISTS public.attendance_week_paid_insert_only(); DROP TABLE IF EXISTS attendance_week_paid;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'RLS enabled and forced' AS what, (SELECT count(*) FROM pg_class WHERE relname = 'attendance_week_paid' AND relrowsecurity AND relforcerowsecurity) = 1 AS ok
--    UNION ALL SELECT 'insert-only for cb_app', has_table_privilege('cb_app', 'attendance_week_paid', 'INSERT') AND NOT has_table_privilege('cb_app', 'attendance_week_paid', 'UPDATE') AND NOT has_table_privilege('cb_app', 'attendance_week_paid', 'DELETE')
--    UNION ALL SELECT 'insert-only trigger', EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'attendance_week_paid_insert_only' AND NOT tgisinternal)
--    UNION ALL SELECT 'one link per week and run', EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'attendance_week_paid' AND indexname = 'attendance_week_paid_one');
-- RLS: ENABLE + FORCE; policy on entity_id = the binding's app.current_entity, USING and WITH CHECK. cb_app SELECT, INSERT. cb_backup SELECT.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS attendance_week_paid (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  entity_id    uuid        NOT NULL,
  week_id      uuid        NOT NULL,                 -- attendance_week.id by value (no foreign key: insert-only tables here carry none, and the writer proves the week)
  entry_id     uuid        NOT NULL,                 -- the posted pay run's journal entry (the reversal of that entry frees the week)
  person_id    uuid        NOT NULL,
  week_start   date        NOT NULL,
  linked_at    timestamptz NOT NULL DEFAULT now(),
  retain_until date        GENERATED ALWAYS AS (week_start + 2564) STORED);
CREATE UNIQUE INDEX IF NOT EXISTS attendance_week_paid_one ON attendance_week_paid (entity_id, week_id, entry_id);

ALTER TABLE attendance_week_paid ENABLE ROW LEVEL SECURITY;  ALTER TABLE attendance_week_paid FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON attendance_week_paid;
CREATE POLICY own_rows ON attendance_week_paid FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON attendance_week_paid FROM PUBLIC;
GRANT SELECT, INSERT ON attendance_week_paid TO cb_app;
REVOKE UPDATE, DELETE ON attendance_week_paid FROM cb_app;
GRANT SELECT ON attendance_week_paid TO cb_backup;
CREATE OR REPLACE FUNCTION public.attendance_week_paid_insert_only() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  RAISE EXCEPTION 'attendance_week_paid: a link is never edited or deleted; reverse the pay run instead' USING ERRCODE = 'check_violation';
END $f$;
DROP TRIGGER IF EXISTS attendance_week_paid_insert_only ON attendance_week_paid;
CREATE TRIGGER attendance_week_paid_insert_only BEFORE UPDATE OR DELETE ON attendance_week_paid FOR EACH ROW EXECUTE FUNCTION public.attendance_week_paid_insert_only();

COMMIT;
