-- RUN-2026-12-26-b974-compliance-paper-history.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte body of b974_compliance_paper_history.sql; run ONE of the two on a database.
-- schema-lint: allow R8 byte-for-byte copy of b974_compliance_paper_history.sql: Athi runs ONE of the two on a database, never both

-- b974_compliance_paper_history.sql — what a shop's paper record said BEFORE it was saved again (CMP-62; riskcomp-1225, 26 Dec 2026).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (a box's own test DB only). Safe to repeat. It changes no existing row.
--    The api is correct BEFORE and AFTER this file runs: with no table a save goes through and the server log says no history could be kept; no "earlier" is shown.
-- NUMBER. b974: given by the coordinator. For cb-db to read before it lands (DB-79).
-- REASON. entity_compliance holds ONE row per (entity, standard, document). Saving the upload box again replaced the document link, the valid-until day and the status,
--    and a new number kept the old registry check. Nothing kept what stood before.
-- LOOKED AT (DISCIPLINES 4a): entity_compliance (one row per paper, by design: the current state); the paper's own self-chit (keeps the file, not the day or the check);
--    books_change_log (insert-only and fit in shape, REFUSED: the books year pack writes every row of it into change_log.csv, so paper rows would reach the accountant's export).
-- WHAT IT IS. One row per replacement: the record as it stood (number or document link, valid-until, status, check, when it had been saved), and when and by whom it was replaced.
--    Written only by lib/readiness.gatherDocument (through lib/paper-history), in the same transaction as the change.
-- THE READ IT SERVES. The latest earlier record of each paper of one shop ("earlier: valid until …" and "Put the earlier one back"): index (entity_id, standard_key, doc_key, replaced_at DESC).
-- ACCESS. RLS ENABLE + FORCE, as entity_compliance. cb_app: SELECT and INSERT only (insert-only by grant: no UPDATE, no DELETE). cb_backup: SELECT.
-- WIPE · RETENTION. A wiped business takes its rows with it (entity_id → identities, ON DELETE CASCADE; scripts/WIPE.sql finds the table by entity_id). Kept as long as the business is.
-- OWNER: lib/paper-history.js · lib/readiness.js gatherDocument.
-- ROLL BACK (nothing else reads it): DROP TABLE IF EXISTS compliance_paper_history;
-- CHECK (read-only, must read ok = true):
--    SELECT 'table, RLS forced, insert-only for cb_app' AS what,
--           (SELECT count(*) FROM pg_class WHERE relname = 'compliance_paper_history' AND relrowsecurity AND relforcerowsecurity) = 1
--       AND has_table_privilege('cb_app', 'compliance_paper_history', 'INSERT') AND NOT has_table_privilege('cb_app', 'compliance_paper_history', 'UPDATE')
--       AND NOT has_table_privilege('cb_app', 'compliance_paper_history', 'DELETE') AS ok;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS compliance_paper_history (
  history_id   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id    uuid        NOT NULL,
  standard_key text        NOT NULL,
  doc_key      text        NOT NULL,
  evidence_ref text,
  valid_until  date,
  status       text        NOT NULL,
  verification jsonb       NOT NULL DEFAULT '{}'::jsonb,
  gathered_at  timestamptz,
  replaced_at  timestamptz NOT NULL DEFAULT now(),
  replaced_by  uuid
);
ALTER TABLE compliance_paper_history DROP CONSTRAINT IF EXISTS compliance_paper_history_entity_fkey;
ALTER TABLE compliance_paper_history ADD CONSTRAINT compliance_paper_history_entity_fkey FOREIGN KEY (entity_id) REFERENCES identities (identity_id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS compliance_paper_history_latest ON compliance_paper_history (entity_id, standard_key, doc_key, replaced_at DESC);

ALTER TABLE compliance_paper_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE compliance_paper_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rls_entity ON compliance_paper_history;
CREATE POLICY rls_entity ON compliance_paper_history
  USING (entity_id = (NULLIF(current_setting('app.current_entity', true), ''))::uuid)
  WITH CHECK (entity_id = (NULLIF(current_setting('app.current_entity', true), ''))::uuid);

REVOKE ALL ON compliance_paper_history FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON compliance_paper_history FROM cb_app;
GRANT SELECT, INSERT ON compliance_paper_history TO cb_app;
GRANT SELECT ON compliance_paper_history TO cb_backup;

COMMIT;
