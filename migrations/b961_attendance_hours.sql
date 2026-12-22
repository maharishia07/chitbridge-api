-- b961_attendance_hours.sql — hours worked, per person per day, and the owner's weekly approval (people; Fair Work Regulations 2009 reg 3.33(2) hours for a casual or irregular part-time employee, reg 3.34 overtime, reg 3.44 corrected never altered).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat. It touches no row of any existing table.
--    The api is correct BEFORE and AFTER this file runs: until it runs every /api/people/attendance route answers 409 ATT_UNAVAILABLE in words (schema.hasTables), never a 500, and pay-calc refuses attendance_weeks.
-- NUMBER. b961: next free (api develop's newest is b960, checked 22 Dec 2026; no open PR holds b961 or b962). Rename before landing if another round took it.
-- WHAT IT IS. attendance_shift = one span of work (times, or typed hours as whole minutes). attendance_week = the approver's seal of one Monday-to-Sunday week (a record bucket only; a pay period that straddles weeks lists both).
--    NOT attendance_day: that planned table (days SEEN, from sign-in and counter events, owner confirms) is evidence only and stays separate; nothing here reads signin_events.
--    OVERTIME IS TYPED, NEVER DERIVED (D5, cb-critic 22 Dec): the approver states overtime_minutes; no rule here decides what counts as overtime, and no award, loading or penalty rate exists in this file.
-- MINUTES ARE WHOLE INTEGERS. No float, no hours text is stored.
-- INSERT-ONLY: cb_app has no DELETE and UPDATE only on the void_* / reversed_* columns (column-level grants), and a BEFORE UPDATE trigger makes a void or a reversal one-way (b935 pay_run_line_guard precedent), so a shift or an approval is never edited or un-voided, only voided or reversed with a note.
--    The day's total (at most 1440 minutes) and no overlap of two live shifts are the api's rules (lib/attendance.js), tested per route; the database holds the single-row bounds.
--    Test entities: purge_test_entities may wipe these rows for test seats; a real shop's rows are never purged before retain_until (follow-up: ops.f_attendance_purge, cb-db, before 2033).
-- RETENTION / ERASURE. Records are kept at least 7 years (Fair Work Regulations note to Part 3-6 Div 3 Subdiv 1): retain_until = work_date + 2558 days (generated). Nothing is deleted by the api; the destruction path is a later ops purge in the style of ops.f_pay_run_line_purge,
--    listed for cb-db, to run only on rows past retain_until (nothing can age before 2033). Erasure before then is refused by law, not by code.
-- PRIVACY. Hours are personal data. A person reads and writes only their own shifts in a week not approved; every other read and write is the owner and in-house accountant seat (lib/pay-details.js payDetailsGate). RLS here is by shop only; the person rule is the api's and is tested per route.
-- OWNER: lib/attendance.js · lib/attendance-store.js · tests/attendance.test.cjs · cb-db for the gate (DB-79).
-- ROLL BACK (nothing else reads them): DROP TABLE IF EXISTS attendance_week; DROP TABLE IF EXISTS attendance_shift;
-- CHECK (read-only, every row must read ok = true):
--    SELECT c.relname AS what, c.relrowsecurity AND c.relforcerowsecurity AS ok FROM pg_class c WHERE c.relname IN ('attendance_shift', 'attendance_week')
--    UNION ALL SELECT t || ' cb_app has no DELETE', NOT has_table_privilege('cb_app', t, 'DELETE') FROM unnest(ARRAY['attendance_shift', 'attendance_week']) AS t
--    UNION ALL SELECT 'void column is updatable, note is not', has_column_privilege('cb_app', 'attendance_shift', 'voided_at', 'UPDATE') AND NOT has_column_privilege('cb_app', 'attendance_shift', 'note', 'UPDATE')
--    UNION ALL SELECT t || ' cb_app has no table-wide UPDATE', NOT has_table_privilege('cb_app', t, 'UPDATE') FROM unnest(ARRAY['attendance_shift', 'attendance_week']) AS t;
-- RLS: ENABLE + FORCE; policy on entity_id = the binding's app.current_entity, USING and WITH CHECK. cb_app SELECT, INSERT, UPDATE (void/reverse columns only). cb_backup SELECT.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS attendance_shift (
  id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  entity_id    uuid        NOT NULL,
  person_id    uuid        NOT NULL,                 -- the actor's identities.identity_id; the route proves the person belongs to the shop
  work_date    date        NOT NULL,
  start_min    integer,                              -- minutes after midnight; null when only hours were typed
  finish_min   integer,
  break_min    integer     NOT NULL DEFAULT 0,
  minutes      integer     NOT NULL,                 -- worked minutes: finish - start - break, or the typed hours as whole minutes
  note         text,
  recorded_by  uuid        NOT NULL,
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  voided_at    timestamptz,
  voided_by    uuid,
  void_note    text,
  retain_until date        GENERATED ALWAYS AS (work_date + 2558) STORED,
  CONSTRAINT attendance_shift_minutes CHECK (minutes BETWEEN 1 AND 1440),
  CONSTRAINT attendance_shift_break CHECK (break_min BETWEEN 0 AND 1440),
  CONSTRAINT attendance_shift_pair CHECK ((start_min IS NULL) = (finish_min IS NULL)),
  CONSTRAINT attendance_shift_times CHECK ((start_min IS NULL AND finish_min IS NULL) OR (start_min >= 0 AND finish_min > start_min AND finish_min <= 1440 AND minutes = finish_min - start_min - break_min)),
  CONSTRAINT attendance_shift_void CHECK ((voided_at IS NULL AND voided_by IS NULL AND void_note IS NULL) OR (voided_at IS NOT NULL AND voided_by IS NOT NULL AND length(btrim(void_note)) > 0)));
