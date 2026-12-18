-- RUN-2026-12-18-b949-bank-rec-log-rule.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte b949_bank_rec_log_rule.sql after the DB-79 gate (18 Dec). Safe to run before or after the api.
-- schema-lint: allow R8 byte-for-byte copy of b949_bank_rec_log_rule.sql: Athi runs ONE of the two on a database, never both

-- b949_bank_rec_log_rule.sql — REQ-BANK-PAYEE-MEMORY B9 (18 Dec 2026): a third kind of row on the insert-only bank_rec_log, the PAYEE RULE, one book's kept answer for a payee.
--    kind 'rule'    act teach (a new answer, or a changed one, or a higher largest amount) · off · on · forget; the newest row for a key wins (the page and the route read it newest first).
--                   line_key     '<side>:<key words>', e.g. 'out:HARBOUR FUEL' (1 to 200 characters, upper case words or a handle; never a narration)
--                   rule_answer  jsonb, a FLAT object of ids and kind words the posting path already takes ({ type, class, tax_kind, party, ... }); never a name typed by a person, a narration, a note or an amount
--                   rule_pack    the pack version the answer was taught under (so a changed tax rule asks once)
--                   rule_max     the largest amount (minor units) the rule has decided; the next line asks when it is over 5 times this
--                   made_by, made_at, grant_id, by_name, by_firm: the stamps the other rows carry (the server's, never the body's)
--    The rule belongs to the BOOK (entity_id, RLS as every row), not to one bank account, so account_id may be NULL for a rule row (and only for a rule row).
--
-- ⚠️ NOT RUN anywhere · Athi runs it in production (Supabase SQL editor, AS postgres); test boxes may run it. SIT first (gate DB-79, cb-db). Safe to repeat (IF NOT EXISTS / DROP ... IF EXISTS first). No row is rewritten.
-- The api is correct BEFORE and AFTER this file runs: before it, GET /bank/rules answers an empty list with `kept: false` and POST /bank/rules answers 503 BOOKS_NOT_MIGRATED in words (the page keeps its rules on the device and says so).
-- NUMBER. b948 is the newest on api develop; no open branch holds b949 (all remote branches listed 18 Dec 2026). Re-list before landing and rename if another round took it.
-- LOOKED AT (DISCIPLINES 4a): b864 (the table, the kind and act CHECKs, the mark and statement CHECKs), b871 (grant_id, by_name, by_firm), b916, b922 (the nullable columns added the same way); every reader of bank_rec_log filters kind = 'mark' or 'statement' (lib/bank-rec-log.js), so a rule row never meets them.
-- OWNER: lib/bank-rules.js (the write and the read) · cb-db for the gate (DB-79).
-- ROLL BACK (nothing else reads a rule row; rows of kind rule cannot be deleted from an insert-only table, so they are kept as history):
--    ALTER TABLE bank_rec_log DROP CONSTRAINT IF EXISTS bank_rec_log_rule_chk, DROP CONSTRAINT IF EXISTS bank_rec_log_account_chk, DROP CONSTRAINT IF EXISTS bank_rec_log_not_rule_chk; DROP INDEX IF EXISTS bank_rec_log_rule_idx; SET NOT NULL on account_id only when no rule row exists; then restore the kind and act CHECKs without 'rule' and the four rule act words, only when no kind = 'rule' row exists. The api caches hasColumn (yes for good), so a rollback needs an api restart.
-- CHECK (read-only, all-true block):
--    SELECT 'kind allows rule' AS what, pg_get_constraintdef(oid) LIKE '%rule%' AS ok FROM pg_constraint WHERE conname = 'bank_rec_log_kind_check' AND conrelid = 'public.bank_rec_log'::regclass
--    UNION ALL SELECT 'rule columns present', (SELECT count(*) FROM information_schema.columns WHERE table_name = 'bank_rec_log' AND column_name IN ('rule_answer', 'rule_pack', 'rule_max')) = 3
--    UNION ALL SELECT 'account_id may be null', (SELECT is_nullable = 'YES' FROM information_schema.columns WHERE table_name = 'bank_rec_log' AND column_name = 'account_id')
--    UNION ALL SELECT 'log still insert-only', NOT has_table_privilege('cb_app', 'public.bank_rec_log', 'UPDATE')
--    UNION ALL SELECT 'RLS still enabled and forced', (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.bank_rec_log'::regclass);
-- RLS: no new table and no policy change (the one entity policy of b864 covers the new columns and the new kind); the REVOKE/GRANT of b864 stand (SELECT, INSERT only; the books_insert_only trigger refuses UPDATE and DELETE).

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE bank_rec_log ADD COLUMN IF NOT EXISTS rule_answer jsonb CHECK (rule_answer IS NULL OR (jsonb_typeof(rule_answer) = 'object' AND octet_length(rule_answer::text) <= 1000));
ALTER TABLE bank_rec_log ADD COLUMN IF NOT EXISTS rule_pack   text  CHECK (rule_pack IS NULL OR char_length(rule_pack) BETWEEN 1 AND 40);
ALTER TABLE bank_rec_log ADD COLUMN IF NOT EXISTS rule_max    bigint CHECK (rule_max IS NULL OR rule_max >= 0);

ALTER TABLE bank_rec_log ALTER COLUMN account_id DROP NOT NULL;

ALTER TABLE bank_rec_log DROP CONSTRAINT IF EXISTS bank_rec_log_kind_check;
ALTER TABLE bank_rec_log ADD CONSTRAINT bank_rec_log_kind_check CHECK (kind IN ('mark', 'statement', 'rule'));
ALTER TABLE bank_rec_log DROP CONSTRAINT IF EXISTS bank_rec_log_act_check;
ALTER TABLE bank_rec_log ADD CONSTRAINT bank_rec_log_act_check CHECK (act IS NULL OR act IN ('accept', 'undo', 'note', 'attach', 'teach', 'off', 'on', 'forget'));

-- a mark and a statement still name their account (the new column rule changed that for a rule row only); a rule names its key and act, and a teach names its answer
ALTER TABLE bank_rec_log DROP CONSTRAINT IF EXISTS bank_rec_log_account_chk;
ALTER TABLE bank_rec_log ADD CONSTRAINT bank_rec_log_account_chk CHECK (kind = 'rule' OR account_id IS NOT NULL);
ALTER TABLE bank_rec_log DROP CONSTRAINT IF EXISTS bank_rec_log_rule_chk;
ALTER TABLE bank_rec_log ADD CONSTRAINT bank_rec_log_rule_chk CHECK (kind <> 'rule' OR (account_id IS NULL AND line_key IS NOT NULL AND act IN ('teach', 'off', 'on', 'forget')
      AND (act <> 'teach' OR (rule_answer IS NOT NULL AND rule_pack IS NOT NULL AND rule_max IS NOT NULL))
      AND note IS NULL AND attach_ref IS NULL AND file_hash IS NULL AND period_from IS NULL AND period_to IS NULL AND opening_minor IS NULL AND closing_bank_minor IS NULL
      AND closing_books_minor IS NULL AND difference_minor IS NULL AND currency IS NULL AND tied IS NULL));
ALTER TABLE bank_rec_log DROP CONSTRAINT IF EXISTS bank_rec_log_not_rule_chk;
ALTER TABLE bank_rec_log ADD CONSTRAINT bank_rec_log_not_rule_chk CHECK (kind = 'rule' OR (act IS NULL OR act IN ('accept', 'undo', 'note', 'attach')) AND rule_answer IS NULL AND rule_pack IS NULL AND rule_max IS NULL);

-- WHY: a book's rules are read whole, newest first, by entity (entity_id leads for RLS); the account index cannot serve a row with no account
CREATE INDEX IF NOT EXISTS bank_rec_log_rule_idx ON bank_rec_log (entity_id, line_key, seq) WHERE kind = 'rule';

COMMIT;
