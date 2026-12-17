-- RUN-2026-12-17-b944-firm-invite.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte b944_firm_invite.sql after the DB-79 gate (17 Dec); if b944 changes, regenerate this file from it.
-- BEFORE the api that sends invitations lands. Also needs on production (not set yet): the api env variable FIRM_INVITE_HMAC_KEY = a new random secret of 32+ characters (until it is set, sending an invitation answers 503 INVITE_NOT_MIGRATED in words; there is no fallback to JWT_SECRET).
-- Check afterwards: run the CHECK block in the header below; every row must read ok = true (5 rows).
-- schema-lint: allow R8 byte-for-byte copy of b944_firm_invite.sql: replayed after it the lint sees its indexes twice; Athi runs ONE of the two on a database, never both

-- b944_firm_invite.sql — the e-mail invitations a business sent to a firm that is not on ChitBridge yet (walk realbooks 16 Dec 2026 row 13; decision: Athi 17 Dec "yes, add the invitations table").
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (gate DB-79, cb-db). Safe to repeat for indexes, policy and functions (IF NOT EXISTS / DROP POLICY IF EXISTS / CREATE OR REPLACE); the table is created once (a second run stops at CREATE TABLE and rolls back: run it once).
--    It touches no row of any existing table. Run it BEFORE the api that sends invitations lands: until then the send answers in words (503, "arrives after the next update") and the list is empty; nothing else changes.
-- NUMBER. api develop ends at b941 (checked 17 Dec 2026); b942 and b943 are held by other rounds → b944. Rename before landing if another round took it.
-- LOOKED AT (DISCIPLINES 4a): lib/firm-invite.js (the two in-process Maps this replaces), b940 (the RLS + grants pattern), b941 (the ops.* SECURITY DEFINER pattern), lib/platform-count.js (the one door for a number that spans shops).
-- WHAT IT IS. One row per invitation e-mail attempt, scoped by the INVITING business (entity_id). An invitee has no entity id, so there is nothing else to scope by. A cancelled row STAYS (cancelled_at set):
--    the cap of 1 invitation per address per 7 days must still count it, and the cap now survives a restart or a second instance (the Maps lost it).
-- PERSONAL DATA (store only what the cap and the list need). The address is NEVER stored. address_hash = HMAC-SHA256 of the lower-cased address under a server secret (the cap's key; not guessable offline);
--    address_hint = the masked shape the owner recognises (j***@firm.example), at most 80 characters. No name, no free text. Rows are deleted 8 days after they were sent (the 7-day cap window plus one day);
--    deleting a business deletes its rows (ON DELETE CASCADE). No cb_backup grant: the hashes stay out of backups.
-- ACCESS. RLS ENABLE + FORCE, policy own_rows on entity_id = app.current_entity (USING and WITH CHECK). cb_app: SELECT and UPDATE (delivered, cancelled_at) only; no INSERT, no DELETE.
--    The cap is PER ADDRESS ACROSS ALL BUSINESSES and RLS hides other businesses' rows, so counting AND inserting go through ops.firm_invite_claim (one transaction, a lock per address, so two sends at once cannot both pass):
--    only the new id, or 'business' / 'address', ever comes out, never a row. The purge is ops.firm_invite_purge(): its cut-off is fixed inside (8 days), a caller cannot widen it. Definers: search_path = '' (the b941 pattern).
-- WHO PURGES: lib/firm-invite.js calls ops.firm_invite_purge() after every send (best effort, logged, in the same trip as the delivered mark); the list also hides rows past 7 days.
-- OWNER: lib/firm-invite.js (the only writer and reader) · tests/firm-invite-table.test.cjs · cb-db for the gate (DB-79).
-- ROLL BACK (nothing else reads it): DROP FUNCTION IF EXISTS ops.firm_invite_claim(uuid, text, text, integer, integer); DROP FUNCTION IF EXISTS ops.firm_invite_purge(); DROP TABLE IF EXISTS firm_invite;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'RLS enabled and forced' AS what, (SELECT count(*) FROM pg_class WHERE relname = 'firm_invite' AND relrowsecurity AND relforcerowsecurity) = 1 AS ok
--    UNION ALL SELECT 'read and update only for cb_app', has_table_privilege('cb_app', 'firm_invite', 'SELECT') AND NOT has_table_privilege('cb_app', 'firm_invite', 'INSERT') AND NOT has_table_privilege('cb_app', 'firm_invite', 'DELETE')
--    UNION ALL SELECT 'only delivered and cancelled_at are updatable', has_column_privilege('cb_app', 'firm_invite', 'cancelled_at', 'UPDATE') AND has_column_privilege('cb_app', 'firm_invite', 'delivered', 'UPDATE') AND NOT has_column_privilege('cb_app', 'firm_invite', 'address_hash', 'UPDATE')
--    UNION ALL SELECT 'cb_backup has no read of the hashes', NOT has_table_privilege('cb_backup', 'firm_invite', 'SELECT')
--    UNION ALL SELECT 'two ops doors', (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'ops' AND p.proname IN ('firm_invite_claim', 'firm_invite_purge')) = 2;

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $owner$
BEGIN
  IF NOT COALESCE((SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user), false) THEN
    RAISE EXCEPTION 'b944: run this file as postgres (rolsuper or rolbypassrls); the definers must bypass row security' USING ERRCODE = '42501';
  END IF;
END
$owner$;

CREATE SCHEMA IF NOT EXISTS ops;

CREATE TABLE firm_invite (
  invite_id    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id    uuid        NOT NULL REFERENCES identities (identity_id) ON DELETE CASCADE, -- the INVITING business
  address_hash text        NOT NULL,                 -- HMAC-SHA256 hex of the lower-cased address: the cap's key; the address itself is never kept
  address_hint text        NOT NULL,                 -- the masked address the owner recognises (j***@firm.example)
  sent_at      timestamptz NOT NULL DEFAULT now(),
  delivered    boolean     NOT NULL DEFAULT false,   -- set true once the e-mail went out; an attempt that did not go out still counts against the caps (they stop flooding, not failure)
  cancelled_at timestamptz,                          -- the owner took it back; the row stays so the cap still counts it
  CONSTRAINT firm_invite_hash_shape CHECK (address_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT firm_invite_hint_len CHECK (length(address_hint) BETWEEN 3 AND 80));
-- WHY: the business cap and the list both read ONE business's recent rows (this index also serves the FK on entity_id, rule R8)
CREATE INDEX IF NOT EXISTS firm_invite_entity_sent_idx ON firm_invite (entity_id, sent_at DESC);
-- WHY: the per-address cap counts one hash across every business (ops.firm_invite_claim reads it)
CREATE INDEX IF NOT EXISTS firm_invite_hash_sent_idx ON firm_invite (address_hash, sent_at DESC);
-- WHY: the purge reads by age alone
CREATE INDEX IF NOT EXISTS firm_invite_sent_idx ON firm_invite (sent_at);

ALTER TABLE firm_invite ENABLE ROW LEVEL SECURITY;  ALTER TABLE firm_invite FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON firm_invite;
CREATE POLICY own_rows ON firm_invite FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
-- the baseline's DEFAULT PRIVILEGES hand every new public table SELECT,INSERT to cb_app and SELECT to cb_backup (000_baseline:11780-11781), so REVOKE FROM PUBLIC alone leaves cb_app able to INSERT and the hashes in backups (gate DB-79, 17 Dec: same REVOKE as b858/b863/b864)
REVOKE ALL ON firm_invite FROM PUBLIC, cb_app, cb_backup;
GRANT SELECT ON firm_invite TO cb_app;
GRANT UPDATE (delivered, cancelled_at) ON firm_invite TO cb_app;

/* the ONE door that makes an invitation: a lock per business and per address, then both caps (cancelled and undelivered rows count; the address cap spans every business), then the row, in ONE transaction.
   Returns the new invite_id, or NULL with refused = 'business' | 'address'. The windows (1 day, 7 days) are fixed here, never taken from the caller. */
CREATE OR REPLACE FUNCTION ops.firm_invite_claim(p_entity uuid, p_hash text, p_hint text, p_per_business integer, p_per_address integer, OUT invite_id uuid, OUT refused text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  -- the definer bypasses RLS, so it checks for itself: the row is made for the business this session is bound to, and a NULL cap can never switch a cap off (gate DB-79)
  IF p_entity IS NULL OR p_entity IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.current_entity', true), '')::uuid THEN
    RAISE EXCEPTION 'firm_invite_claim: the business is not the one this session is bound to' USING ERRCODE = '42501';
  END IF;
  IF p_per_business IS NULL OR p_per_address IS NULL THEN
    RAISE EXCEPTION 'firm_invite_claim: both caps are required' USING ERRCODE = '22004';
  END IF;
  -- two locks, always in this order (business, then address), so two sends at once cannot both pass either cap and two orders cannot deadlock
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_entity::text, 1));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_hash, 0));
  IF (SELECT count(*) FROM public.firm_invite f WHERE f.entity_id = p_entity AND f.sent_at >= pg_catalog.now() - interval '1 day') >= p_per_business THEN
    refused := 'business'; RETURN;
  END IF;
  IF (SELECT count(*) FROM public.firm_invite f WHERE f.address_hash = p_hash AND f.sent_at >= pg_catalog.now() - interval '7 days') >= p_per_address THEN
    refused := 'address'; RETURN;
  END IF;
  INSERT INTO public.firm_invite AS f (entity_id, address_hash, address_hint) VALUES (p_entity, p_hash, p_hint) RETURNING f.invite_id INTO invite_id;
