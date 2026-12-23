-- RUN-2026-12-23-b968-leave.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte body of b968_leave.sql; run ONE of the two on a database, never both.
--
-- schema-lint: allow R8 byte-for-byte copy of b968_leave.sql: Athi runs ONE of the two on a database, never both

-- b968_leave.sql — leave: the shop's leave types, the requests and their decisions, and the ledger of leave minutes (people; PM/PLAN-PAYROLL-BUILD-2026-12-23.md S13a; plan and critique docs/critique/people-leave-s13-1223.md).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat. It touches no row of any existing table.
--    The api is correct BEFORE and AFTER this file runs: every /api/people/leave route is behind policy_flags.payroll_suite (off), and until this file runs it answers 409 LEAVE_UNAVAILABLE in words, never a 500.
-- NUMBER. b968 as the plan proposes (b964 to b967 are held for its earlier slices; newest on develop is b963, 23 Dec 2026).
-- WHAT IT IS. leave_type = what the shop changed or added over the code's neutral defaults (lib/leave.js). leave_request = one ask and its decision. leave_entry = signed whole minutes, insert only: THE balance is the sum of these rows (lib/leave.js balanceOf), never a stored number.
--    NO LAW FIGURE is here: no entitlement, no day length, no accrual fraction. An accrual row of a pay run (a later slice) carries the fraction it used.
-- FOR THE ACCRUAL SLICE (unused now): run_entry_id (the run's journal entry), basis_minutes (ordinary minutes) and accrual_num / accrual_den are set together, on accrual rows only. Such a row's minutes may be 0 or negative (a difference from what was accrued before), so accrual has no sign check.
--    effective_on of a run accrual is the run's own date, never the day it was recorded: it decides which year the row counts in.
-- WHO DECIDES. The api: the owner only. Held here too: the person whose leave it is never decides, closes, adjusts or reverses it (CHECKs). One human holding two seats cannot be seen by an id; decided_by is kept and shown.
-- RETENTION / ERASURE. No retain_until on these tables: an insert-only row cannot be dated when the person leaves, and the balance is the sum of ALL rows, so ageing rows out one by one would change a serving person's balance.
--    A later ops purge (cb-db, before 2033) works the date out from employee_pay.end_date + 7 years, the whole person at once, and keeps everything while there is no end date. That purge must run BEFORE employee_pay's own rows are purged (they hold the end date), and must find people who have leave but no employee_pay row. Test entities: purge_test_entities clears these tables by entity_id.
-- PRIVACY. Leave is personal data. No reason text is stored. A person reads their own; the owner and in-house accountant read anyone's (lib/pay-details.js payDetailsGate). RLS here is by shop only; the person rule is the api's and is tested per route.
-- OWNER: lib/leave.js · lib/leave-store.js · tests/leave-balance.test.cjs · cb-db for the gate (DB-79).
-- ROLL BACK (nothing else reads them): DROP TABLE IF EXISTS leave_entry; DROP TABLE IF EXISTS leave_request; DROP TABLE IF EXISTS leave_type;
-- CHECK (read-only, every row must read ok = true):
--    SELECT c.relname AS what, c.relrowsecurity AND c.relforcerowsecurity AS ok FROM pg_class c WHERE c.relname IN ('leave_type', 'leave_request', 'leave_entry')
--    UNION ALL SELECT t || ' cb_app has no DELETE and no table-wide UPDATE', NOT has_table_privilege('cb_app', t, 'DELETE') AND NOT has_table_privilege('cb_app', t, 'UPDATE') FROM unnest(ARRAY['leave_type', 'leave_request', 'leave_entry']) AS t
--    UNION ALL SELECT 'request: state is updatable, minutes is not', has_column_privilege('cb_app', 'leave_request', 'state', 'UPDATE') AND NOT has_column_privilege('cb_app', 'leave_request', 'minutes', 'UPDATE');
-- RLS: ENABLE + FORCE; policy on entity_id = the binding's app.current_entity, USING and WITH CHECK. cb_app SELECT, INSERT, UPDATE of the named columns only. cb_backup SELECT.
-- schema-lint: allow R9 the foreign keys tie an entry to a request and a reversal to its entry of the SAME shop and person; the tables are new in this file

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS leave_type (
  entity_id      uuid        NOT NULL,
  type_key       text        NOT NULL,
  label          text        NOT NULL,
  enabled        boolean     NOT NULL DEFAULT true,
  tracks_balance boolean     NOT NULL DEFAULT true,   -- false = a type with no balance (unpaid): never short
  updated_by     uuid        NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_id, type_key),
  CONSTRAINT leave_type_key CHECK (type_key ~ '^[a-z][a-z0-9_]{1,30}$'),
  CONSTRAINT leave_type_label CHECK (length(btrim(label)) BETWEEN 1 AND 60));

