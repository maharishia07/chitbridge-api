-- RUN-2026-12-26-b970-followup-promise.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte body of b970_followup_promise.sql; run ONE of the two on a database.
-- schema-lint: allow R8 byte-for-byte copy of b970_followup_promise.sql: Athi runs ONE of the two on a database, never both

-- b970_followup_promise.sql — what a customer promised to pay: amount, currency and day beside a follow-up (the call outcome "Will pay"), so the cash view counts that and no more (structure-1225, 26 Dec 2026).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (a box's own test DB only). Safe to repeat. It changes no existing row.
--    The api is correct BEFORE and AFTER this file runs: the reader uses to_jsonb(f)->>'promise_minor' (no column = no promise); "Will pay" saves the reminder and says the promise is not kept yet.
-- NUMBER. b970: next free (b966 is on develop, b967 ACC-598, b968 leave, b969 ACC-596). Shape read by laptop1; for cb-db to read before it lands (DB-79).
-- WHAT IT IS. party_followup.promise_minor (whole minor units) · promise_currency · promise_day (the day the money was promised; due_at stays the day for the next call).
--    All three filled or all three empty. Empty = a plain follow-up, never a promise. The follow-ups that exist today stay plain.
-- PRIVACY · RETENTION · RLS · GRANTS: those of party_followup (b276); new columns change none of them.
-- OWNER: lib/books-cashflow-promises.js (reader) · lib/crm-followups.js create (the one writer) · tests/books-cashflow.test.cjs · tests/promise-writer.test.cjs.
-- ROLL BACK: ALTER TABLE party_followup DROP COLUMN IF EXISTS promise_minor, DROP COLUMN IF EXISTS promise_currency, DROP COLUMN IF EXISTS promise_day;
-- CHECK (read-only, must read ok = true):
--    SELECT 'three columns and both checks' AS what,
--           (SELECT count(*) FROM information_schema.columns WHERE table_name = 'party_followup' AND column_name IN ('promise_minor','promise_currency','promise_day')) = 3
--       AND (SELECT count(*) FROM pg_constraint WHERE conname IN ('party_followup_promise_positive','party_followup_promise_whole')) = 2 AS ok;

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE party_followup ADD COLUMN IF NOT EXISTS promise_minor bigint;
ALTER TABLE party_followup ADD COLUMN IF NOT EXISTS promise_currency text;
ALTER TABLE party_followup ADD COLUMN IF NOT EXISTS promise_day date;
ALTER TABLE party_followup DROP CONSTRAINT IF EXISTS party_followup_promise_positive;
ALTER TABLE party_followup ADD CONSTRAINT party_followup_promise_positive CHECK (promise_minor > 0);
ALTER TABLE party_followup DROP CONSTRAINT IF EXISTS party_followup_promise_whole;
ALTER TABLE party_followup ADD CONSTRAINT party_followup_promise_whole CHECK (num_nulls(promise_minor, promise_currency, promise_day) IN (0, 3));

COMMIT;
