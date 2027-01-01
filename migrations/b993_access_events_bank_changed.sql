-- b993_access_events_bank_changed.sql — a change of the shop's bank details leaves an access_events row: the history the Bank settings keep (Athi 30 Dec 2026; ISO 27001 A.8.15).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first, AFTER b946. Safe to repeat (DROP ... IF EXISTS first, then ADD). No code writes the row yet: run it before the code that does.
-- THE ROW: entity_id = the shop · subject_identity_id = the shop · changed_by = who · at = when (the table's own clock) · action 'bank_changed' · before_value / after_value = {"field": "account_no", "last4": "8291"} (null on an add or a removal).
-- ⚠️ NEVER A FULL NUMBER: the second constraint refuses a 'bank_changed' row with no 'who', or with five digits in a run (spaces and dashes ignored) in its values or reason.
-- Every action allowed before stays allowed; the list is b946's plus 'bank_changed'. Touches no rows.
-- ROLL BACK (only while no row says 'bank_changed'; if one does, the ADD stops with an error and nothing changes; never delete audit rows):
--   BEGIN; ALTER TABLE access_events DROP CONSTRAINT IF EXISTS access_events_bank_last4_only; ALTER TABLE access_events DROP CONSTRAINT IF EXISTS access_events_action_check; ALTER TABLE access_events ADD CONSTRAINT access_events_action_check CHECK (action IN ('created', 'hat_changed', 'costs_changed', 'break_changed', 'removed', 'reactivated', 'reach_changed', 'code_issued', 'books_grant_given', 'books_grant_changed', 'books_grant_revoked', 'books_delegated_first', 'books_delegated_unlock', 'books_delegated_year_close', 'followups_restored', 'practice_switch_changed', 'bank_statement_refused')); COMMIT;
-- CHECK (read-only): SELECT pg_get_constraintdef(oid) LIKE '%bank_changed%' AS ok FROM pg_constraint WHERE conname = 'access_events_action_check';   (true after, false after the roll back)
-- RLS: access_events is already under forced RLS (entity-scoped, access_events_isolation); this adds no table, no policy and no grant.
BEGIN;
SET LOCAL lock_timeout = '5s';   -- a busy table fails the run fast (nothing changes; run it again) instead of queueing the live site behind it
ALTER TABLE access_events DROP CONSTRAINT IF EXISTS access_events_action_check;
ALTER TABLE access_events ADD CONSTRAINT access_events_action_check
  CHECK (action IN ('created', 'hat_changed', 'costs_changed', 'break_changed', 'removed', 'reactivated', 'reach_changed', 'code_issued', 'books_grant_given', 'books_grant_changed', 'books_grant_revoked', 'books_delegated_first', 'books_delegated_unlock', 'books_delegated_year_close', 'followups_restored', 'practice_switch_changed', 'bank_statement_refused', 'bank_changed'));
ALTER TABLE access_events DROP CONSTRAINT IF EXISTS access_events_bank_last4_only;
ALTER TABLE access_events ADD CONSTRAINT access_events_bank_last4_only
  CHECK (action <> 'bank_changed' OR (changed_by IS NOT NULL AND regexp_replace(coalesce(before_value::text, '') || '|' || coalesce(after_value::text, '') || '|' || coalesce(reason, ''), '[ -]', '', 'g') !~ '[0-9]{5}'));
COMMIT;
