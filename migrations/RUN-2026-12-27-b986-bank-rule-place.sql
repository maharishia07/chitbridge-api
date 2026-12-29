-- RUN-2026-12-27-b986-bank-rule-place.sql — Athi: run this ONE file (or b986_bank_rule_place.sql, never both), on a test database first. Run b980 before it.
-- schema-lint: allow R8 byte-for-byte copy of b986_bank_rule_place.sql: Athi runs ONE of the two
-- WHAT IT DOES: adds one empty column that will keep the order a person gives their bank rules. No existing row changes.
-- DOES ANYONE HAVE TO WAIT: no.
-- HOW TO GO BACK: the ROLL BACK line below; then restart the api.
--
-- b986_bank_rule_place.sql — the order a person gives two bank rules that both fit a line (requirement 7 and 9; lane rules-1227, 27 Dec 2026).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (a box's own test DB only). Needs b980 first. Safe to repeat. It changes no row.
--    The api is correct BEFORE and AFTER this file runs: with no column the page offers no order, and two rules that differ leave the line for the person.
-- NUMBER. b986 (given by the coordinator).
-- WHAT. One column on bank_rule: place, the person's order (1 = first). Empty = no order given. It is read only after "the client's own rule comes before a general one".
--       Two rules of the same place (both empty included) that would post differently still ask the person, as today.
-- PRIVACY. A small number; RLS of bank_rule covers it. RETENTION: with the rule.
-- OWNER: lib/bank-rules-rows.js · cb-finance, cb-db for the gate (DB-79).
-- ROLL BACK, then restart the api: ALTER TABLE bank_rule DROP COLUMN IF EXISTS place;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'place is there' AS what, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'bank_rule' AND column_name = 'place') AS ok;

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE bank_rule ADD COLUMN IF NOT EXISTS place integer;
ALTER TABLE bank_rule DROP CONSTRAINT IF EXISTS bank_rule_place_positive;
ALTER TABLE bank_rule ADD CONSTRAINT bank_rule_place_positive CHECK (place IS NULL OR place BETWEEN 1 AND 1000);

COMMIT;
