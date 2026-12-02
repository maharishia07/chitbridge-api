-- b922_bank_closing_source.sql — bank closing source (2 Dec 2026, api area/bank-api-1202; spec docs/requirements/REQ-STATEMENT-CLOSING.md section 6, cb-critic BUILD WITH CHANGES).
--
-- ⚠️ NOT RUN anywhere · Athi's deployer lane runs it (Supabase SQL editor, AS postgres), SIT first; gate DB-79 (cb-db). Safe to repeat (ADD COLUMN IF NOT EXISTS). Two nullable columns on two existing tables; no row is rewritten.
-- The api is correct BEFORE and AFTER this file runs: every read of the new columns is behind schema.hasColumn; before it a sign-off that says its closing was typed is refused in words (BOOKS_NOT_MIGRATED),
-- a sign-off that says nothing signs exactly as today, and a kept statement file without a closing is kept as today.
-- LOOKED AT (DISCIPLINES 4a): no column for a closing exists on bank_statement_file (the device parses; the server never does) and none for how a closing was got on bank_rec_log (grep closing_ lib/ migrations/ on origin/develop).
-- WHAT IT DOES.
--    bank_statement_file.closing_minor  bigint NULL: the closing the device read from THIS file, signed minor units, sent at keep time. Insert-only table: files kept before this stay NULL for ever, read as "cannot tell", never as 0.
--    bank_rec_log.closing_source        text NULL CHECK ('file' | 'typed'): how the signed closing_bank_minor was got. NULL = not recorded (a sign-off from an older web, or before this file ran).
-- OWNER: lib/bank-statement-file.js (closing_minor), lib/bank-rec-signoff.js + lib/bank-rec-log.js (closing_source).
-- ROLL BACK: ALTER TABLE bank_statement_file DROP COLUMN IF EXISTS closing_minor; ALTER TABLE bank_rec_log DROP COLUMN IF EXISTS closing_source;
-- CHECK (read-only, all-true block; every row must read ok = true):
--    SELECT 'closing_minor exists' AS what, count(*) = 1 AS ok FROM information_schema.columns WHERE table_name = 'bank_statement_file' AND column_name = 'closing_minor'
--    UNION ALL SELECT 'closing_source exists', count(*) = 1 FROM information_schema.columns WHERE table_name = 'bank_rec_log' AND column_name = 'closing_source'
--    UNION ALL SELECT 'no row rewritten', count(*) = 0 FROM bank_rec_log WHERE closing_source IS NOT NULL AND kind <> 'statement';
-- RLS: unchanged (both tables keep ENABLE + FORCE + their entity policy; cb_app keeps SELECT and INSERT only, books_insert_only refuses UPDATE and DELETE).

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE bank_statement_file ADD COLUMN IF NOT EXISTS closing_minor bigint;
ALTER TABLE bank_rec_log ADD COLUMN IF NOT EXISTS closing_source text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_rec_log_closing_source_chk') THEN
    ALTER TABLE bank_rec_log ADD CONSTRAINT bank_rec_log_closing_source_chk CHECK (closing_source IS NULL OR closing_source IN ('file', 'typed'));
  END IF;
END $$;

COMMIT;
