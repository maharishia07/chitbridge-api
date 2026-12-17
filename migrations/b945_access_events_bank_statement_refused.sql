-- b945_access_events_bank_statement_refused.sql — a bank statement refused because its account is none of the book's own bank accounts leaves an access_events row (REQ-FIRM-SEAT-WRONG-DOCUMENT slice 1, 17 Dec 2026; ISO 27001 A.8.15).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first, AFTER b886. Safe to repeat (DROP ... IF EXISTS first, then ADD). Run it BEFORE the code deploys, or the row is refused and counted as audit_lost; the refusal itself still stands.
-- Every value allowed before stays allowed; the list is b886's plus 'bank_statement_refused'. Touches no rows.
-- ROLL BACK (only while no row says 'bank_statement_refused'; if one does, the ADD stops with an error and nothing changes; never delete audit rows):
--   BEGIN; ALTER TABLE access_events DROP CONSTRAINT IF EXISTS access_events_action_check; ALTER TABLE access_events ADD CONSTRAINT access_events_action_check CHECK (action IN ('created', 'hat_changed', 'costs_changed', 'break_changed', 'removed', 'reactivated', 'reach_changed', 'code_issued', 'books_grant_given', 'books_grant_changed', 'books_grant_revoked', 'books_delegated_first', 'books_delegated_unlock', 'books_delegated_year_close', 'followups_restored', 'practice_switch_changed')); COMMIT;
-- CHECK (read-only): SELECT pg_get_constraintdef(oid) LIKE '%bank_statement_refused%' AS ok FROM pg_constraint WHERE conname = 'access_events_action_check';   (true after, false after the roll back)
-- RLS: access_events is already under RLS (entity-scoped); this adds no table and no policy.
BEGIN;
SET LOCAL lock_timeout = '5s';   -- a busy table fails the run fast (nothing changes; run it again) instead of queueing the live site behind it
ALTER TABLE access_events DROP CONSTRAINT IF EXISTS access_events_action_check;
ALTER TABLE access_events ADD CONSTRAINT access_events_action_check
  CHECK (action IN ('created', 'hat_changed', 'costs_changed', 'break_changed', 'removed', 'reactivated', 'reach_changed', 'code_issued', 'books_grant_given', 'books_grant_changed', 'books_grant_revoked', 'books_delegated_first', 'books_delegated_unlock', 'books_delegated_year_close', 'followups_restored', 'practice_switch_changed', 'bank_statement_refused'));
COMMIT;
