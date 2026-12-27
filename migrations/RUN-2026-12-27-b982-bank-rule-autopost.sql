-- RUN-2026-12-27-b982-bank-rule-autopost.sql — Athi: run this ONE file (or b982_bank_rule_autopost.sql, never both), on a test database first. Run b980 before it.
-- schema-lint: allow R8 byte-for-byte copy of b982_bank_rule_autopost.sql: Athi runs ONE of the two
-- WHAT IT DOES: adds five empty columns to the bank rules table and one new, empty table that records each entry a rule posted. No existing row changes (but see the line below about a test database).
-- DOES ANYONE HAVE TO WAIT: no. Empty columns and a new table; the shop keeps working while it runs.
-- HOW TO GO BACK: the ROLL BACK line below; then restart the api.
--
-- b982_bank_rule_autopost.sql — bank rules that post by themselves (requirement 7, FIN-266; Athi 27 Dec 2026; lane rules-1227).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (a box's own test DB only). Needs b980 first. Safe to repeat. It changes no row, except on a test database that ran the first b982: a rule switched on there without its currency is switched off.
--    The api is correct BEFORE and AFTER this file runs: with no columns, or without BOOKS_BANK_AUTOPOST=1, nothing posts by itself and the page is told so.
-- NUMBER. b982 (given by the coordinator).
-- money-group: currency covers limit_minor, amount_minor
-- WHAT. (1) bank_rule: six columns that say a person switched posting on for this rule: the most it may post and in which money, who, under which grant, when. All empty = it only suggests (every rule today).
--       (2) bank_rule_run: one row for each entry a rule posted, written in the entry's own transaction. Insert-only: the api may read and add, never change or delete.
--           One row a line, ever (bank_rule_run_line): a line a rule posted and a person then reversed is never posted by a rule again; the door answers it "left for a person", not an error.
--           It outlives the rule: forgetting a rule keeps who allowed and who posted each entry. It holds ids, names of our own users, figures and ids of accounts: no typed words, no statement line text.
-- PRIVACY. RLS by business on both. RETENTION: bank_rule_run goes with the business (cascade), as its journal does.
-- OWNER: lib/bank-rules-post.js · cb-finance, cb-db for the gate (DB-79).
-- ROLL BACK, then restart the api: DROP TABLE IF EXISTS bank_rule_run; ALTER TABLE bank_rule DROP COLUMN IF EXISTS auto_max_minor, DROP COLUMN IF EXISTS auto_max_currency, DROP COLUMN IF EXISTS auto_by, DROP COLUMN IF EXISTS auto_by_name, DROP COLUMN IF EXISTS auto_grant_id, DROP COLUMN IF EXISTS auto_at;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'RLS enabled and forced' AS what, (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.bank_rule_run'::regclass) AS ok
--    UNION ALL SELECT 'cb_app may read and add only', has_table_privilege('cb_app', 'bank_rule_run', 'SELECT') AND has_table_privilege('cb_app', 'bank_rule_run', 'INSERT') AND NOT has_table_privilege('cb_app', 'bank_rule_run', 'UPDATE') AND NOT has_table_privilege('cb_app', 'bank_rule_run', 'DELETE')
--    UNION ALL SELECT 'backup reads', has_table_privilege('cb_backup', 'bank_rule_run', 'SELECT') AND NOT has_table_privilege('cb_backup', 'bank_rule_run', 'INSERT');

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE bank_rule ADD COLUMN IF NOT EXISTS auto_max_minor bigint;       -- the most one line may be, minor units; the person's figure
ALTER TABLE bank_rule ADD COLUMN IF NOT EXISTS auto_max_currency text;       -- the book's currency when that figure was given
ALTER TABLE bank_rule ADD COLUMN IF NOT EXISTS auto_by        uuid;         -- the person who switched posting on
ALTER TABLE bank_rule ADD COLUMN IF NOT EXISTS auto_by_name   text;
ALTER TABLE bank_rule ADD COLUMN IF NOT EXISTS auto_grant_id  uuid;         -- set when that person acts for a firm
ALTER TABLE bank_rule ADD COLUMN IF NOT EXISTS auto_at        timestamptz;
ALTER TABLE bank_rule DROP CONSTRAINT IF EXISTS bank_rule_auto_whole;
UPDATE bank_rule SET auto_max_minor = NULL, auto_by = NULL, auto_by_name = NULL, auto_grant_id = NULL, auto_at = NULL WHERE auto_at IS NOT NULL AND auto_max_currency IS NULL;
ALTER TABLE bank_rule ADD CONSTRAINT bank_rule_auto_whole CHECK (
  (auto_at IS NULL AND auto_max_minor IS NULL AND auto_max_currency IS NULL AND auto_by IS NULL AND auto_by_name IS NULL AND auto_grant_id IS NULL)
  OR (auto_at IS NOT NULL AND auto_max_minor IS NOT NULL AND auto_max_minor > 0 AND auto_max_currency IS NOT NULL AND auto_max_currency ~ '^[A-Z]{3}$' AND auto_by IS NOT NULL AND NOT general));

CREATE TABLE IF NOT EXISTS bank_rule_run (
  entity_id       uuid        NOT NULL,
  entry_id        uuid        NOT NULL,          -- the entry the rule posted
  line_ref        text        NOT NULL CHECK (line_ref LIKE 'bank:%' AND char_length(line_ref) <= 80),
  rule_id         uuid        NOT NULL,          -- no foreign key: the rule may be forgotten, this row stays
  rule_made_at    timestamptz NOT NULL,          -- which version of the rule
  answer          jsonb       NOT NULL CHECK (jsonb_typeof(answer) = 'object' AND octet_length(answer::text) <= 1000),
  limit_minor     bigint      NOT NULL CHECK (limit_minor > 0),
  amount_minor    bigint      NOT NULL CHECK (amount_minor > 0 AND amount_minor <= limit_minor),
  currency        text        NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  allowed_by      uuid        NOT NULL,          -- who switched posting on
  allowed_by_name text,
  allowed_grant   uuid,
  posted_by       uuid        NOT NULL,          -- whose opening of the statement posted it
  posted_by_name  text,
  posted_grant    uuid,
  at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bank_rule_run_pkey PRIMARY KEY (entity_id, entry_id)
);
ALTER TABLE bank_rule_run DROP CONSTRAINT IF EXISTS bank_rule_run_entity_fkey;
ALTER TABLE bank_rule_run ADD CONSTRAINT bank_rule_run_entity_fkey FOREIGN KEY (entity_id) REFERENCES identities (identity_id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS bank_rule_run_rule ON bank_rule_run (entity_id, rule_id, at);
-- a rule posts a line once, ever: an entry undone by a person leaves its row here, so the line stays with the person
CREATE UNIQUE INDEX IF NOT EXISTS bank_rule_run_line ON bank_rule_run (entity_id, line_ref);

ALTER TABLE bank_rule_run ENABLE ROW LEVEL SECURITY;  ALTER TABLE bank_rule_run FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rls_entity ON bank_rule_run;
CREATE POLICY rls_entity ON bank_rule_run FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON bank_rule_run FROM PUBLIC;
REVOKE ALL ON bank_rule_run FROM cb_app;
REVOKE ALL ON bank_rule_run FROM cb_backup;
REVOKE UPDATE, DELETE ON bank_rule_run FROM cb_app;
GRANT SELECT, INSERT ON bank_rule_run TO cb_app;
GRANT SELECT ON bank_rule_run TO cb_backup;

COMMIT;
