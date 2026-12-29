-- RUN-2026-12-27-b980-bank-rule.sql — Athi: run this ONE file (or b980_bank_rule.sql, never both), on a test database first.
-- schema-lint: allow R8 byte-for-byte copy of b980_bank_rule.sql: Athi runs ONE of the two
-- WHAT IT DOES: adds one new, empty table that keeps bank rules with several conditions. It changes nothing that exists.
-- DOES ANYONE HAVE TO WAIT: no. A new empty table; the shop keeps working while it runs.
-- HOW TO GO BACK: DROP TABLE IF EXISTS bank_rule; then restart the api.
--
-- b980_bank_rule.sql — bank rules with several conditions (requirement 10; Athi allowed typed words and amount limits, 27 Dec 2026; bankp2).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (a box's own test DB only). Safe to repeat. It touches no row of any existing table.
--    The api is correct BEFORE and AFTER this file runs: with no table, or without BOOKS_BANK_CONDITIONS=1, the page is told the conditions are not kept and nothing else changes.
-- NUMBER. b980 (b979 is another lane's). cb-db read the design 27 Dec 2026 (GO, taken). The RUN- copy is byte for byte this body: Athi runs ONE of the two on a database.
-- WHAT. bank_rule: one row per written rule of one book: its conditions (when_json), the entry it proposes (answer: ids and kind words), on or off, who and when.
--       Its own table, not bank_rec_log: that log is insert-only by trigger and could never forget a typed word. Forget = DELETE of the row.
--       general is false for every row today (the accounting firm's general rules are a later slice).
-- PRIVACY. when_json holds up to 3 phrases a person typed and two amount limits (B9, as changed 27 Dec). Never a statement line, never a note. Forgotten words stay in database backups until those rotate.
--          RETENTION: until the rule is forgotten; it goes with the shop (cascade). RLS by shop.
-- OWNER: lib/bank-rule-conditions.js · lib/bank-rules-rows.js · cb-finance, cb-db for the gate (DB-79).
-- ROLL BACK, then restart the api: DROP TABLE IF EXISTS bank_rule;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'RLS enabled and forced' AS what, (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.bank_rule'::regclass) AS ok
--    UNION ALL SELECT 'cb_app may read, add, switch and forget', has_table_privilege('cb_app', 'bank_rule', 'SELECT') AND has_table_privilege('cb_app', 'bank_rule', 'INSERT') AND has_table_privilege('cb_app', 'bank_rule', 'UPDATE') AND has_table_privilege('cb_app', 'bank_rule', 'DELETE')
--    UNION ALL SELECT 'backup reads', has_table_privilege('cb_backup', 'bank_rule', 'SELECT') AND NOT has_table_privilege('cb_backup', 'bank_rule', 'DELETE');

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS bank_rule (
  entity_id  uuid        NOT NULL,
  rule_id    uuid        NOT NULL,                 -- made by the page: the same rule saved again replaces itself
  side       text        NOT NULL CHECK (side IN ('in', 'out')),
  when_json  jsonb       NOT NULL CHECK (jsonb_typeof(when_json) = 'object' AND octet_length(when_json::text) <= 1500),
  answer     jsonb       NOT NULL CHECK (jsonb_typeof(answer) = 'object' AND octet_length(answer::text) <= 1000),
  pack       text        NOT NULL CHECK (char_length(pack) BETWEEN 1 AND 40), -- the country pack version it was written under
  general    boolean     NOT NULL DEFAULT false,
  is_on      boolean     NOT NULL DEFAULT true,
  made_by    uuid,
  made_at    timestamptz NOT NULL DEFAULT now(),
  grant_id   uuid,                                 -- set when an adviser firm wrote it for the shop
  by_name    text,
  by_firm    text,
  CONSTRAINT bank_rule_pkey PRIMARY KEY (entity_id, rule_id)
);
ALTER TABLE bank_rule DROP CONSTRAINT IF EXISTS bank_rule_entity_fkey;
ALTER TABLE bank_rule ADD CONSTRAINT bank_rule_entity_fkey FOREIGN KEY (entity_id) REFERENCES identities (identity_id) ON DELETE CASCADE;

ALTER TABLE bank_rule ENABLE ROW LEVEL SECURITY;  ALTER TABLE bank_rule FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rls_entity ON bank_rule;
CREATE POLICY rls_entity ON bank_rule FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON bank_rule FROM PUBLIC;
REVOKE ALL ON bank_rule FROM cb_app;
REVOKE ALL ON bank_rule FROM cb_backup;
GRANT SELECT, INSERT, UPDATE, DELETE ON bank_rule TO cb_app;
GRANT SELECT ON bank_rule TO cb_backup;

COMMIT;
