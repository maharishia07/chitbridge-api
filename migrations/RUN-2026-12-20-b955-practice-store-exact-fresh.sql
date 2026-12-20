-- RUN-2026-12-20-b955-practice-store-exact-fresh.sql — for Athi: paste into the Supabase SQL editor AS postgres (an owner with BYPASSRLS), SIT first, AFTER b925. Byte-for-byte b955_practice_store_exact_fresh.sql after the DB-79 gate (cb-db, 20 Dec); if b955 changes, regen.
-- schema-lint: allow R8 byte-for-byte copy of b955_practice_store_exact_fresh.sql: replayed after it the lint sees the columns twice; Athi runs ONE of the two on a database, never both

-- b955_practice_store_exact_fresh.sql — makes the stored client health (b925) EXACT, so the firm client list can serve it (A0-13, 20 Dec 2026).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first; lanes may run it on a SIT box's own test DB. Safe to repeat (IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS first).
--    It needs b925 first. Until it runs the api answers as before (the live read of every client); schema.hasColumn('client_health_summary', 'computed_snapshot') decides, never a 500.
-- NUMBER. api develop ends at b954 (checked 20 Dec 2026, no open PR holds a b955 file).
-- WHY. A stored row is served only when NO books change can have happened since it was computed. b925's stamp could not promise that, two ways (cb-critic 20 Dec):
--    (1) the 5-second debounce in books_touch_new skipped a stamp when the row was touched less than 5 s ago, so a write 3 s after a stamp left touched_at older than a compute made in between: a stale row looked fresh;
--    (2) computed_at was stamped at WRITE time (now() of the upsert), after the books were read, so a write between the read and the stamp looked older than the compute.
-- WHAT IT DOES (one idea, no clocks): the touch row now carries the XID of the last writing transaction, the stored row carries the SNAPSHOT taken BEFORE its books were read.
--    A row is fresh when the last writer's transaction is visible in that snapshot (pg_visible_in_snapshot): it had committed before the compute began, so the compute saw it. A writer still running, or committed after the
--    snapshot, is not visible, so the row reads stale: the error can only go toward recomputing, never toward serving old figures. No debounce (a statement stamps once per transaction, not once per 5 s).
-- LOOKED AT (DISCIPLINES 4a): b925 (the two tables, both forced-RLS, the enumeration definer), books_insert_only (journal_entry stays insert-only: the triggers write ANOTHER table), ops.f_health_pairs (replaced here, one column added).
--    Stamps still missing from b925, now added: ledger_account (a role or group change moves the margin and the sales figures), customer_list.credit_days (the late-debtor ageing reads it), entity_governance (the year start and registration day).
--    NOT stamped, by decision (a rule fixed once any transaction exists, see the accounting pack): identities country / timezone / currency. The reader also compares the live grant (granted, expires, costs flag) with the stored row.
-- RESTORE NOTE: after a dump/restore into a NEW cluster (not physical restore, PITR or pg_upgrade) xids restart: run UPDATE client_health_summary SET computed_snapshot = NULL (every row reads stale and is recomputed), else an old snapshot with a large xmin could make a new write look visible (stale row served as fresh). cb-continuity: add it to the restore drill.
-- RLS: no new table. client_health_summary gets two columns (its firm policy unchanged); client_books_touch gets one (its own-entity policy unchanged). ops.f_health_fresh() is a DEFINER (the firm cannot read the touch table, by design)
--    bound to the CALLER'S OWN binding (app.current_entity), so a firm cannot ask about another firm's clients; it returns ids and one boolean. EXECUTE to cb_app only.
-- INDEX: none new: the function joins on the three primary keys (grant → touch by entity_id, → summary by firm, client, grant_id); b925's client_health_summary_client_idx and the grant table's grantee index serve the rest.
-- ROLL BACK: DROP FUNCTION ops.f_health_fresh(); then re-run b925 (restores the debounced stamps and the 6-column enumeration); the added columns may stay (unused).
-- CHECKS to run after it (each must answer true):
--    SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'client_books_touch' AND column_name = 'touch_xid');
--    SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'client_health_summary' AND column_name IN ('computed_snapshot'));
--    SELECT NOT has_function_privilege('public', 'ops.f_health_fresh()', 'EXECUTE');
--    SELECT (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'books_touch_%' AND NOT tgisinternal) >= 8;

