-- b940_ledger_reclass.sql — a ledger's class change AFTER move-in (MOVEIN-RECLASS-1, books, 16 Dec 2026; decision: Athi 16 Dec "yes to all three", item 3).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat for indexes and the policy (IF NOT EXISTS / DROP POLICY IF EXISTS); the table is created once. It touches no row of any existing table.
--    The api is correct BEFORE and AFTER this file runs: until it runs, "Move to group" is refused in words (schema.hasTable decides, never a 500) and every report reads the chart as it always did.
-- NUMBER. api develop ends at b937 (checked 16 Dec 2026); b938-b939 left to other rounds → b940. Rename before landing if another round took it.
-- LOOKED AT (DISCIPLINES 4a): ledger_account (baseline 4113), b935 (the insert-only + RLS pattern), books-store.rechart (the only UPDATE of the five class columns: it re-lays a NEVER-POSTED chart and is not used here).
-- WHAT IT IS. One row per class change of one ledger. The ledger_account row is NEVER updated (a closed month and a lodged return keep the old class). A change applies from effective_from,
--    the FIRST DAY OF THE MONTH AFTER it was made. The five class columns of the new group ride on the row; virtual_code is the 4-digit code the reports give the ledger's new-class months
--    (the engine wants a code inside the new group's range). A second change is another row; moving back is a row that names the first group again. Insert-only: nothing is edited or deleted.
-- SAME SHOP: a foreign key check bypasses RLS, so the ONLY writer (lib/books-reclass.js) reads both ledgers from THIS shop's chart (store.accounts under withEntity) before it inserts; tests/books-reclass.test.cjs refuses an account of another shop.
-- OWNER: lib/books-reclass.js (the only writer) · lib/books-class-as-at.js (the ONE reader) · tests/books-reclass.test.cjs · cb-db for the gate (DB-79).
-- ROLL BACK (nothing else reads it): DROP TABLE IF EXISTS ledger_reclass;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'RLS enabled and forced' AS what, (SELECT count(*) FROM pg_class WHERE relname = 'ledger_reclass' AND relrowsecurity AND relforcerowsecurity) = 1 AS ok
--    UNION ALL SELECT 'insert-only for cb_app', has_table_privilege('cb_app', 'ledger_reclass', 'INSERT') AND NOT has_table_privilege('cb_app', 'ledger_reclass', 'UPDATE') AND NOT has_table_privilege('cb_app', 'ledger_reclass', 'DELETE');
-- RLS: ENABLE + FORCE; policy on entity_id = the binding's app.current_entity, USING and WITH CHECK. cb_app SELECT, INSERT.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE ledger_reclass (
  reclass_id     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id      uuid        NOT NULL,
  account_id     uuid        NOT NULL REFERENCES ledger_account (account_id),
  effective_from date        NOT NULL,                 -- the first day of the month AFTER the change was made (the pack's own calendar)
  to_parent_id   uuid        NOT NULL REFERENCES ledger_account (account_id), -- the group the ledger now belongs to
  nature         text        NOT NULL,                 -- the five class columns of the new group, copied once (the ledger row keeps its own)
  role           text,
  sch3_line      text,
  saft_grouping  text,
  virtual_code   text        NOT NULL,                 -- the 4-digit code the reports give the new-class months; inside the new group's range
  made_by        uuid,
  why            text        NOT NULL,                 -- the person's reason, in words
  made_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_reclass_nature CHECK (nature IN ('asset', 'liability', 'equity', 'income', 'expense')),
  CONSTRAINT ledger_reclass_code CHECK (virtual_code ~ '^[0-9]{4}$'),
  CONSTRAINT ledger_reclass_why CHECK (length(btrim(why)) > 0),
  CONSTRAINT ledger_reclass_first_of_month CHECK (extract(day FROM effective_from) = 1),
  CONSTRAINT ledger_reclass_other_group CHECK (account_id <> to_parent_id));
-- WHY: the one reader takes every link of a shop at once, and a ledger's links in date order
CREATE INDEX IF NOT EXISTS ledger_reclass_account_idx ON ledger_reclass (entity_id, account_id, effective_from);
-- a code is given out once per shop (the engine refuses a clash)
CREATE UNIQUE INDEX IF NOT EXISTS ledger_reclass_code_uq ON ledger_reclass (entity_id, virtual_code);
-- the FK on account_id needs an index that LEADS with it (rule R8; ledger_reclass_account_idx leads with entity_id)
CREATE INDEX IF NOT EXISTS ix_fk_ledger_reclass_account ON ledger_reclass (account_id);
-- the FK on to_parent_id is read by the join to the group (rule R8: its own index)
CREATE INDEX IF NOT EXISTS ix_fk_ledger_reclass_parent ON ledger_reclass (to_parent_id);

ALTER TABLE ledger_reclass ENABLE ROW LEVEL SECURITY;  ALTER TABLE ledger_reclass FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON ledger_reclass;
CREATE POLICY own_rows ON ledger_reclass FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON ledger_reclass FROM PUBLIC;
GRANT SELECT, INSERT ON ledger_reclass TO cb_app;
REVOKE UPDATE, DELETE ON ledger_reclass FROM cb_app;
GRANT SELECT ON ledger_reclass TO cb_backup;
COMMIT;
