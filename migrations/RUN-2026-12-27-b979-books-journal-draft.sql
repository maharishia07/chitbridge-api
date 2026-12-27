-- RUN-2026-12-27-b979-books-journal-draft.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte body of b979_books_journal_draft.sql; run ONE of the two on a database.
-- schema-lint: allow R8 byte-for-byte copy of b979_books_journal_draft.sql: Athi runs ONE of the two on a database, never both

-- b979_books_journal_draft.sql — ACC-676 (27 Dec 2026): manual journals. An unfinished journal can be saved, and a journal the client's owner writes can wait for a second person.
--
-- ⚠️ NOT RUN anywhere · cb-db reads it first · Athi runs production (Supabase SQL editor, AS postgres), SIT first. Safe to repeat. No row of any table is changed.
-- WHAT IT CHANGES
--   1. NEW table books_journal_draft: an unfinished journal. It has NO effect on the books, NO journal number (the number is given when it is posted) and no total (it may not balance yet).
--      It may be edited and deleted by the people of the client it belongs to; it goes when the journal is sent for approval.
--   2. books_action_step: the client's OWNER may write a `prepared` step (kind journal only, no grant), so an owner's own journal can wait for another person. Today the owner may only
--      accept, return or withdraw.
-- A firm's writer and approver need nothing new: they are the maker and delegated policies of b867.
-- OWNER: cb-accounting · cb-db for the gate.
-- ROLL BACK (steps are insert-only: once ONE owner-written journal exists the old constraint can never go back, so keep the constraint and drop only the policy):
--    DROP POLICY IF EXISTS action_insert_owner_journal ON books_action_step;
--    DROP TABLE IF EXISTS books_journal_draft;   (drafts have no effect on the books)
-- CHECK (read-only, one row, all three true):
--    SELECT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE relname = 'books_journal_draft') AS walled,
--           EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'books_action_step' AND policyname = 'action_insert_owner_journal') AS owner_may_write,
--           NOT has_table_privilege('cb_app', 'books_action_step', 'UPDATE') AS steps_still_insert_only;
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS books_journal_draft (
  draft_id           uuid        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  store              uuid        NOT NULL,
  grant_id           uuid,                    /* the firm's grant it was written under; NULL = the client's own person */
  author_identity_id uuid        NOT NULL,
  author_name        text,
  body               jsonb       NOT NULL CHECK (jsonb_typeof(body) = 'object' AND length(body::text) <= 100000),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS books_journal_draft_store_idx ON books_journal_draft (store, updated_at DESC);

ALTER TABLE books_journal_draft ENABLE ROW LEVEL SECURITY;  ALTER TABLE books_journal_draft FORCE ROW LEVEL SECURITY;
/* every door works in the client's own scope (app.current_entity); a row written under a grant needs that grant live to be written or changed (the door itself refuses an ended grant before any read) */
/* preset 'adviser' only: a read-only auditor grant saves no drafts (coordinator, 27 Dec); an auditor proposes through its one door, without a draft */
DROP POLICY IF EXISTS draft_own ON books_journal_draft;
CREATE POLICY draft_own ON books_journal_draft FOR ALL
  USING (store = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (store = NULLIF(current_setting('app.current_entity', true), '')::uuid
    AND (grant_id IS NULL OR EXISTS (SELECT 1 FROM books_access_grant g WHERE g.grant_id = books_journal_draft.grant_id AND g.grantor_entity = books_journal_draft.store
                                     AND g.preset = 'adviser' AND g.revoked_at IS NULL AND g.expires_at > now())));

REVOKE ALL ON books_journal_draft FROM cb_app, cb_backup;
GRANT SELECT, INSERT, UPDATE, DELETE ON books_journal_draft TO cb_app;
GRANT SELECT ON books_journal_draft TO cb_backup;
COMMENT ON TABLE books_journal_draft IS 'ACC-676: unfinished manual journals; no effect on the books and no journal number; deleted when sent for approval';

ALTER TABLE books_action_step DROP CONSTRAINT IF EXISTS books_action_step_grant_on_firm_steps;
ALTER TABLE books_action_step ADD CONSTRAINT books_action_step_grant_on_firm_steps
  CHECK (step NOT IN ('prepared', 'reviewed') OR grant_id IS NOT NULL OR role = 'staff' OR (role = 'owner' AND step = 'prepared' AND kind = 'journal'));
DROP POLICY IF EXISTS action_insert_owner_journal ON books_action_step;
CREATE POLICY action_insert_owner_journal ON books_action_step FOR INSERT
  WITH CHECK (store = NULLIF(current_setting('app.current_entity', true), '')::uuid
    AND step = 'prepared' AND role = 'owner' AND kind = 'journal' AND grant_id IS NULL);
COMMIT;
