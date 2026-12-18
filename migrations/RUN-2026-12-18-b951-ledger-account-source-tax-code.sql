-- schema-lint: allow R5 source_tax_code is a code word (an id such as not_reported), never an amount
-- NUMBER. RUN copy of b951_ledger_account_source_tax_code.sql, byte for byte below this line; Athi runs ONE of the two on a database, never both.
-- WHAT IT IS. ledger_account.source_tax_code text NULL: the account's DEFAULT tax code in the source books (Xero / QuickBooks chart), kept only when the BAS does not report it (not_reported · bas_excluded · out_of_scope: the same words as journal_line.tax_code, b945). NULL = nothing kept (every ledger before b951, every ordinary ledger), never "taxable".
--    WHY. xero3 account 220 "Fuel Tax Credit" is BAS Excluded; its journals ride in a BAS settlement entry that also carries the GST line, so the G1 reader (books-store.taxedIncomeLines) counted A$31,520.00 of it in Jun 2025. The Xero journal export has no tax-code column, so the line cannot say it; the ledger now does.
-- LOOKED AT (DISCIPLINES 4a): ledger_account (b302 source_code: the same nullable column and hasColumn guard); ledger_account is not insert-only, so a repair UPDATE is possible (RUN-...-repair file). No DEFAULT, no backfill here.
-- OWNER: lib/books-store.js (the one writer of ledger_account) · lib/move-in.js · cb-db for the gate (DB-79).
-- ROLL BACK: ALTER TABLE ledger_account DROP CONSTRAINT IF EXISTS ledger_account_source_tax_code_fmt; ALTER TABLE ledger_account DROP COLUMN IF EXISTS source_tax_code;
-- CHECK (read-only): SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'ledger_account' AND column_name = 'source_tax_code') AS ok;
-- RLS: unchanged (ENABLE + FORCE with the entity policy; a new column is covered).

BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.ledger_account ADD COLUMN IF NOT EXISTS source_tax_code text NULL;
ALTER TABLE public.ledger_account DROP CONSTRAINT IF EXISTS ledger_account_source_tax_code_fmt;
ALTER TABLE public.ledger_account ADD CONSTRAINT ledger_account_source_tax_code_fmt CHECK (source_tax_code IS NULL OR source_tax_code ~ '^[A-Za-z0-9_.:-]{1,32}$') NOT VALID;
COMMENT ON COLUMN public.ledger_account.source_tax_code IS 'BAS-EXCLUDED-1218: the source account default tax code when the BAS does not report it (not_reported, bas_excluded, out_of_scope); null = nothing kept';
COMMIT;
