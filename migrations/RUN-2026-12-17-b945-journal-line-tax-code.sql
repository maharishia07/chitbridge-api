-- RUN-2026-12-17-b945-journal-line-tax-code.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte b945_journal_line_tax_code.sql after the DB-79 gate (17 Dec); if b945 changes, regenerate this file from it.
-- Safe to run before or after the api that reads it lands (until it runs, a moved-in line carries no tax code and the return reads as before). Check afterwards: the CHECK line in the header below must read ok = true.
-- schema-lint: allow R8 byte-for-byte copy of b945_journal_line_tax_code.sql: replayed after it the lint sees the column twice; Athi runs ONE of the two on a database, never both

-- schema-lint: allow R5 tax_code is a code word (an id such as gst_free), never an amount
-- NUMBER. api develop ends at b941; open branches hold b942 (bank-undo), b943 (bank-finish), b944 (firm-invite-table) (cb-db, 17 Dec 2026) → b945. Re-list the open branches' migrations/ trees before landing and rename if another round took it.
-- WHAT IT IS. journal_line.tax_code text NULL: the tax code a moved-in journal line carried in the source books, as one of the pack's ids (taxable · gst_free · input_taxed · not_reported · bas_excluded · out_of_scope). journal_line.tax_rate stays a RATE (read as a number by six readers); a word never goes there.
--    NULL means "unknown" (every line written before b945, every line with no code), never "no tax". The values are the PACK's, so there is only a FORMAT check, no value list.
-- LOOKED AT (DISCIPLINES 4a): journal_line (b392 txn_currency, b928 offer_id: nullable columns with a hasColumn guard, the same way); books_insert_only() (an ADD COLUMN is not an UPDATE); no DEFAULT and no backfill (the table is insert-only).
-- OWNER: lib/books-store.js (the one writer of journal_line) · lib/books-line-tax-code.js · cb-db for the gate (DB-79).
-- ROLL BACK (nothing else reads it before the build ships): ALTER TABLE journal_line DROP CONSTRAINT IF EXISTS journal_line_tax_code_fmt; ALTER TABLE journal_line DROP COLUMN IF EXISTS tax_code;
-- CHECK (read-only): SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'journal_line' AND column_name = 'tax_code') AS ok;
-- RLS: unchanged. journal_line is already ENABLE + FORCE with its entity policy; a new column is covered by the table's policy.

BEGIN;
SET LOCAL lock_timeout = '5s';   -- a busy table fails the run fast (nothing changes; run it again) instead of queueing the live site behind it
ALTER TABLE public.journal_line ADD COLUMN IF NOT EXISTS tax_code text NULL;
ALTER TABLE public.journal_line DROP CONSTRAINT IF EXISTS journal_line_tax_code_fmt;   -- idempotent re-run: no DO block (the runner cannot parse $$)
ALTER TABLE public.journal_line ADD CONSTRAINT journal_line_tax_code_fmt CHECK (tax_code IS NULL OR tax_code ~ '^[A-Za-z0-9_.:-]{1,32}$') NOT VALID;
COMMENT ON COLUMN public.journal_line.tax_code IS 'MOVEIN-TAX-CODE: the pack id of the tax code a moved-in line carried (gst_free, input_taxed, ...); null = unknown, never "no tax"; the tax RATE stays in tax_rate';
COMMIT;
