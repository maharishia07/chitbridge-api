-- b983_client_access.sql — NET-131: an accountant firm asks an existing business for access; the owner's one yes connects and gives it.
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (gate DB-79, cb-db). Safe to run twice. It changes no existing row.
--    Before it runs, a firm's ask WITH access answers in words (503, "arrives after the next update"); everything else works as before.
-- NUMBER. api develop ends at b980 (checked 27 Dec 2026); b981 and b982 are held by other rounds → b983.
-- LOOKED AT (DISCIPLINES 4a): b860/b909 (identities row security), b941 (the ops.* SECURITY DEFINER pattern), b863 (the grant: a row there is access given, so a waiting ask cannot live there).
-- WHAT IT DOES. cb_edge.asked = what a firm asked to do with a business's books, and the name it typed; written once with the ask, never updated. books_access_grant stays the only truth about access.
--    One open ask or connection of a firm and a business (a second press that races past the api's check is refused by the database).
--    identities_read_my_firm: under row security (b860) a business could not see the firm that is its accountant, so the grant's own "is this your parent" test answered no. A business may READ the
--    identity row of a business that has an agency edge (accepted) over it. SELECT only; inert while row security is off.
--    ⚠️ FOR cb-db: the policy and its function are NEEDED ONLY once b860 is on (it is off in production, checked 26 Nov). The column and the index are what this feature needs today; the policy part
--    can be taken with b860 instead. It is here because the feature was proved with b860 on and fails without it (tests/net-131-client-access.realstack.cjs part 9).
-- BEFORE (read-only, must give no row; if it gives rows, end the extra connections first):
--    SELECT parent_id, child_id, count(*) FROM cb_edge WHERE type = 'agency' AND state IN ('requested','active','suspended') GROUP BY 1, 2 HAVING count(*) > 1;
-- ROLL BACK: DROP POLICY IF EXISTS identities_read_my_firm ON identities; DROP FUNCTION IF EXISTS ops.identities_my_firm_bridges(); DROP INDEX IF EXISTS cb_edge_one_open_agency; ALTER TABLE cb_edge DROP COLUMN IF EXISTS asked;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'the column' AS what, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'cb_edge' AND column_name = 'asked') AS ok
--    UNION ALL SELECT 'one open agency ask', to_regclass('public.cb_edge_one_open_agency') IS NOT NULL
--    UNION ALL SELECT 'the firm policy', (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.identities'::regclass AND polname = 'identities_read_my_firm') = 1;

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $owner$
BEGIN
  IF NOT COALESCE((SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user), false) THEN
    RAISE EXCEPTION 'b983: run this file as postgres (rolsuper or rolbypassrls); the definer must bypass row security' USING ERRCODE = '42501';
  END IF;
END
$owner$;

ALTER TABLE public.cb_edge ADD COLUMN IF NOT EXISTS asked jsonb;
ALTER TABLE public.cb_edge DROP CONSTRAINT IF EXISTS cb_edge_asked_agency;
ALTER TABLE public.cb_edge ADD CONSTRAINT cb_edge_asked_agency CHECK (asked IS NULL OR type = 'agency');

CREATE UNIQUE INDEX IF NOT EXISTS cb_edge_one_open_agency ON public.cb_edge (parent_id, child_id) WHERE type = 'agency' AND state IN ('requested', 'active', 'suspended');

CREATE SCHEMA IF NOT EXISTS ops;
GRANT USAGE ON SCHEMA ops TO cb_app;

CREATE OR REPLACE FUNCTION ops.identities_my_firm_bridges() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT p.bridge_id::text FROM public.identities me
    JOIN public.cb_entity c ON c.bridge_id = me.bridge_id
    JOIN public.cb_edge e ON e.child_id = c.id AND e.type = 'agency' AND e.state IN ('active', 'suspended')
    JOIN public.cb_entity p ON p.id = e.parent_id
   WHERE me.identity_id = NULLIF(pg_catalog.current_setting('app.current_entity', true), '')::uuid
$fn$;
REVOKE ALL ON FUNCTION ops.identities_my_firm_bridges() FROM PUBLIC;
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN REVOKE ALL ON FUNCTION ops.identities_my_firm_bridges() FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN REVOKE ALL ON FUNCTION ops.identities_my_firm_bridges() FROM authenticated; END IF;
END
$grants$;
GRANT EXECUTE ON FUNCTION ops.identities_my_firm_bridges() TO cb_app;

DROP POLICY IF EXISTS identities_read_my_firm ON public.identities;
CREATE POLICY identities_read_my_firm ON public.identities FOR SELECT
  USING (identity_type = 'entity' AND bridge_id IN (SELECT ops.identities_my_firm_bridges()));

COMMIT;
