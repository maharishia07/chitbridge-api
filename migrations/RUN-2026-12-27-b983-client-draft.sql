-- RUN-2026-12-27-b983-client-draft.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte b983_client_draft.sql; if b983 changes, regenerate this file from it.
-- BEFORE the api that serves a new client lands (before it, those doors answer 503 in words). Also needs on the server: CLIENT_DRAFT_HMAC_KEY (a new random secret, 32+ characters); CLIENT_DRAFT_MAIL stays unset.
-- Check afterwards: run the CHECK block in the header below; every row must read ok = true.
-- schema-lint: allow R8 byte-for-byte copy of b983_client_draft.sql: Athi runs ONE of the two on a database, never both

-- b983_client_draft.sql — NET-131 step A: a firm prepares a client who is not here yet; the client says yes with one press (PM/PLAN-FIRM-ADDS-A-CLIENT-2026-12-27.md).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (gate DB-79, cb-db). Safe to run twice. It touches no row of any existing table.
--    Before it runs every door of this feature answers in words (503, "arrives after the next update"); nothing else changes.
-- NUMBER. api develop ends at b980 (checked 27 Dec 2026); b981 and b982 are held by other rounds → b983.
-- LOOKED AT (DISCIPLINES 4a): b944 (an invitation's caps, the RLS + grants pattern), b941 (the ops.* SECURITY DEFINER pattern), b860/b909 (identities row security), b863 (the grant).
-- WHAT IT IS. client_draft = the firm's own draft (no business exists yet). client_draft_sender = the firms WE switched on (written by our SQL only). client_mail_mark = the keyed mark of an
--    address: "I did not ask for this" kept for good, and the day's count of codes. business_tax_number = one tax number, one business that somebody owns.
-- PERSONAL DATA. The draft holds the client's name, tax number, e-mail and opening figures until the answer; "no" and yes both remove the number, the address and the figures; the firm's name row stays.
--    ops.client_draft_purge() deletes: refused 30 days after the no · a link 30 days past its end · never sent or cancelled 30 days after the last change · a mark with no "no" after 1 day.
-- ACCESS. All four RLS ENABLE + FORCE. client_draft: own rows (entity_id = the firm) for cb_app SELECT, INSERT, UPDATE; no DELETE. client_draft_sender: own row SELECT only.
--    client_mail_mark and business_tax_number: no policy and no grant; reached only through the ops doors below, each with one narrow answer.
-- identities_read_my_firm (cb-db C1). Under row security (b860) a client's binding could not see the firm that is its accountant, so the grant's own "is this your parent" test answered no.
--    The policy lets a business READ the identity row of a business that has an agency edge (asked and accepted) over it. SELECT only; inert while row security is off.
-- OWNER: lib/client-draft*.js (the only writers and readers).
-- ROLL BACK: DROP POLICY IF EXISTS identities_read_my_firm ON identities; DROP FUNCTION IF EXISTS ops.identities_my_firm_bridges(); DROP FUNCTION IF EXISTS ops.client_draft_by_link(text), ops.client_mail_refused(text),
--    ops.client_mail_refuse(text, uuid), ops.client_mail_lift(text), ops.client_mail_refusals(uuid), ops.client_mail_count_code(text, integer), ops.client_taxno_held(text, text), ops.client_taxno_claim(text, text, uuid), ops.client_draft_purge();
--    DROP TABLE IF EXISTS client_draft, client_draft_sender, client_mail_mark, business_tax_number;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'four tables, row security forced' AS what, (SELECT count(*) FROM pg_class WHERE relname IN ('client_draft','client_draft_sender','client_mail_mark','business_tax_number') AND relrowsecurity AND relforcerowsecurity) = 4 AS ok
--    UNION ALL SELECT 'cb_app cannot delete a draft or write a sender', NOT has_table_privilege('cb_app','client_draft','DELETE') AND NOT has_table_privilege('cb_app','client_draft_sender','INSERT')
--    UNION ALL SELECT 'cb_app cannot read the marks or the register', NOT has_table_privilege('cb_app','client_mail_mark','SELECT') AND NOT has_table_privilege('cb_app','business_tax_number','SELECT')
--    UNION ALL SELECT 'ten ops doors', (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'ops' AND (p.proname LIKE 'client\_%' OR p.proname = 'identities_my_firm_bridges')) = 10
--    UNION ALL SELECT 'the firm policy', (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.identities'::regclass AND polname = 'identities_read_my_firm') = 1;

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $owner$
BEGIN
  IF NOT COALESCE((SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user), false) THEN
    RAISE EXCEPTION 'b983: run this file as postgres (rolsuper or rolbypassrls); the definers must bypass row security' USING ERRCODE = '42501';
  END IF;
END
$owner$;

CREATE SCHEMA IF NOT EXISTS ops;

CREATE TABLE IF NOT EXISTS client_draft (
  draft_id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id          uuid        NOT NULL REFERENCES identities (identity_id) ON DELETE CASCADE, -- the FIRM that prepares
  set_up_by          uuid        NOT NULL,                -- the person of the firm who made it (never entered as the client's creator)
  version            integer     NOT NULL DEFAULT 1,      -- the client agrees to exactly this version
  state              text        NOT NULL DEFAULT 'draft',
  name               text        NOT NULL,
  country            char(2)     NOT NULL,
  currency           char(3)     NOT NULL,
  timezone           text        NOT NULL,
  tax_no             text,                                 -- as typed and checked; NULL = not given
  gst                text        NOT NULL,                 -- yes · no · unknown
  gst_period         text,                                 -- the tax return period, when gst is yes
  gst_basis          text,                                 -- cash · accrual, when gst is yes
  gst_from           date,                                 -- when the registration is later than the start day (shown only)
  start_day          date        NOT NULL,
  email              text,
  opening            jsonb       NOT NULL DEFAULT '[]'::jsonb, -- [{ code, dr_minor, cr_minor }]; empty = balances later
  permission_by      uuid,                                 -- who ticked "I have this client's written permission"
  permission_at      timestamptz,
  permission_version integer,
  link_hash          text,
  code_hash          text,
  code_tries         integer     NOT NULL DEFAULT 0,       -- tries of the code now alive
  total_tries        integer     NOT NULL DEFAULT 0,       -- tries over every code of this invitation
  code_expires_at    timestamptz,
  expires_at         timestamptz,                          -- when the link runs out
  sent_at            timestamptz,
  refused_at         timestamptz,
  client_entity      uuid,                                 -- the business the yes made
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT client_draft_state CHECK (state IN ('draft', 'sent', 'refused', 'cancelled', 'taken')),
  CONSTRAINT client_draft_gst CHECK (gst IN ('yes', 'no', 'unknown')),
  CONSTRAINT client_draft_basis CHECK (gst_basis IS NULL OR gst_basis IN ('cash', 'accrual')),
  CONSTRAINT client_draft_opening CHECK (jsonb_typeof(opening) = 'array' AND jsonb_array_length(opening) <= 200),
  CONSTRAINT client_draft_taken CHECK (state <> 'taken' OR client_entity IS NOT NULL));
-- WHY: the firm's list, newest first (also the FK on entity_id, rule R8)
CREATE INDEX IF NOT EXISTS client_draft_entity_idx ON client_draft (entity_id, created_at DESC);
-- WHY: the link door finds one draft by its hash; a link is one draft
CREATE UNIQUE INDEX IF NOT EXISTS client_draft_link_idx ON client_draft (link_hash) WHERE link_hash IS NOT NULL;
-- WHY: the purge reads by the link's end
CREATE INDEX IF NOT EXISTS client_draft_expires_idx ON client_draft (expires_at);

CREATE TABLE IF NOT EXISTS client_draft_sender (
  entity_id uuid        PRIMARY KEY REFERENCES identities (identity_id) ON DELETE CASCADE,
  on_at     timestamptz NOT NULL DEFAULT now(),
  on_by     text        NOT NULL,        -- who of ours switched it on
  checked   text                          -- what was looked at (the firm's number, its agent number)
);

CREATE TABLE IF NOT EXISTS client_mail_mark (
  address_hash text        PRIMARY KEY,
  refused_at   timestamptz,
  refused_by   uuid,                       -- the firm whose letter was refused (three in a week stop its sending)
  code_day     date,
  codes_today  integer     NOT NULL DEFAULT 0,
  CONSTRAINT client_mail_mark_hash CHECK (address_hash ~ '^[0-9a-f]{64}$'));
-- WHY: "three refusals in a week" counts one firm's recent refusals
CREATE INDEX IF NOT EXISTS client_mail_mark_firm_idx ON client_mail_mark (refused_by, refused_at) WHERE refused_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS business_tax_number (
  country     char(2)     NOT NULL,
  number_norm text        NOT NULL,
  entity_id   uuid        NOT NULL REFERENCES identities (identity_id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (country, number_norm),
  CONSTRAINT business_tax_number_shape CHECK (number_norm ~ '^[0-9A-Z]+$'));
-- WHY: the FK on entity_id (rule R8)
CREATE INDEX IF NOT EXISTS business_tax_number_entity_idx ON business_tax_number (entity_id);

ALTER TABLE client_draft        ENABLE ROW LEVEL SECURITY;  ALTER TABLE client_draft        FORCE ROW LEVEL SECURITY;
ALTER TABLE client_draft_sender ENABLE ROW LEVEL SECURITY;  ALTER TABLE client_draft_sender FORCE ROW LEVEL SECURITY;
ALTER TABLE client_mail_mark    ENABLE ROW LEVEL SECURITY;  ALTER TABLE client_mail_mark    FORCE ROW LEVEL SECURITY;
ALTER TABLE business_tax_number ENABLE ROW LEVEL SECURITY;  ALTER TABLE business_tax_number FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON client_draft;
CREATE POLICY own_rows ON client_draft FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
DROP POLICY IF EXISTS own_row ON client_draft_sender;
CREATE POLICY own_row ON client_draft_sender FOR SELECT
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);

-- the baseline's DEFAULT PRIVILEGES hand every new public table SELECT,INSERT to cb_app and SELECT to cb_backup: take all back, then give what is meant
REVOKE ALL ON client_draft, client_draft_sender, client_mail_mark, business_tax_number FROM PUBLIC, cb_app;
DO $roles$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON client_draft, client_draft_sender, client_mail_mark, business_tax_number FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON client_draft, client_draft_sender, client_mail_mark, business_tax_number FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cb_backup') THEN
    GRANT SELECT ON client_draft, client_draft_sender, client_mail_mark, business_tax_number TO cb_backup;
  END IF;
END
$roles$;
GRANT SELECT, INSERT, UPDATE ON client_draft TO cb_app;
GRANT SELECT ON client_draft_sender TO cb_app;

/* the link door: the hash of the link in, the draft and its firm out; the caller then binds the firm and reads under row security */
CREATE OR REPLACE FUNCTION ops.client_draft_by_link(p_hash text)
RETURNS TABLE (draft_id uuid, entity_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT d.draft_id, d.entity_id FROM public.client_draft d WHERE d.link_hash = p_hash
$fn$;

CREATE OR REPLACE FUNCTION ops.client_mail_refused(p_hash text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.client_mail_mark m WHERE m.address_hash = p_hash AND m.refused_at IS NOT NULL)
$fn$;

/* "I did not ask for this": kept for good; the firm is noted so three in a week can stop it */
CREATE OR REPLACE FUNCTION ops.client_mail_refuse(p_hash text, p_firm uuid)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
  INSERT INTO public.client_mail_mark AS m (address_hash, refused_at, refused_by) VALUES (p_hash, pg_catalog.now(), p_firm)
  ON CONFLICT (address_hash) DO UPDATE SET refused_at = pg_catalog.now(), refused_by = p_firm
$fn$;

/* the holder of the mailbox, proven by a code, takes the "no" back */
CREATE OR REPLACE FUNCTION ops.client_mail_lift(p_hash text)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
  UPDATE public.client_mail_mark SET refused_at = NULL, refused_by = NULL WHERE address_hash = p_hash
$fn$;

/* how many refusals this firm's letters met in the last 7 days */
CREATE OR REPLACE FUNCTION ops.client_mail_refusals(p_firm uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT count(*)::int FROM public.client_mail_mark m WHERE m.refused_by = p_firm AND m.refused_at >= pg_catalog.now() - interval '7 days'
$fn$;

/* one more code to this address today; false = the day's limit is reached (one statement, so two asks cannot both pass the last place) */
CREATE OR REPLACE FUNCTION ops.client_mail_count_code(p_hash text, p_max integer)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE made integer;
BEGIN
  IF p_max IS NULL OR p_max < 1 THEN RAISE EXCEPTION 'client_mail_count_code: a limit is required' USING ERRCODE = '22004'; END IF;
  INSERT INTO public.client_mail_mark AS m (address_hash, code_day, codes_today) VALUES (p_hash, current_date, 1)
  ON CONFLICT (address_hash) DO UPDATE SET code_day = current_date, codes_today = CASE WHEN m.code_day = current_date THEN m.codes_today + 1 ELSE 1 END
    WHERE m.code_day IS DISTINCT FROM current_date OR m.codes_today < p_max;
  GET DIAGNOSTICS made = ROW_COUNT;
  RETURN made = 1;
END
$fn$;

/* is this number already a business somebody owns: the register, or an active business with a sign-in that typed the same number */
CREATE OR REPLACE FUNCTION ops.client_taxno_held(p_country text, p_no text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.business_tax_number t JOIN public.identities i ON i.identity_id = t.entity_id
                  WHERE t.country = p_country AND t.number_norm = p_no AND i.is_erased = false AND i.removed_at IS NULL)
      OR EXISTS (SELECT 1 FROM public.identities i WHERE i.identity_type = 'entity' AND i.status = 'active' AND i.is_erased = false AND i.email IS NOT NULL
                    AND i.entity_kind NOT IN ('local', 'shopper') AND i.country = p_country
                    AND pg_catalog.upper(pg_catalog.regexp_replace(COALESCE(i.gstn, ''), '[^0-9A-Za-z]', '', 'g')) = p_no)
$fn$;

/* the claim of the number by the new business, in the press's own transaction: only for the business this session is bound to; a row left by an erased or removed business is freed first; a clash raises 23505 */
CREATE OR REPLACE FUNCTION ops.client_taxno_claim(p_country text, p_no text, p_entity uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
BEGIN
  IF p_entity IS NULL OR p_entity IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.current_entity', true), '')::uuid THEN
    RAISE EXCEPTION 'client_taxno_claim: the business is not the one this session is bound to' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.business_tax_number t USING public.identities i
   WHERE t.country = p_country AND t.number_norm = p_no AND i.identity_id = t.entity_id AND (i.is_erased OR i.removed_at IS NOT NULL);
  INSERT INTO public.business_tax_number (country, number_norm, entity_id) VALUES (p_country, p_no, p_entity);
END
$fn$;

/* retention (the windows are fixed here, a caller cannot widen them); returns how many drafts went */
CREATE OR REPLACE FUNCTION ops.client_draft_purge()
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE gone integer;
BEGIN
  DELETE FROM public.client_draft d
   WHERE (d.state = 'refused' AND d.refused_at < pg_catalog.now() - interval '30 days')
      OR (d.state = 'sent' AND d.expires_at < pg_catalog.now() - interval '30 days')
      OR (d.state IN ('draft', 'cancelled') AND d.updated_at < pg_catalog.now() - interval '30 days');
  GET DIAGNOSTICS gone = ROW_COUNT;
  DELETE FROM public.client_mail_mark m WHERE m.refused_at IS NULL AND (m.code_day IS NULL OR m.code_day < current_date - 1);
  RETURN gone;
END
$fn$;

/* cb-db C1: the bridge ids of the businesses that have an accepted agency edge over the bound business (a definer, because a subquery on identities inside its own policy would recurse) */
CREATE OR REPLACE FUNCTION ops.identities_my_firm_bridges()
RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
  SELECT p.bridge_id::text FROM public.identities me
    JOIN public.cb_entity c ON c.bridge_id = me.bridge_id
    JOIN public.cb_edge e ON e.child_id = c.id AND e.type = 'agency' AND e.state IN ('active', 'suspended')
    JOIN public.cb_entity p ON p.id = e.parent_id
   WHERE me.identity_id = NULLIF(pg_catalog.current_setting('app.current_entity', true), '')::uuid
$fn$;
DROP POLICY IF EXISTS identities_read_my_firm ON public.identities;
CREATE POLICY identities_read_my_firm ON public.identities FOR SELECT
  USING (identity_type = 'entity' AND bridge_id IN (SELECT ops.identities_my_firm_bridges()));

DO $do$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['ops.client_draft_by_link(text)', 'ops.client_mail_refused(text)', 'ops.client_mail_refuse(text, uuid)', 'ops.client_mail_lift(text)', 'ops.client_mail_refusals(uuid)',
    'ops.client_mail_count_code(text, integer)', 'ops.client_taxno_held(text, text)', 'ops.client_taxno_claim(text, text, uuid)', 'ops.client_draft_purge()', 'ops.identities_my_firm_bridges()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM anon'; END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM authenticated'; END IF;
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || f || ' TO cb_app';
  END LOOP;
END
$do$;
GRANT USAGE ON SCHEMA ops TO cb_app;
COMMIT;
