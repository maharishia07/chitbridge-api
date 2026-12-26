-- b970_followup_promise.sql — what a customer promised to pay: an amount beside a follow-up's day (the call outcome "Will pay"), so the cash view counts that amount and no more (structure-1225, 26 Dec 2026).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (a box's own test DB only). Safe to repeat. It changes no existing row.
--    The api is correct BEFORE and AFTER this file runs: the readers use to_jsonb(f)->>'promise_minor' (no column = no promise) and "Will pay" answers that the update is not in yet.
-- NUMBER. b970: next free (b969 is taken on another branch, checked 26 Dec 2026). For cb-db to read before it lands (DB-79).
-- WHAT IT IS. party_followup.promise_minor: whole minor units of the shop's currency; NULL = a plain follow-up (what WE will do), never a promise. The follow-ups that exist today stay plain.
-- PRIVACY · RETENTION · RLS · GRANTS: those of party_followup (b276); a new column changes none of them.
-- OWNER: lib/books-cashflow-promises.js (reader) · lib/crm-followups.js (writer) · tests/books-cashflow.test.cjs.
-- ROLL BACK: ALTER TABLE party_followup DROP COLUMN IF EXISTS promise_minor;
-- CHECK (read-only, must read ok = true):
--    SELECT 'column is there' AS what, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'party_followup' AND column_name = 'promise_minor' AND data_type = 'bigint') AS ok;

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE party_followup ADD COLUMN IF NOT EXISTS promise_minor bigint CONSTRAINT party_followup_promise_positive CHECK (promise_minor > 0);

COMMIT;