END
$fn$;

/* the retention: delete every row sent more than 8 days ago (the 7-day cap window plus one day); the cut-off is fixed here, a caller cannot widen it; returns how many went */
CREATE OR REPLACE FUNCTION ops.firm_invite_purge()
RETURNS integer LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
  WITH gone AS (DELETE FROM public.firm_invite WHERE sent_at < pg_catalog.now() - interval '8 days' RETURNING 1) SELECT count(*)::int FROM gone
$fn$;

REVOKE ALL ON FUNCTION ops.firm_invite_claim(uuid, text, text, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.firm_invite_purge() FROM PUBLIC;
DO $do$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION ops.firm_invite_claim(uuid, text, text, integer, integer) FROM anon;
    REVOKE ALL ON FUNCTION ops.firm_invite_purge() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION ops.firm_invite_claim(uuid, text, text, integer, integer) FROM authenticated;
    REVOKE ALL ON FUNCTION ops.firm_invite_purge() FROM authenticated;
  END IF;
END
$do$;
GRANT USAGE ON SCHEMA ops TO cb_app;
GRANT EXECUTE ON FUNCTION ops.firm_invite_claim(uuid, text, text, integer, integer) TO cb_app;
GRANT EXECUTE ON FUNCTION ops.firm_invite_purge() TO cb_app;
COMMIT;
