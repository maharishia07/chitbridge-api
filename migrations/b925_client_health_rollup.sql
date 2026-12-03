-- b925_client_health_rollup.sql — the firm client list's STORED per-client health (Athi 3 Dec 2026, option A; REQ PM/REQ-CLIENT-HEALTH-ROLLUP-2026-12-03.md, docs PR #267).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat (IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS first). It touches no row of any existing table.
--    The api is correct BEFORE and AFTER this file runs: until it runs, the practice list answers as today (the whole read, capped at MAX_CLIENTS, `truncated` said in words); schema.hasTable decides, never a 500.
-- NUMBER. api develop ends at b924 (checked 3 Dec 2026) → b925. Check the open PRs for a reserved b925 and rename before landing if another round took it.
-- LOOKED AT (DISCIPLINES 4a): books_access_grant (b863/b866: a firm may hold an auditor AND an adviser grant for one client, so the key carries grant_id); books_insert_only() (the books tables stay insert-only: the
--    triggers below only write ANOTHER table, they never update a books row); ops.f_books_enabled (the DEFINER precedent: ids only); b863 (the entity-policy pattern).
-- WHAT IT IS.
--    client_health_summary  one row per (firm, client, grant): the shaped practice row the ONE engine (lib/books-practice computeRows + lib/practice-health) computed, the sort keys the list pages on, the stamp it was
--                           computed at and for which client shop day, and the costs flag it was computed under. The ONLY writer is lib/practice-rollup.js. RLS: the FIRM's own rows only.
--                           Not insert-only: a refresh updates the row and the sweep deletes the rows of an ended grant (the one table here that needs DELETE).
--    client_books_touch     one row per client: touched_at, bumped by a statement-level trigger on each books table (one upsert per statement, debounced 5 s). stale = touched_at > computed_at. No health formula in it.
--    ops.f_health_pairs()   SECURITY DEFINER, ids and stamps only: (firm_entity, client_entity, grant_id, can_see_costs, touched_at, computed_at) of every grant that is not revoked and not past its end. It does NOT
--                           test the network edge (that SQL lives once, in lib/network-membership isGrantParentSql): the worker puts every pair through lib/books-grant liveById before it computes or stores anything.
-- OWNER: lib/practice-rollup.js (the one writer) · tests/practice-rollup-*.test.cjs · cb-db for the gate (DB-79), cb-security for the function.
-- ROLL BACK (nothing else reads these before the build ships): DROP FUNCTION IF EXISTS ops.f_health_pairs(); DROP TABLE IF EXISTS client_health_summary; DROP TABLE IF EXISTS client_books_touch;
--    DROP FUNCTION IF EXISTS public.books_touch_new(); DROP FUNCTION IF EXISTS public.books_touch_old();  (the triggers go with their tables' functions: DROP TRIGGER ... books_touch_* first)
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'two tables forced RLS' AS what, (SELECT count(*) FROM pg_class WHERE relname IN ('client_health_summary', 'client_books_touch') AND relrowsecurity AND relforcerowsecurity) = 2 AS ok
--    UNION ALL SELECT 'function is definer with a pinned path', EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'ops' AND p.proname = 'f_health_pairs' AND p.prosecdef AND p.proconfig::text LIKE '%pg_temp%')
--    UNION ALL SELECT 'no PUBLIC execute', NOT has_function_privilege('public', 'ops.f_health_pairs()', 'EXECUTE')
--    UNION ALL SELECT 'a touch trigger on each books table that exists', (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'books_touch_%' AND NOT tgisinternal) >= 1;
-- RLS: both tables ENABLE + FORCE. client_health_summary: policy on firm_entity_id = the binding's app.current_entity, USING and WITH CHECK; no policy for a client entity. client_books_touch: policy on entity_id (the client
--    writes its own stamp inside its own write; the worker reads it only through ops.f_health_pairs). cb_app: summary SELECT, INSERT, UPDATE, DELETE; touch SELECT, INSERT, UPDATE. cb_backup SELECT on both.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS client_health_summary (
  firm_entity_id   uuid        NOT NULL,
  client_entity_id uuid        NOT NULL,
  grant_id         uuid        NOT NULL,
  computed_at      timestamptz,                       -- NULL while pending (a live grant, nothing computed yet)
  computed_for_day date,                              -- the CLIENT's own shop day the figures are of (lib/shop-clock), never the firm's
  costs_ok         boolean     NOT NULL DEFAULT false, -- the grant's can_see_costs when computed: a live flag that differs withholds the costed figures
  pending          boolean     NOT NULL DEFAULT true,
  status_rank      smallint    NOT NULL DEFAULT 9,     -- practice-health ORDER, 9 = pending (sorts last)
  action_count     integer     NOT NULL DEFAULT 0,
  oldest_days      integer,                            -- NULL sorts last (practice-health byOldest)
  name_key         text        COLLATE "C" NOT NULL DEFAULT '', -- written by the engine (the one collation key), bytes, never the database's collation
  facts            jsonb       NOT NULL DEFAULT '{}'::jsonb,   -- only what practice-health.bandOf reads, NO per-caller figure (changed, role, read_only, holder)
  row_json         jsonb       NOT NULL DEFAULT '{}'::jsonb,   -- the shaped practice row minus the per-caller parts
  CONSTRAINT client_health_summary_pk PRIMARY KEY (firm_entity_id, client_entity_id, grant_id),
  CONSTRAINT client_health_summary_not_self CHECK (firm_entity_id <> client_entity_id));
