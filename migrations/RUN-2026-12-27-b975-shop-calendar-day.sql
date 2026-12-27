-- schema-lint: allow R8 byte-for-byte copy of b975_shop_calendar_day.sql: Athi runs ONE of the two on a database, never both
-- b975_shop_calendar_day.sql — the shop's OWN list of holidays, closed, busy and special days, for the Days filter of the calendar (REQ-SHOP-HOLIDAYS; calsort-1225, 27 Dec 2026).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (a box's own test DB only). Safe to repeat. It changes no existing row.
--    The api is correct BEFORE and AFTER this file runs: with no table the read says the list is not kept and a write is refused in words.
-- NUMBER. b975: given by the coordinator. For cb-db to read before anything else (DB-79).
-- REASON. No table, column or setting holds a shop's own days. LOOKED AT (DISCIPLINES 4a): identities.policy_flags (travels with every identity read and grows each year: REFUSED);
--    the country pack's official lists (read only, never copied); party_followup and the compliance calendar (dated work, not days of the shop).
-- WHAT IT IS. One row per entry: day, name (1 to 60), kind (holiday, closed, busy, special), every_year, who added it and when. A day may carry two entries.
--    The same day, kind and name (spaces trimmed, any case) is one entry: a second or concurrent add returns the row already there.
-- THE READ IT SERVES. One shop's whole list (at most 500 rows, capped by lib/shop-days): the index (entity_id, day) serves it.
-- ACCESS. RLS ENABLE + FORCE. cb_app: SELECT, INSERT, DELETE (an entry is taken back by removing it; no UPDATE). cb_backup: SELECT.
-- WIPE · RETENTION. A wiped business takes its rows with it (entity_id → identities, ON DELETE CASCADE). Kept until the shop removes them.
-- NO MONEY, NO DATE RULE. A legal due date never reads this list (H5); no entry, amount or lock moves when it changes.
-- OWNER: lib/shop-days.js · routes/shop-days.js.
-- ROLL BACK (nothing else reads it): DROP TABLE IF EXISTS shop_calendar_day;
-- CHECK (read-only, must read ok = true):
--    SELECT 'table, RLS forced, no update for cb_app' AS what,
--           (SELECT count(*) FROM pg_class WHERE relname = 'shop_calendar_day' AND relrowsecurity AND relforcerowsecurity) = 1
--       AND has_table_privilege('cb_app', 'shop_calendar_day', 'INSERT') AND NOT has_table_privilege('cb_app', 'shop_calendar_day', 'UPDATE') AS ok;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS shop_calendar_day (
  day_id     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id  uuid        NOT NULL,
  day        date        NOT NULL,
  name       text        NOT NULL,
  kind       text        NOT NULL,
  every_year boolean     NOT NULL DEFAULT false,
  added_by   uuid,
  added_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE shop_calendar_day DROP CONSTRAINT IF EXISTS shop_calendar_day_entity_fkey;
ALTER TABLE shop_calendar_day ADD CONSTRAINT shop_calendar_day_entity_fkey FOREIGN KEY (entity_id) REFERENCES identities (identity_id) ON DELETE CASCADE;
ALTER TABLE shop_calendar_day DROP CONSTRAINT IF EXISTS shop_calendar_day_kind;
ALTER TABLE shop_calendar_day ADD CONSTRAINT shop_calendar_day_kind CHECK (kind IN ('holiday', 'closed', 'busy', 'special'));
ALTER TABLE shop_calendar_day DROP CONSTRAINT IF EXISTS shop_calendar_day_name;
ALTER TABLE shop_calendar_day ADD CONSTRAINT shop_calendar_day_name CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 60);
CREATE UNIQUE INDEX IF NOT EXISTS shop_calendar_day_one ON shop_calendar_day (entity_id, day, kind, lower(name));
CREATE INDEX IF NOT EXISTS shop_calendar_day_entity ON shop_calendar_day (entity_id, day);
ALTER TABLE shop_calendar_day DROP CONSTRAINT IF EXISTS shop_calendar_day_range;
ALTER TABLE shop_calendar_day ADD CONSTRAINT shop_calendar_day_range CHECK (day BETWEEN '2000-01-01' AND '2100-12-31');

ALTER TABLE shop_calendar_day ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_calendar_day FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rls_entity ON shop_calendar_day;
CREATE POLICY rls_entity ON shop_calendar_day
  USING (entity_id = (NULLIF(current_setting('app.current_entity', true), ''))::uuid)
  WITH CHECK (entity_id = (NULLIF(current_setting('app.current_entity', true), ''))::uuid);

REVOKE ALL ON shop_calendar_day FROM PUBLIC;
REVOKE UPDATE, TRUNCATE ON shop_calendar_day FROM cb_app;
GRANT SELECT, INSERT, DELETE ON shop_calendar_day TO cb_app;
GRANT SELECT ON shop_calendar_day TO cb_backup;

COMMIT;
