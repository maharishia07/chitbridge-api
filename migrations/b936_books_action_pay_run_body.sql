-- b936_books_action_pay_run_body.sql — PPL-68 (people; cb-compliance ruling on api #1758, 7 Dec 2026): a pay run held for the owner's approval keeps its people (names, pay) in books_action_step.body.
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first, AFTER b867/b884 and BEFORE or WITH b935. Safe to repeat (IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS).
--    It touches no existing row. The api is correct BEFORE and AFTER this file runs: until it runs, a held pay run is refused in words (schema.hasColumn decides, never a 500), every other action is unchanged.
-- NUMBER. api develop ends at b935 (checked 7 Dec 2026); b932-b934 reserved (PM/PLAN-LEAVE-PAYROLL-BUILD-2026-12-05.md) → b936. Rename before landing if another round took it.
-- WHAT IT DOES (books_action_step, no new table):
--    retain_until  date, set ONLY on the `prepared` row of a held pay run (the marker of a personal body) = period_to + 7 years, as pay_run_line (b935; Fair Work Regulations 2009, note before reg 3.31). CHECKed in the database.
--    REDACTION. The table stays insert-only for every role (DELETE is refused as before). The ONE exception is an UPDATE of `body` alone, by the redaction function below, to the stub public.books_action_stub():
--      kind, class, date, period_from, period_to, client_ref and the keyed run totals gross/withheld/super, nothing else (an ALLOWLIST of scalar values: the guard refuses a body with any other key or a nested value). No names, no per-person pay.
--    WHEN. (1) once the action is closed (returned, accepted or withdrawn): the api calls public.books_action_redact_closed() in the closing step's OWN transaction, so a failure rolls the close back;
--          (2) the ONE purge exit, ops.f_books_action_body_purge() (cb_ops): a body past retain_until goes to the stub whatever the action's state (an action left open for 7 years).
--      "Purge" here means the personal data is gone and the rows stay (references, totals, entry_id): no DELETE path is opened. After redaction body_hash no longer verifies a body (intended). pay_run_line (b935, 7 years) is the retained record of the people.
--    Both functions are SECURITY DEFINER and RAISE when their owner has neither BYPASSRLS nor superuser (the table has no UPDATE policy: without bypass the update would hit 0 rows silently). Run this file AS postgres.
--    OWNER SEAT ONLY reads are APP-ENFORCED (RLS cannot tell seats: lib/books-action viewOf). BACKUPS: cb_backup can SELECT, so the body is redacted live; older backups are put beyond use until they age out (the Supabase backup/PITR window, OWNER-ACTIONS). RE-RUN REDACTION AFTER ANY RESTORE (SELECT ops.f_books_action_body_purge() for past-retention bodies, and public.books_action_redact_closed() per store for closed actions); the DB-10 restore runbook row carries the same step.
-- OWNER: lib/books-action.js · cb-db for the gate (DB-79) · cb-compliance for the privacy points.
-- ROLL BACK: put the b867 trigger back (books_action_step_insert_only → public.books_insert_only()), then DROP FUNCTION IF EXISTS ops.f_books_action_body_purge(), public.books_action_redact_closed(), public.books_action_redact(uuid, boolean), public.books_action_stub(jsonb), public.books_action_step_guard(); ALTER TABLE books_action_step DROP COLUMN IF EXISTS retain_until.
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'retain_until column' AS what, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'books_action_step' AND column_name = 'retain_until') AS ok
--    UNION ALL SELECT 'guard trigger on', EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.books_action_step'::regclass AND tgname = 'books_action_step_insert_only' AND NOT tgisinternal)
--    UNION ALL SELECT 'cb_app: no UPDATE, no DELETE', NOT has_table_privilege('cb_app', 'public.books_action_step', 'UPDATE') AND NOT has_table_privilege('cb_app', 'public.books_action_step', 'DELETE')
--    UNION ALL SELECT 'purge is cb_ops only', has_function_privilege('cb_ops', 'ops.f_books_action_body_purge()', 'EXECUTE') AND NOT has_function_privilege('public', 'ops.f_books_action_body_purge()', 'EXECUTE') AND NOT has_function_privilege('cb_app', 'ops.f_books_action_body_purge()', 'EXECUTE')
--    UNION ALL SELECT 'redact_closed is cb_app, definer', has_function_privilege('cb_app', 'public.books_action_redact_closed()', 'EXECUTE') AND NOT has_function_privilege('public', 'public.books_action_redact_closed()', 'EXECUTE') AND (SELECT prosecdef FROM pg_proc WHERE oid = 'public.books_action_redact_closed()'::regprocedure)
--    UNION ALL SELECT 'the internal redact has no grant', NOT has_function_privilege('cb_app', 'public.books_action_redact(uuid, boolean)', 'EXECUTE') AND NOT has_function_privilege('cb_ops', 'public.books_action_redact(uuid, boolean)', 'EXECUTE');
-- RLS: unchanged (forced; no UPDATE or DELETE policy). The functions bypass it as their owner and say so above.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE books_action_step ADD COLUMN IF NOT EXISTS retain_until date;
ALTER TABLE books_action_step DROP CONSTRAINT IF EXISTS books_action_step_retention;
-- only the prepared row of a held pay run; period_to must be a real date and retain_until at least 7 years after it (a body without a valid period_to has no retain_until row at all: the api refuses it)
ALTER TABLE books_action_step ADD CONSTRAINT books_action_step_retention CHECK (retain_until IS NULL OR (step = 'prepared' AND body ->> 'period_to' ~ '^\d{4}-\d{2}-\d{2}$' AND retain_until >= (body ->> 'period_to')::date + interval '7 years'));