-- WHY: the keyset page of the urgency order (health, then the work waiting, then the name key, then the client): the firm's list at 1,000 clients reads one page of it
CREATE INDEX IF NOT EXISTS client_health_summary_urgency_idx ON client_health_summary (firm_entity_id, status_rank, action_count DESC, name_key, client_entity_id) WHERE NOT pending;
-- WHY: the keyset page of the oldest-wait order (the auditor seat): longest-waiting query first, no wait last
CREATE INDEX IF NOT EXISTS client_health_summary_oldest_idx ON client_health_summary (firm_entity_id, oldest_days DESC NULLS LAST, name_key, client_entity_id) WHERE NOT pending;
-- WHY: the sweep deletes by client and the enumeration joins by client; the primary key leads with the firm
CREATE INDEX IF NOT EXISTS client_health_summary_client_idx ON client_health_summary (client_entity_id);

ALTER TABLE client_health_summary ENABLE ROW LEVEL SECURITY;  ALTER TABLE client_health_summary FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS firm_rows ON client_health_summary;
CREATE POLICY firm_rows ON client_health_summary FOR ALL
  USING (firm_entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (firm_entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON client_health_summary FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON client_health_summary TO cb_app;
GRANT SELECT ON client_health_summary TO cb_backup;

CREATE TABLE IF NOT EXISTS client_books_touch (
  entity_id  uuid        PRIMARY KEY,
  touched_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE client_books_touch ENABLE ROW LEVEL SECURITY;  ALTER TABLE client_books_touch FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_stamp ON client_books_touch;
CREATE POLICY own_stamp ON client_books_touch FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON client_books_touch FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON client_books_touch TO cb_app;
GRANT SELECT ON client_books_touch TO cb_backup;

/* the stamp: ONE upsert per statement (a bulk post is one), debounced to 5 s (the stale test touched_at > computed_at lags by at most that). INVOKER rights: it runs under the writer's own client binding, so RLS passes.
   Two functions, because a transition table named nt exists only for INSERT/UPDATE and ot only for DELETE. */
CREATE OR REPLACE FUNCTION public.books_touch_new() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.client_books_touch (entity_id, touched_at)
    SELECT DISTINCT n.entity_id, now() FROM nt n WHERE n.entity_id IS NOT NULL
    ON CONFLICT (entity_id) DO UPDATE SET touched_at = now() WHERE public.client_books_touch.touched_at < now() - interval '5 seconds';
  RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION public.books_touch_old() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.client_books_touch (entity_id, touched_at)
    SELECT DISTINCT o.entity_id, now() FROM ot o WHERE o.entity_id IS NOT NULL
    ON CONFLICT (entity_id) DO UPDATE SET touched_at = now() WHERE public.client_books_touch.touched_at < now() - interval '5 seconds';
  RETURN NULL;
END $$;

/* a touch trigger on each books table that exists (a table made by a later file is covered by tests/books-touch-coverage.test.cjs, which fails a books table with an entity_id and no trigger unless reviewed-exempt) */
DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['journal_entry', 'bank_rec_log', 'review_mark', 'fiscal_period', 'books_setting', 'party_item', 'chit_messages'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS books_touch_ins ON public.%I', t);
      EXECUTE format('CREATE TRIGGER books_touch_ins AFTER INSERT ON public.%I REFERENCING NEW TABLE AS nt FOR EACH STATEMENT EXECUTE FUNCTION public.books_touch_new()', t);
      -- INSERT only: journal_entry is insert-only (books_insert_only refuses UPDATE and DELETE); chit_messages: a query thread's last message is what on_us reads, a read mark or keep (UPDATE) must not stamp. The rest also change by UPDATE
      IF t NOT IN ('journal_entry', 'chit_messages') THEN
        EXECUTE format('DROP TRIGGER IF EXISTS books_touch_upd ON public.%I', t);
        EXECUTE format('CREATE TRIGGER books_touch_upd AFTER UPDATE ON public.%I REFERENCING NEW TABLE AS nt FOR EACH STATEMENT EXECUTE FUNCTION public.books_touch_new()', t);
      END IF;
    END IF;
  END LOOP;
END $do$;

/* the worker's enumeration: ids and stamps only (cb-security 3 Dec: nothing a name or an amount could ride). Not revoked and not past its end; the network edge is the worker's liveById. EXECUTE to cb_app only. */
DROP FUNCTION IF EXISTS ops.f_health_pairs();
CREATE FUNCTION ops.f_health_pairs()
RETURNS TABLE(firm_entity uuid, client_entity uuid, grant_id uuid, can_see_costs boolean, touched_at timestamptz, computed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT g.grantee_entity, g.grantor_entity, g.grant_id, g.can_see_costs, t.touched_at, s.computed_at
    FROM public.books_access_grant g
    LEFT JOIN public.client_books_touch t ON t.entity_id = g.grantor_entity
    LEFT JOIN public.client_health_summary s ON s.firm_entity_id = g.grantee_entity AND s.client_entity_id = g.grantor_entity AND s.grant_id = g.grant_id
   WHERE g.revoked_at IS NULL AND g.expires_at > now()
$$;
REVOKE ALL ON FUNCTION ops.f_health_pairs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.f_health_pairs() TO cb_app;

COMMIT;