CREATE INDEX IF NOT EXISTS attendance_shift_person_day ON attendance_shift (entity_id, person_id, work_date);

CREATE TABLE IF NOT EXISTS attendance_week (
  id                   uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  entity_id            uuid        NOT NULL,
  person_id            uuid        NOT NULL,
  week_start           date        NOT NULL,         -- a Monday: a record bucket, not the shop's pay period
  worked_minutes       integer     NOT NULL,         -- the sum of the week's live shifts at approval
  overtime_minutes     integer     NOT NULL DEFAULT 0, -- TYPED by the approver (D5), never derived
  overtime_note        text,
  engagement           text,                         -- snapshot of employee_pay.engagement at approval (null before b962 or when unset)
  ordinary_week_minutes integer,                     -- snapshot of employee_pay.ordinary_week_minutes at approval
  self_approved        boolean     NOT NULL DEFAULT false, -- approver is the person (true) while another gate holder exists is flagged for the owner's eyes
  approved_by          uuid        NOT NULL,
  approved_at          timestamptz NOT NULL DEFAULT now(),
  reversed_at          timestamptz,
  reversed_by          uuid,
  reverse_note         text,
  retain_until         date        GENERATED ALWAYS AS (week_start + 2564) STORED,
  CONSTRAINT attendance_week_monday CHECK (EXTRACT(ISODOW FROM week_start) = 1),
  CONSTRAINT attendance_week_minutes CHECK (worked_minutes BETWEEN 1 AND 10080 AND overtime_minutes BETWEEN 0 AND worked_minutes),
  CONSTRAINT attendance_week_engagement CHECK (engagement IS NULL OR engagement IN ('permanent', 'temporary', 'casual')),
  CONSTRAINT attendance_week_reverse CHECK ((reversed_at IS NULL AND reversed_by IS NULL AND reverse_note IS NULL) OR (reversed_at IS NOT NULL AND reversed_by IS NOT NULL AND length(btrim(reverse_note)) > 0)));
CREATE UNIQUE INDEX IF NOT EXISTS attendance_week_one_live ON attendance_week (entity_id, person_id, week_start) WHERE reversed_at IS NULL;

ALTER TABLE attendance_shift ENABLE ROW LEVEL SECURITY;  ALTER TABLE attendance_shift FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON attendance_shift;
CREATE POLICY own_rows ON attendance_shift FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON attendance_shift FROM PUBLIC;
GRANT SELECT, INSERT ON attendance_shift TO cb_app;
REVOKE DELETE, UPDATE ON attendance_shift FROM cb_app;
GRANT UPDATE (voided_at, voided_by, void_note) ON attendance_shift TO cb_app;  -- after the REVOKE: a table-level REVOKE also removes column grants
GRANT SELECT ON attendance_shift TO cb_backup;
CREATE OR REPLACE FUNCTION attendance_shift_guard() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF OLD.voided_at IS NOT NULL THEN RAISE EXCEPTION 'attendance_shift: a void is final' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $f$;
DROP TRIGGER IF EXISTS attendance_shift_guard ON attendance_shift;
CREATE TRIGGER attendance_shift_guard BEFORE UPDATE ON attendance_shift FOR EACH ROW EXECUTE FUNCTION attendance_shift_guard();

ALTER TABLE attendance_week ENABLE ROW LEVEL SECURITY;  ALTER TABLE attendance_week FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON attendance_week;
CREATE POLICY own_rows ON attendance_week FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON attendance_week FROM PUBLIC;
GRANT SELECT, INSERT ON attendance_week TO cb_app;
REVOKE DELETE, UPDATE ON attendance_week FROM cb_app;
GRANT UPDATE (reversed_at, reversed_by, reverse_note) ON attendance_week TO cb_app;  -- after the REVOKE: a table-level REVOKE also removes column grants
GRANT SELECT ON attendance_week TO cb_backup;
CREATE OR REPLACE FUNCTION attendance_week_guard() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF OLD.reversed_at IS NOT NULL THEN RAISE EXCEPTION 'attendance_week: a reversal is final' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $f$;
DROP TRIGGER IF EXISTS attendance_week_guard ON attendance_week;
CREATE TRIGGER attendance_week_guard BEFORE UPDATE ON attendance_week FOR EACH ROW EXECUTE FUNCTION attendance_week_guard();

COMMIT;