BEGIN;
SET LOCAL lock_timeout = '5s';
-- the two definers below read or write FORCE-RLS tables: they work only for an owner that bypasses RLS (cb-db 20 Dec)
DO $$ BEGIN IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN RAISE EXCEPTION 'b955 needs an owner with BYPASSRLS'; END IF; END $$;

ALTER TABLE client_books_touch ADD COLUMN IF NOT EXISTS touch_xid xid8;
-- every existing stamp is taken as "written by this transaction": any stored row computed after this file runs sees it as visible (fresh), and a row computed before has no snapshot (stale, recomputed)
UPDATE client_books_touch SET touch_xid = pg_current_xact_id() WHERE touch_xid IS NULL;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM client_books_touch WHERE touch_xid IS NULL) THEN RAISE EXCEPTION 'b955 backfill left a stamp without an xid'; END IF; END $$;
-- one dead tuple per writing transaction per client: keep the pages tidy
ALTER TABLE client_books_touch SET (fillfactor = 70, autovacuum_vacuum_scale_factor = 0, autovacuum_vacuum_threshold = 200);
ALTER TABLE client_health_summary SET (fillfactor = 80);

ALTER TABLE client_health_summary ADD COLUMN IF NOT EXISTS computed_snapshot pg_snapshot;  -- the snapshot taken BEFORE the books were read: NULL = computed before b955 (stale)
ALTER TABLE client_health_summary ADD COLUMN IF NOT EXISTS computed_today date;           -- the `today` the row's figures were shaped on (the firm's shop day: ages and due days move with it)

/* the stamp: ONE upsert per statement, one stamp per transaction (the same transaction stamping again changes nothing), the writer's xid kept. Rows are locked in entity order so two statements over several clients cannot deadlock. INVOKER rights: the writer's own binding. */
CREATE OR REPLACE FUNCTION public.books_touch_new() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.client_books_touch (entity_id, touched_at, touch_xid)
    SELECT DISTINCT n.entity_id, now(), pg_current_xact_id() FROM nt n WHERE n.entity_id IS NOT NULL ORDER BY 1
    ON CONFLICT (entity_id) DO UPDATE SET touched_at = now(), touch_xid = pg_current_xact_id() WHERE public.client_books_touch.touch_xid IS DISTINCT FROM pg_current_xact_id();
  RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION public.books_touch_old() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.client_books_touch (entity_id, touched_at, touch_xid)
    SELECT DISTINCT o.entity_id, now(), pg_current_xact_id() FROM ot o WHERE o.entity_id IS NOT NULL ORDER BY 1
    ON CONFLICT (entity_id) DO UPDATE SET touched_at = now(), touch_xid = pg_current_xact_id() WHERE public.client_books_touch.touch_xid IS DISTINCT FROM pg_current_xact_id();
  RETURN NULL;
END $$;

/* the tables b925 did not stamp whose rows the practice statement reads: ledger_account joins the statement triggers (entity_id) */
DO $do$
BEGIN
  IF to_regclass('public.ledger_account') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS books_touch_ins ON public.ledger_account;
    CREATE TRIGGER books_touch_ins AFTER INSERT ON public.ledger_account REFERENCING NEW TABLE AS nt FOR EACH STATEMENT EXECUTE FUNCTION public.books_touch_new();
    DROP TRIGGER IF EXISTS books_touch_upd ON public.ledger_account;
    CREATE TRIGGER books_touch_upd AFTER UPDATE ON public.ledger_account REFERENCING NEW TABLE AS nt FOR EACH STATEMENT EXECUTE FUNCTION public.books_touch_new();
  END IF;
END $do$;

/* a table whose client is named by ANOTHER column (customer_list.owner_entity_id) or that changes only in some columns: a row trigger with a WHEN, a DEFINER function owned by the migration role (the writer may be bound to another entity; an RLS refusal here
   would fail the customer edit, and swallowing it would hide the stamp). The key column is the trigger's argument, never data. */
