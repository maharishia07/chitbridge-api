-- b941_ops_identity_platform_counts.sql — the two platform-count doors (ops.identities_governed_count, ops.identities_public_under) join the b-chain (p1-db-1216 row 7, walk 16 Dec 2026).
-- WHY  they lived only in migrations/RUN-2026-11-26-identity-platform-counts.sql (SEC-198), outside the chain, so a database built from migrations/ alone lacked them and lib/platform-count.js logged
--      `function ops.identities_public_under(unknown) does not exist` (42883) on every call before falling back to the old read (which sees 0 rows under a shop's RLS binding once b860 is in).
-- WHAT  the same two SECURITY DEFINER functions, body for body as the RUN file (CREATE OR REPLACE), search_path = '' (empty: pg_temp is never searched, b906; every name is schema-qualified). Each returns ONE NUMBER.
--       Grants as the RUN file: PUBLIC/anon/authenticated revoked, EXECUTE to cb_app only (Athi decision 2026-11-26).
-- ⚠️ NOT RUN on production · Athi runs it (Supabase SQL editor, AS postgres, or any role that bypasses row security: the definers must see every row; the file refuses otherwise). Safe to repeat; if the RUN file was already run the result is identical.
--      Production needs this ONLY if RUN-2026-11-26-identity-platform-counts.sql was never run there (the check below returns fewer than 2 rows). No table, column, row or policy changes: RLS untouched.
-- ROLL BACK: DROP FUNCTION ops.identities_governed_count(uuid); DROP FUNCTION ops.identities_public_under(text);  (the api falls back to the logged old read)
-- CHECK (read-only): SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'ops' AND p.proname IN ('identities_governed_count','identities_public_under');   (2 rows)
-- LOOKED AT: git grep identities_public_under on origin/develop: only the RUN file, lib/platform-count.js and the sec-199 real-stack script. b941 is free (open PR branches use b940 only).
-- OWNER: lib/platform-count.js (the only caller).
BEGIN;

DO $owner$
BEGIN
  IF NOT COALESCE((SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user), false) THEN
    RAISE EXCEPTION 'b941: run this file as postgres (rolsuper or rolbypassrls); the definers must bypass row security' USING ERRCODE = '42501';
  END IF;
END
$owner$;

CREATE SCHEMA IF NOT EXISTS ops;

/* how many identities a root governs (routes/governance.js countEntities) */
CREATE OR REPLACE FUNCTION ops.identities_governed_count(p_root uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT count(*)::int FROM public.identities WHERE governed_by = p_root
$fn$;

/* how many active, public-catalogue shops sit under a handle: user_id starts with `p_handle` + '.' (routes/entities.js network_public_count); LIKE metacharacters in the handle are escaped here */
CREATE OR REPLACE FUNCTION ops.identities_public_under(p_handle text)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT count(*)::int FROM public.identities
   WHERE p_handle IS NOT NULL AND length(p_handle) > 0
     AND lower(user_id) LIKE replace(replace(replace(lower(p_handle), '\', '\\'), '%', '\%'), '_', '\_') || '.%' ESCAPE '\'
     AND identity_type = 'entity' AND status = 'active' AND catalogue_visibility = 'public'
$fn$;

REVOKE ALL ON FUNCTION ops.identities_governed_count(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.identities_public_under(text) FROM PUBLIC;
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION ops.identities_governed_count(uuid) FROM anon;
    REVOKE ALL ON FUNCTION ops.identities_public_under(text) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION ops.identities_governed_count(uuid) FROM authenticated;
    REVOKE ALL ON FUNCTION ops.identities_public_under(text) FROM authenticated;
  END IF;
END
$do$;
GRANT USAGE ON SCHEMA ops TO cb_app;
GRANT EXECUTE ON FUNCTION ops.identities_governed_count(uuid) TO cb_app;
GRANT EXECUTE ON FUNCTION ops.identities_public_under(text) TO cb_app;
COMMIT;