CREATE TABLE IF NOT EXISTS leave_request (
  id            uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  entity_id     uuid        NOT NULL,
  person_id     uuid        NOT NULL,                 -- the actor's identities.identity_id; the route proves the person belongs to the shop
  type_key      text        NOT NULL,
  from_day      date        NOT NULL,
  to_day        date        NOT NULL,
  minutes       integer     NOT NULL,                 -- typed by the person who asks; no day length is assumed
  state         text        NOT NULL DEFAULT 'pending',
  requested_by  uuid        NOT NULL,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid,                                 -- approved or declined
  decided_at    timestamptz,
  decision_note text,
  closed_by     uuid,                                 -- withdrawn (by the person) or cancelled after approval
  closed_at     timestamptz,
  CONSTRAINT leave_request_one_person UNIQUE (entity_id, person_id, id),
  CONSTRAINT leave_request_key CHECK (type_key ~ '^[a-z][a-z0-9_]{1,30}$'),
  CONSTRAINT leave_request_days CHECK (to_day >= from_day AND to_day - from_day < 366),
  CONSTRAINT leave_request_minutes CHECK (minutes >= 1 AND minutes <= (to_day - from_day + 1) * 1440),
  CONSTRAINT leave_request_state CHECK (state IN ('pending', 'approved', 'declined', 'withdrawn', 'cancelled')),
  CONSTRAINT leave_request_decided CHECK ((state IN ('approved', 'declined', 'cancelled')) = (decided_by IS NOT NULL) AND (decided_by IS NULL) = (decided_at IS NULL)),
  CONSTRAINT leave_request_closed CHECK ((state IN ('withdrawn', 'cancelled')) = (closed_by IS NOT NULL) AND (closed_by IS NULL) = (closed_at IS NULL)),
  CONSTRAINT leave_request_declined_why CHECK (state <> 'declined' OR length(btrim(COALESCE(decision_note, ''))) > 0),
  CONSTRAINT leave_request_not_self CHECK ((decided_by IS NULL OR decided_by <> person_id) AND (state <> 'cancelled' OR closed_by <> person_id)));
CREATE INDEX IF NOT EXISTS leave_request_waiting ON leave_request (entity_id, state, requested_at);

CREATE TABLE IF NOT EXISTS leave_entry (
  id                uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  entity_id         uuid        NOT NULL,
  person_id         uuid        NOT NULL,
  type_key          text        NOT NULL,
  kind              text        NOT NULL,
  minutes           integer     NOT NULL,             -- signed whole minutes: what the balance gains (+) or loses (-)
  effective_on      date        NOT NULL,             -- the shop's day the row counts from
  request_id        uuid,
  reverses_entry_id uuid,
  note              text,
  client_ref        text,                             -- the caller's own once-only key of an adjustment
  run_entry_id      uuid,                             -- the four accrual columns of a pay run: all set or all null
  basis_minutes     integer,
  accrual_num       integer,
  accrual_den       integer,
  recorded_by       uuid        NOT NULL,
  recorded_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT leave_entry_one_person UNIQUE (entity_id, person_id, id),
  CONSTRAINT leave_entry_request FOREIGN KEY (entity_id, person_id, request_id) REFERENCES leave_request (entity_id, person_id, id),
  CONSTRAINT leave_entry_reverses FOREIGN KEY (entity_id, person_id, reverses_entry_id) REFERENCES leave_entry (entity_id, person_id, id),
  CONSTRAINT leave_entry_key CHECK (type_key ~ '^[a-z][a-z0-9_]{1,30}$'),
  CONSTRAINT leave_entry_kind CHECK (kind IN ('accrual', 'taken', 'adjustment', 'reversal')),
  CONSTRAINT leave_entry_sign CHECK (kind = 'accrual' OR (kind = 'taken' AND minutes < 0) OR (kind IN ('adjustment', 'reversal') AND minutes <> 0)),
  CONSTRAINT leave_entry_taken CHECK (kind <> 'taken' OR request_id IS NOT NULL),
  CONSTRAINT leave_entry_reversal CHECK ((kind = 'reversal') = (reverses_entry_id IS NOT NULL)),
  CONSTRAINT leave_entry_adjusted CHECK (kind <> 'adjustment' OR (client_ref IS NOT NULL AND length(btrim(COALESCE(note, ''))) > 0)),
  CONSTRAINT leave_entry_run CHECK ((run_entry_id IS NULL AND basis_minutes IS NULL AND accrual_num IS NULL AND accrual_den IS NULL)
    OR (kind = 'accrual' AND run_entry_id IS NOT NULL AND basis_minutes IS NOT NULL AND accrual_num IS NOT NULL AND accrual_den IS NOT NULL AND basis_minutes >= 0 AND accrual_num > 0 AND accrual_den > 0)),
  CONSTRAINT leave_entry_not_self CHECK (kind NOT IN ('taken', 'adjustment', 'reversal') OR recorded_by <> person_id));
