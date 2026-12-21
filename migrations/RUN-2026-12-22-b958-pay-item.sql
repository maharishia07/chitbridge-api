-- RUN-2026-12-22-b958-pay-item.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte body of b958_pay_item.sql; run ONE of the two on a database, never both.
-- schema-lint: allow R8 byte-for-byte copy of b958_pay_item.sql: Athi runs ONE of the two on a database, never both

-- b958_pay_item.sql — a shop's pay items: only what it CHANGED from the pack's list (PPL-51, people; REQUIREMENT-PAYROLL-MIN M2; plan docs/critique/people-pay-details-1222.md).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat. It touches no row of any existing table.
--    Before it runs, GET /api/people/pay-items answers the pack's default list (nothing is read from this table) and PUT answers 409 in words.
-- NUMBER. b958 follows b957 (same slice, the next free number).
-- WHAT IT IS. The DEFAULT list (ordinary, overtime, allowance, deduction, super) lives in lib/pay-items.js; a row here overrides only `enabled` and `label` for one item_key. kind and ledger_role are
--    copied from the default when the row is written, so a later reader needs no join. A deduction maps to the wages-payable role, never to the PAYG withholding role (cb-accounting rule).
--    No personal data: this is the shop's own list.
-- OWNER: lib/pay-items.js · lib/pay-details-store.js · cb-db for the gate (DB-79)
-- ROLL BACK: DROP TABLE IF EXISTS pay_item;
-- CHECK (read-only): SELECT 'RLS enabled and forced' AS what, (SELECT count(*) FROM pg_class WHERE relname = 'pay_item' AND relrowsecurity AND relforcerowsecurity) = 1 AS ok;
-- RLS: ENABLE + FORCE; policy on entity_id = the binding's app.current_entity, USING and WITH CHECK. cb_app SELECT, INSERT, UPDATE. cb_backup SELECT.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS pay_item (
  entity_id    uuid        NOT NULL,
  item_key     text        NOT NULL,
  kind         text        NOT NULL,
  label        text        NOT NULL,
  ledger_role  text        NOT NULL,                 -- a pack ledger ROLE (never an account code)
  enabled      boolean     NOT NULL DEFAULT true,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid        NOT NULL,
  PRIMARY KEY (entity_id, item_key),
  CONSTRAINT pay_item_kind CHECK (kind IN ('ordinary', 'overtime', 'allowance', 'deduction', 'super')),
  CONSTRAINT pay_item_key CHECK (length(btrim(item_key)) > 0 AND length(label) BETWEEN 1 AND 60));

ALTER TABLE pay_item ENABLE ROW LEVEL SECURITY;  ALTER TABLE pay_item FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON pay_item;
CREATE POLICY own_rows ON pay_item FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON pay_item FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON pay_item TO cb_app;
REVOKE DELETE ON pay_item FROM cb_app;
GRANT SELECT ON pay_item TO cb_backup;

COMMIT;
