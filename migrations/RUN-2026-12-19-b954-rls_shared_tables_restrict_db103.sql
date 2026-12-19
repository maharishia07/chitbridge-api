-- schema-lint: allow R8 byte-for-byte copy of b954_rls_shared_tables_restrict_db103.sql: Athi runs ONE of the two on a database, never both
-- RUN-2026-12-19-b954-rls_shared_tables_restrict_db103.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte b954_rls_shared_tables_restrict_db103.sql below this line.
-- b954_rls_shared_tables_restrict_db103.sql — DB-103 follow-up, STEP 2 of 2 (lane rls-b855-1219, 19 Dec 2026): the restrictive half. b855/b865 stay byte-for-byte as they are.
--
-- ⚠️ DRAFT · NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first.
--    ORDER: the api that carries this change is LIVE (it reads media bytes bound to the owner and finds a picture's owner through ops.media_owner_of) → b855 → b865 → b953 (the function) → THIS FILE.
--    Run it BEFORE that api or BEFORE b953 and public pictures answer "not found" (the lookup finds no owner / the bytes read as no row). Safe to re-run (DROP POLICY IF EXISTS); touches no rows, no grants.
--    ⚠️ ATHI FIRST (read-only, once, production): SELECT count(*) FROM product_container WHERE owner_entity_id IS NULL;   and   SELECT source_key FROM catalogue_source WHERE owner_entity_id IS NULL;
--       Both kinds of row become changeable by the owner role only (this editor, a migration); the api refuses them (catalogue 403, container 404). Expect 0 containers; one source (beta-royale-play@v1) is the seed.
--
-- (a) catalogue_source_claim_unowned and product_container_claim_unowned (b855) are DROPPED: the UPDATE arm let ANY shop rewrite every column of a platform-seeded (ownerless) row while claiming it (WITH CHECK pinned only the owner).
--     Same rule b865 already holds for standard_source. cb-catalogue (19 Dec): root seed authoring has no caller; seeds change by migration. The api now refuses an ownerless row for everyone (lib/ownerless.js).
-- (c) media_blobs_read_all is DROPPED: any cb_app session, even with no shop bound, could read every shop's image bytes. rls_entity (the shop the row names) now also covers reads.
-- ROLL BACK: re-create the three b855 policies:  CREATE POLICY catalogue_source_claim_unowned ON catalogue_source FOR UPDATE USING (owner_entity_id IS NULL) WITH CHECK (owner_entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
--    (same for product_container_claim_unowned on product_container);  CREATE POLICY media_blobs_read_all ON media_blobs FOR SELECT USING (true);
-- CHECK (read-only, expect ok = true on all three rows):
--    SELECT 'no claim arm on catalogue_source' AS what, NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'catalogue_source' AND policyname = 'catalogue_source_claim_unowned') AS ok
--    UNION ALL SELECT 'no claim arm on product_container', NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'product_container' AND policyname = 'product_container_claim_unowned')
--    UNION ALL SELECT 'media_blobs has no read-all policy', NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'media_blobs' AND policyname = 'media_blobs_read_all');
-- RLS: ON/FORCE unchanged. Policies after: catalogue_source 2, product_container 2, media_blobs 1.

BEGIN;
SET LOCAL lock_timeout = '5s';
DO $guard$
BEGIN
  IF to_regprocedure('ops.media_owner_of(uuid)') IS NULL THEN
    RAISE EXCEPTION 'b954: run b953 first (ops.media_owner_of is missing): without it public pictures would find no owner';
  END IF;
END
$guard$;
DROP POLICY IF EXISTS catalogue_source_claim_unowned ON catalogue_source;
DROP POLICY IF EXISTS product_container_claim_unowned ON product_container;
DROP POLICY IF EXISTS media_blobs_read_all ON media_blobs;
COMMIT;