-- the stub a redacted body becomes: an allowlist, nothing per person
CREATE OR REPLACE FUNCTION public.books_action_stub(b jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('redacted', true) || COALESCE((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(b) e
    WHERE e.key IN ('kind', 'class', 'date', 'period_from', 'period_to', 'client_ref', 'gross', 'withheld', 'super') AND jsonb_typeof(e.value) IN ('string', 'number')), '{}'::jsonb)
$$;

-- insert-only for every role; the ONE exception is the body of a retained row becoming the stub, inside the redaction functions' flag
CREATE OR REPLACE FUNCTION public.books_action_step_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND current_setting('cb.books_action_redact', true) = 'on' AND OLD.retain_until IS NOT NULL AND OLD.step = 'prepared'
     AND (to_jsonb(NEW) - 'body') = (to_jsonb(OLD) - 'body')
     AND NEW.body IS NOT DISTINCT FROM public.books_action_stub(NEW.body) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Books action steps are insert-only: % on % is refused.', TG_OP, TG_TABLE_NAME;
END $$;
DROP TRIGGER IF EXISTS books_action_step_insert_only ON books_action_step;
CREATE TRIGGER books_action_step_insert_only BEFORE DELETE OR UPDATE ON books_action_step FOR EACH ROW EXECUTE FUNCTION public.books_action_step_guard();

-- the ONE update: p_store NULL = every store (the purge); p_past_only = only bodies past retain_until (any state), else only bodies of CLOSED actions. No grant: the two wrappers below call it as their owner.
CREATE OR REPLACE FUNCTION public.books_action_redact(p_store uuid, p_past_only boolean) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE removed integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolbypassrls OR rolsuper)) THEN
    RAISE EXCEPTION 'books_action_redact needs an owner with BYPASSRLS or superuser (% has neither); it refuses to run rather than redact nothing.', current_user;
  END IF;
  PERFORM set_config('cb.books_action_redact', 'on', true);
  UPDATE books_action_step p SET body = public.books_action_stub(p.body)
   WHERE p.step = 'prepared' AND p.retain_until IS NOT NULL AND p.body IS DISTINCT FROM public.books_action_stub(p.body)
     AND (p_store IS NULL OR p.store = p_store)
     AND (CASE WHEN p_past_only THEN p.retain_until < current_date
               ELSE EXISTS (SELECT 1 FROM books_action_step t WHERE t.action_id = p.action_id AND t.step IN ('returned', 'accepted', 'withdrawn')) END);
  GET DIAGNOSTICS removed = ROW_COUNT;
  PERFORM set_config('cb.books_action_redact', 'off', true);
  RETURN removed;
END $$;
REVOKE ALL ON FUNCTION public.books_action_redact(uuid, boolean) FROM PUBLIC;

-- the api's call in a closing step's own transaction: the caller's own store only (never an argument), closed actions only
CREATE OR REPLACE FUNCTION public.books_action_redact_closed() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE shop uuid := NULLIF(current_setting('app.current_entity', true), '')::uuid;
BEGIN
  IF shop IS NULL THEN RAISE EXCEPTION 'books_action_redact_closed needs a store in scope.'; END IF;
  RETURN public.books_action_redact(shop, false);
END $$;
REVOKE ALL ON FUNCTION public.books_action_redact_closed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.books_action_redact_closed() TO cb_app;

-- the ONE purge exit (cb_ops): every store, any state, past retain_until
CREATE OR REPLACE FUNCTION ops.f_books_action_body_purge() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RETURN public.books_action_redact(NULL, true);
END $$;
REVOKE ALL ON FUNCTION ops.f_books_action_body_purge() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.f_books_action_body_purge() TO cb_ops;

COMMIT;
