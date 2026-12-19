-- schema-lint: allow R8 byte-for-byte copy of b953_rls_shared_tables_additive_db103.sql: Athi runs ONE of the two on a database, never both
-- RUN-2026-12-19-b953-rls_shared_tables_additive_db103.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte b953_rls_shared_tables_additive_db103.sql below this line.
-- b953_rls_shared_tables_additive_db103.sql — DB-103 follow-up, STEP 1 of 2 (lane rls-b855-1219, 19 Dec 2026): the additive half of closing three holes the critic found in b855. b855/b865 stay byte-for-byte as they are.
--
-- ⚠️ DRAFT · NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to re-run (CREATE OR REPLACE, DROP POLICY IF EXISTS then CREATE, REVOKE/GRANT repeat); touches no rows.
--    ORDER: 1 deploy the api that carries this change (it works with or without this file: ownerOfMedia falls back to the old read while ops.media_owner_of is missing)
--           2 b855 and b865 (if not already run)   3 THIS FILE   4 b954 (the restrictive half; never before the api is live AND this file has run)
--    Nothing here removes a right the api uses today: it ADDS a function and NARROWS two things the code never does (rewrite the sender's columns; answer a request that is not pending).
--
-- (b) connections: the receiver's UPDATE policy let the receiver rewrite the sender's columns, and flip an answered request back. A policy cannot name columns, so the privilege does:
--     cb_app may UPDATE (status, responded_at) only (the one statement in the api: routes/connections.js PUT /:id/respond, which already filters status = 'pending'); the policy now also says USING status = 'pending'.
--     DELETE stays with no policy and no api path (default deny, by design; purge_test_entities runs as the owner role).
-- (c) media_blobs, the door that replaces the read-wide policy: ops.media_owner_of(uuid) answers WHO owns the picture with this media id (the entity id only: never a key, never bytes). The public picture
--     route has no shop bound yet, so it asks here instead of reading the table. SECURITY DEFINER, search_path '' (every name schema-qualified), STABLE, PUBLIC/anon/authenticated revoked, EXECUTE to cb_app only.
--     The definer's owner must bypass row security (FORCE RLS binds an owner without BYPASSRLS): the file stops with an error if the role running it neither is superuser nor has BYPASSRLS.
--     ⚠️ ATHI CONFIRMS before running (as for b857): Dashboard > Settings > API > Exposed schemas does NOT list ops.
-- ROLL BACK: (b) GRANT UPDATE ON connections TO cb_app; and re-create the b855 policy connections_respond_receiver (without the status test).  (c) DROP FUNCTION IF EXISTS ops.media_owner_of(uuid);
-- CHECK (read-only, expect ok = true on every row):
--    SELECT 'cb_app cannot update connections.from_entity_id' AS what, NOT has_column_privilege('cb_app','connections','from_entity_id','UPDATE') AS ok
--    UNION ALL SELECT 'cb_app can update connections.status', has_column_privilege('cb_app','connections','status','UPDATE')
--    UNION ALL SELECT 'ops.media_owner_of is a closed definer', (SELECT prosecdef AND NOT has_function_privilege('public', oid, 'EXECUTE') AND has_function_privilege('cb_app', oid, 'EXECUTE') FROM pg_proc WHERE oid = 'ops.media_owner_of(uuid)'::regprocedure);
-- RLS: ON/FORCE unchanged. Grants: connections UPDATE narrowed (grep: only routes/connections.js updates it; no ON CONFLICT on that table).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- (b)
REVOKE UPDATE ON connections FROM cb_app;
GRANT UPDATE (status, responded_at) ON connections TO cb_app;
DROP POLICY IF EXISTS connections_respond_receiver ON connections;
CREATE POLICY connections_respond_receiver ON connections FOR UPDATE
  USING      (to_entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid AND status = 'pending')
  WITH CHECK (to_entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);

-- (c)
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'b953: run this file as a role that bypasses row security (postgres in the Supabase editor): the definer would read zero rows';
  END IF;
END
$guard$;
CREATE OR REPLACE FUNCTION ops.media_owner_of(p_mid uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT b.entity_id FROM public.media_blobs b WHERE pg_catalog.right(b.key, 37) = '/' || p_mid::pg_catalog.text LIMIT 1
$fn$;
REVOKE ALL ON FUNCTION ops.media_owner_of(uuid) FROM PUBLIC;
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION ops.media_owner_of(uuid) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION ops.media_owner_of(uuid) FROM authenticated;
  END IF;
END
$do$;
GRANT USAGE ON SCHEMA ops TO cb_app;
GRANT EXECUTE ON FUNCTION ops.media_owner_of(uuid) TO cb_app;

COMMIT;