CREATE INDEX IF NOT EXISTS leave_entry_of_request ON leave_entry (entity_id, person_id, request_id);
CREATE INDEX IF NOT EXISTS leave_entry_of_reversal ON leave_entry (entity_id, person_id, reverses_entry_id);
CREATE UNIQUE INDEX IF NOT EXISTS leave_entry_taken_once ON leave_entry (request_id) WHERE kind = 'taken';
CREATE UNIQUE INDEX IF NOT EXISTS leave_entry_reversed_once ON leave_entry (reverses_entry_id) WHERE reverses_entry_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS leave_entry_client_ref ON leave_entry (entity_id, client_ref) WHERE client_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS leave_entry_run_once ON leave_entry (entity_id, person_id, type_key, run_entry_id) WHERE run_entry_id IS NOT NULL;

ALTER TABLE leave_type ENABLE ROW LEVEL SECURITY;  ALTER TABLE leave_type FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON leave_type;
CREATE POLICY own_rows ON leave_type FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON leave_type FROM PUBLIC;
GRANT SELECT, INSERT ON leave_type TO cb_app;
REVOKE UPDATE, DELETE ON leave_type FROM cb_app;
GRANT UPDATE (label, enabled, tracks_balance, updated_by, updated_at) ON leave_type TO cb_app;  -- after the REVOKE: a table-level REVOKE also removes column grants
GRANT SELECT ON leave_type TO cb_backup;

ALTER TABLE leave_request ENABLE ROW LEVEL SECURITY;  ALTER TABLE leave_request FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON leave_request;
CREATE POLICY own_rows ON leave_request FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON leave_request FROM PUBLIC;
GRANT SELECT, INSERT ON leave_request TO cb_app;
REVOKE UPDATE, DELETE ON leave_request FROM cb_app;
GRANT UPDATE (state, decided_by, decided_at, decision_note, closed_by, closed_at) ON leave_request TO cb_app;
GRANT SELECT ON leave_request TO cb_backup;
CREATE OR REPLACE FUNCTION leave_request_guard() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'pending' OR NEW.decision_note IS NOT NULL THEN RAISE EXCEPTION 'leave_request: a request starts pending, with no decision' USING ERRCODE = 'check_violation'; END IF;
    NEW.requested_at := now();                        -- its place in the waiting list is never sent
    RETURN NEW;
  END IF;
  IF NOT ((OLD.state = 'pending' AND NEW.state IN ('approved', 'declined', 'withdrawn')) OR (OLD.state = 'approved' AND NEW.state = 'cancelled')) THEN
    RAISE EXCEPTION 'leave_request: % cannot become %', OLD.state, NEW.state USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.decided_by IS NOT NULL AND (NEW.decided_by, NEW.decided_at, NEW.decision_note) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.decision_note) THEN
    RAISE EXCEPTION 'leave_request: a decision is final' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $f$;
DROP TRIGGER IF EXISTS leave_request_guard ON leave_request;
CREATE TRIGGER leave_request_guard BEFORE INSERT OR UPDATE ON leave_request FOR EACH ROW EXECUTE FUNCTION leave_request_guard();

ALTER TABLE leave_entry ENABLE ROW LEVEL SECURITY;  ALTER TABLE leave_entry FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON leave_entry;
CREATE POLICY own_rows ON leave_entry FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON leave_entry FROM PUBLIC;
GRANT SELECT, INSERT ON leave_entry TO cb_app;
REVOKE UPDATE, DELETE ON leave_entry FROM cb_app;
GRANT SELECT ON leave_entry TO cb_backup;
-- A row must agree with what it records: a taken row with its waiting request (the api writes it just before the request turns approved), a reversal with its original, which is never a reversal itself.
CREATE OR REPLACE FUNCTION leave_entry_guard() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF NEW.kind = 'taken' AND NOT EXISTS (SELECT 1 FROM leave_request r WHERE r.entity_id = NEW.entity_id AND r.person_id = NEW.person_id AND r.id = NEW.request_id
      AND r.state = 'pending' AND r.type_key = NEW.type_key AND r.minutes = -NEW.minutes) THEN
    RAISE EXCEPTION 'leave_entry: a taken row must match its waiting request' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.kind = 'reversal' AND NOT EXISTS (SELECT 1 FROM leave_entry e WHERE e.entity_id = NEW.entity_id AND e.person_id = NEW.person_id AND e.id = NEW.reverses_entry_id
      AND e.kind <> 'reversal' AND e.type_key = NEW.type_key AND e.minutes = -NEW.minutes AND e.request_id IS NOT DISTINCT FROM NEW.request_id) THEN
    RAISE EXCEPTION 'leave_entry: a reversal must be exactly the opposite of its row' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $f$;
DROP TRIGGER IF EXISTS leave_entry_guard ON leave_entry;
CREATE TRIGGER leave_entry_guard BEFORE INSERT ON leave_entry FOR EACH ROW EXECUTE FUNCTION leave_entry_guard();

-- the hosted database's own web roles hold nothing here (they may be granted new tables by default)
DO $do$
DECLARE web_role text;
BEGIN
  FOREACH web_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = web_role) THEN EXECUTE format('REVOKE ALL ON leave_type, leave_request, leave_entry FROM %I', web_role); END IF;
  END LOOP;
END $do$;

COMMIT;