CREATE OR REPLACE FUNCTION public.books_touch_key() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE who uuid;
BEGIN
  who := NULLIF(to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END) ->> TG_ARGV[0], '')::uuid;
  IF who IS NOT NULL THEN
    INSERT INTO public.client_books_touch (entity_id, touched_at, touch_xid) VALUES (who, now(), pg_current_xact_id())
      ON CONFLICT (entity_id) DO UPDATE SET touched_at = now(), touch_xid = pg_current_xact_id() WHERE public.client_books_touch.touch_xid IS DISTINCT FROM pg_current_xact_id();
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.books_touch_key() FROM PUBLIC;

DO $do$
BEGIN
  IF to_regclass('public.customer_list') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS books_touch_ins ON public.customer_list;
    CREATE TRIGGER books_touch_ins AFTER INSERT OR DELETE ON public.customer_list FOR EACH ROW EXECUTE FUNCTION public.books_touch_key('owner_entity_id');
    DROP TRIGGER IF EXISTS books_touch_upd ON public.customer_list;
    CREATE TRIGGER books_touch_upd AFTER UPDATE ON public.customer_list FOR EACH ROW WHEN (OLD.credit_days IS DISTINCT FROM NEW.credit_days) EXECUTE FUNCTION public.books_touch_key('owner_entity_id');
  END IF;
  IF to_regclass('public.entity_governance') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS books_touch_ins ON public.entity_governance;
    CREATE TRIGGER books_touch_ins AFTER INSERT ON public.entity_governance FOR EACH ROW EXECUTE FUNCTION public.books_touch_key('entity_id');
    DROP TRIGGER IF EXISTS books_touch_upd ON public.entity_governance;
    CREATE TRIGGER books_touch_upd AFTER UPDATE ON public.entity_governance FOR EACH ROW WHEN (OLD.fy_start_month IS DISTINCT FROM NEW.fy_start_month OR OLD.tax_registration IS DISTINCT FROM NEW.tax_registration) EXECUTE FUNCTION public.books_touch_key('entity_id');
  END IF;
END $do$;

/* the firm-scoped freshness: one row per live-or-not grant of the CALLER'S firm (its own binding, never an argument): is the stored row's snapshot after the client's last books write. Ids and one boolean, nothing a name or an amount could ride. */
DROP FUNCTION IF EXISTS ops.f_health_fresh();
CREATE FUNCTION ops.f_health_fresh()
RETURNS TABLE(client_entity uuid, grant_id uuid, books_fresh boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT g.grantor_entity, g.grant_id,
         (s.computed_snapshot IS NOT NULL AND (t.touch_xid IS NULL OR pg_visible_in_snapshot(t.touch_xid, s.computed_snapshot)))
    FROM public.books_access_grant g
    LEFT JOIN public.client_books_touch t ON t.entity_id = g.grantor_entity
    LEFT JOIN public.client_health_summary s ON s.firm_entity_id = g.grantee_entity AND s.client_entity_id = g.grantor_entity AND s.grant_id = g.grant_id
   WHERE g.grantee_entity = NULLIF(current_setting('app.current_entity', true), '')::uuid AND g.revoked_at IS NULL AND g.expires_at > now()
$$;
REVOKE ALL ON FUNCTION ops.f_health_fresh() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.f_health_fresh() TO cb_app;

/* the sweep's enumeration: the same ids and stamps as b925, plus the exact verdict (the sweep reads it through the ONE isFresh, lib/practice-rollup) */
DROP FUNCTION IF EXISTS ops.f_health_pairs();
CREATE FUNCTION ops.f_health_pairs()
RETURNS TABLE(firm_entity uuid, client_entity uuid, grant_id uuid, can_see_costs boolean, touched_at timestamptz, computed_at timestamptz, books_fresh boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT g.grantee_entity, g.grantor_entity, g.grant_id, g.can_see_costs, t.touched_at, s.computed_at,
         (s.computed_snapshot IS NOT NULL AND (t.touch_xid IS NULL OR pg_visible_in_snapshot(t.touch_xid, s.computed_snapshot)))
    FROM public.books_access_grant g
    LEFT JOIN public.client_books_touch t ON t.entity_id = g.grantor_entity
    LEFT JOIN public.client_health_summary s ON s.firm_entity_id = g.grantee_entity AND s.client_entity_id = g.grantor_entity AND s.grant_id = g.grant_id
   WHERE g.revoked_at IS NULL AND g.expires_at > now()
$$;
REVOKE ALL ON FUNCTION ops.f_health_pairs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.f_health_pairs() TO cb_app;

COMMIT;
