-- b981_entity_schemas_doors.sql — the two entity_schemas doors (ops.shop_has_catalogue, ops.shop_default_schema) join the b-chain (PLT-126, 27 Dec 2026).
-- WHY  they lived only in migrations/RUN-2026-11-14-b861-entity-schemas-fns.sql, outside the chain (tools/migrate.cjs CHAIN_SKIP), while the api refuses to start without them (lib/db-role.js ENTITY_DOORS):
--      a database built by the set-up alone had an api that never came up. b941 did the same for the two platform-count doors.
-- WHAT  the same two SECURITY DEFINER functions, body for body as the RUN file, search_path = '' (every name is schema-qualified). Grants as the RUN file: PUBLIC/anon/authenticated revoked, EXECUTE to cb_app only.
--      ONE DIFFERENCE: a door that is already there is LEFT as it is (body, owner and further grants), and a WARNING names it when its body is another one. The RUN file drops and makes ops.shop_default_schema again, which would change its owner to whoever runs it.
-- ⚠️ NOT RUN anywhere. On production Athi runs it (Supabase SQL editor, AS postgres, or any role that bypasses row security: the doors must see every shop's row; the file refuses otherwise).
--      Production has both doors already: there it makes nothing. Idempotent. Runs before or after the api. No table, column, row or policy changes: RLS untouched (that is b862, held).
-- ROLL BACK: none on a database whose api is running (the api needs both doors). Otherwise: DROP FUNCTION ops.shop_has_catalogue(uuid); DROP FUNCTION ops.shop_default_schema(uuid);
-- CHECK (read-only; two rows, every column true):
--    SELECT p.oid::regprocedure, p.prosecdef AS definer, EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c = 'search_path=""') AS pinned_path,
--           has_function_privilege('cb_app', p.oid, 'EXECUTE') AS app_open, (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = pg_get_userbyid(p.proowner)) AS owner_bypasses
--      FROM pg_proc p WHERE p.oid IN ('ops.shop_has_catalogue(uuid)'::regprocedure, 'ops.shop_default_schema(uuid)'::regprocedure);
-- OWNER: lib/db-role.js (asks for both at boot); callers lib/business-search.js, routes/relationships.js, routes/catalogue.js.
BEGIN;

DO $owner$
BEGIN
  IF NOT COALESCE((SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user), false) THEN
    RAISE EXCEPTION 'b981: run this file as postgres (rolsuper or rolbypassrls); the doors must bypass row security' USING ERRCODE = '42501';
  END IF;
END
$owner$;

DO $guard$
BEGIN
  IF (SELECT data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'entity_schemas' AND column_name = 'schema_version') IS DISTINCT FROM 'integer' THEN
    RAISE EXCEPTION 'b981: entity_schemas.schema_version is not integer in this database; fix the declared type of ops.shop_default_schema first' USING ERRCODE = '42804';
  END IF;
END
$guard$;

DO $doors$
BEGIN
  IF to_regprocedure('ops.shop_has_catalogue(uuid)') IS NULL THEN
    CREATE FUNCTION ops.shop_has_catalogue(p_entity uuid)
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.entity_schemas s WHERE s.entity_id = p_entity AND s.status = 'active' AND s.is_default = true)
$fn$;
  END IF;
  IF to_regprocedure('ops.shop_default_schema(uuid)') IS NULL THEN
    CREATE FUNCTION ops.shop_default_schema(p_entity uuid)
    RETURNS TABLE (schema_id uuid, schema_version integer)
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = ''
    AS $fn$
  SELECT s.schema_id, s.schema_version FROM public.entity_schemas s
   WHERE s.entity_id = p_entity AND s.status = 'active' AND s.is_default = true
   ORDER BY s.created_at DESC LIMIT 1
$fn$;
  END IF;
END
$doors$;

-- A door that was there and says something else is NAMED, never changed (PLT-126): the two values are md5 of each body above with every run of white space as one blank; the check of this file works them out again.
DO $differs$
DECLARE
  found record;
BEGIN
  FOR found IN
    SELECT want.door
      FROM (VALUES ('ops.shop_has_catalogue(uuid)', 'a378e919cad596b7f69b1cac7953f4d7'), ('ops.shop_default_schema(uuid)', 'd4401b12f67809a6ad3c88fbf6872511')) AS want(door, body_md5)
      JOIN pg_catalog.pg_proc p ON p.oid = to_regprocedure(want.door)
     WHERE md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) <> want.body_md5
  LOOP
    RAISE WARNING 'b981: % was already there and its text differs from this file; it was left as it is, compare the two', found.door;
  END LOOP;
END
$differs$;

REVOKE ALL ON FUNCTION ops.shop_has_catalogue(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.shop_default_schema(uuid) FROM PUBLIC;
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION ops.shop_has_catalogue(uuid) FROM anon;
    REVOKE ALL ON FUNCTION ops.shop_default_schema(uuid) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION ops.shop_has_catalogue(uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION ops.shop_default_schema(uuid) FROM authenticated;
  END IF;
END
$do$;
GRANT USAGE ON SCHEMA ops TO cb_app;
GRANT EXECUTE ON FUNCTION ops.shop_has_catalogue(uuid) TO cb_app;
GRANT EXECUTE ON FUNCTION ops.shop_default_schema(uuid) TO cb_app;
COMMIT;
