-- b924_books_action_step_auditor.sql — ACC-375 (2 Dec 2026): an AUDITOR can PROPOSE an adjusting journal in the same maker-checker queue the adviser firms and the shop's Bookkeeper use (b867, b884).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first, AFTER b867 and b884 (it edits that table). Safe to repeat (DROP ... IF EXISTS first, then ADD / CREATE).
--    It touches no existing row. The api is correct BEFORE and AFTER this file runs: until it runs, an auditor's proposal is answered 403 ACTION_NOT_ALLOWED ("The approval list cannot take this yet") and nothing is written.
-- NUMBER. b922 is the highest on develop and b923 is api #1627 (dep_method); this is b924. Rename before landing if another round took it.
-- WHAT IT CHANGES (books_action_step, one table, no new table):
--    role   gains 'auditor' — the auditor's PROPOSED adjusting entry; the owner accepts it through the ONE posting writer; the auditor never reviews, accepts, returns or posts.
--    shape  an auditor step is only ever the first one: step 'prepared', kind 'journal', and it names its auditor grant.
--    RLS    one more INSERT policy, action_insert_auditor: the store's scope, step 'prepared', role 'auditor', kind 'journal', and a LIVE AUDITOR grant of this store (preset 'auditor', not revoked, not expired) — as b867's firm policy asks of the adviser grant.
--    Still INSERT-ONLY: the books_insert_only() trigger refuses UPDATE and DELETE for every role; cb_app keeps SELECT, INSERT only; forced RLS stays.
--    ⚠️ "only the owner accepts" is APP-ENFORCED, as in b867 and b884: the api's accept door is ownerOnly and an auditor step can only be `prepared`.
-- money-group: currency covers total_minor (unchanged)
-- OWNER: lib/books-action.js · routes/books-actions.js · middleware/books-grant.js.
-- ROLL BACK (no row of role 'auditor' may exist first: delete nothing, the table is insert-only; if any exist, leave the file in place):
--    DROP POLICY IF EXISTS action_insert_auditor ON books_action_step;
--    ALTER TABLE books_action_step DROP CONSTRAINT IF EXISTS books_action_step_auditor_shape;
--    ALTER TABLE books_action_step DROP CONSTRAINT IF EXISTS books_action_step_role_check;
--    ALTER TABLE books_action_step ADD CONSTRAINT books_action_step_role_check CHECK (role IN ('maker', 'checker', 'owner', 'delegated', 'staff'));
-- CHECK (read-only, all-true multi-row block; every row must read ok = true):
--    SELECT 'forced RLS still on' AS what, (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE relname = 'books_action_step') AS ok
--    UNION ALL SELECT 'insert-only trigger still on', EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.books_action_step'::regclass AND tgname = 'books_action_step_insert_only')
--    UNION ALL SELECT 'cb_app: no UPDATE, no DELETE', NOT has_table_privilege('cb_app', 'public.books_action_step', 'UPDATE') AND NOT has_table_privilege('cb_app', 'public.books_action_step', 'DELETE')
--    UNION ALL SELECT 'role admits auditor', (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public.books_action_step'::regclass AND conname = 'books_action_step_role_check') LIKE '%auditor%'
--    UNION ALL SELECT 'auditor shape check', EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.books_action_step'::regclass AND conname = 'books_action_step_auditor_shape')
--    UNION ALL SELECT 'auditor insert policy', EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'books_action_step' AND policyname = 'action_insert_auditor' AND cmd = 'INSERT');
-- RLS: stated above (forced; select by store; insert by the firm with a live adviser grant, by the owner for its own store, by the store's staff for a held entry, and now by a live AUDITOR grant for a PROPOSED journal only).

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE books_action_step DROP CONSTRAINT IF EXISTS books_action_step_role_check;
ALTER TABLE books_action_step ADD CONSTRAINT books_action_step_role_check CHECK (role IN ('maker', 'checker', 'owner', 'delegated', 'staff', 'auditor'));
ALTER TABLE books_action_step DROP CONSTRAINT IF EXISTS books_action_step_auditor_shape;
ALTER TABLE books_action_step ADD CONSTRAINT books_action_step_auditor_shape CHECK (role <> 'auditor' OR (step = 'prepared' AND grant_id IS NOT NULL AND kind = 'journal'));

DROP POLICY IF EXISTS action_insert_auditor ON books_action_step;
CREATE POLICY action_insert_auditor ON books_action_step FOR INSERT
  WITH CHECK (store = NULLIF(current_setting('app.current_entity', true), '')::uuid
    AND step = 'prepared' AND role = 'auditor' AND kind = 'journal'
    AND EXISTS (SELECT 1 FROM books_access_grant g WHERE g.grant_id = books_action_step.grant_id AND g.grantor_entity = books_action_step.store
                AND g.preset = 'auditor' AND g.revoked_at IS NULL AND g.expires_at > now()));

COMMIT;
