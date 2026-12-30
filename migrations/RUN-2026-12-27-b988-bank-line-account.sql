-- b988_bank_line_account.sql — which bank account a claimed statement line is on (requirement 5, transfers between own accounts; 27 Dec 2026).
-- schema-lint: allow R8 byte-for-byte copy of b988_bank_line_account.sql: replayed after it the lint sees its indexes twice; Athi runs ONE of the two on a database, never both
--
-- NOT RUN anywhere. Athi runs it (Supabase SQL editor, AS postgres), SIT first (a box's own test DB only). Safe to repeat. Needs b971. It changes no existing row; no backfill.
--    The api is correct BEFORE and AFTER this file runs: with no column a claim is written as today and nothing is stored about its account.
-- A SERVER THAT RAN THE FIRST COPY (test servers only) needs this file once more: every statement is safe to repeat, and only the index is new.
-- NUMBER. b988. cb-db read the design 27 Dec 2026 (changes taken). The RUN- copy is byte for byte this body: Athi runs ONE of the two on a database.
-- WHAT. books_bank_line.account_id: the account whose statement the line is on. NULL = unknown, a person is asked. transfer_side: the claim is one side of a move between two bank accounts.
--       One side per account and entry. A split payment or settlement (several lines of one account on one entry) is transfer_side false and stays free.
-- WHY COMPOSITE. A plain foreign key on account_id is checked without row security and would accept another shop's account: the key is (entity_id, account_id).
-- WRITTEN AT INSERT ONLY (cb_app has no UPDATE grant on the table). The reversal trigger, row security and grants of b971 stand.
-- CHECK after it, each true:
--    SELECT 'columns' AS what, count(*) = 2 AS ok FROM information_schema.columns WHERE table_name = 'books_bank_line' AND column_name IN ('account_id', 'transfer_side')
--    UNION ALL SELECT 'composite key and check', count(*) = 2 FROM pg_constraint WHERE conname IN ('books_bank_line_account_fkey', 'books_bank_line_side_whole')
--    UNION ALL SELECT 'one side per account', count(*) = 1 FROM pg_indexes WHERE indexname = 'books_bank_line_transfer_side_uq'
--    UNION ALL SELECT 'index for the account key', count(*) = 1 FROM pg_indexes WHERE indexname = 'books_bank_line_account_idx';
-- ROLL BACK, then restart the api: DROP INDEX IF EXISTS books_bank_line_transfer_side_uq; DROP INDEX IF EXISTS books_bank_line_account_idx;
--    ALTER TABLE public.books_bank_line DROP CONSTRAINT IF EXISTS books_bank_line_account_fkey, DROP CONSTRAINT IF EXISTS books_bank_line_side_whole, DROP COLUMN IF EXISTS transfer_side, DROP COLUMN IF EXISTS account_id;
--    DROP INDEX IF EXISTS ledger_account_entity_account_uq;
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE UNIQUE INDEX IF NOT EXISTS ledger_account_entity_account_uq ON public.ledger_account (entity_id, account_id);
ALTER TABLE public.books_bank_line ADD COLUMN IF NOT EXISTS account_id uuid NULL;
ALTER TABLE public.books_bank_line ADD COLUMN IF NOT EXISTS transfer_side boolean NOT NULL DEFAULT false;
ALTER TABLE public.books_bank_line DROP CONSTRAINT IF EXISTS books_bank_line_account_fkey;
ALTER TABLE public.books_bank_line ADD CONSTRAINT books_bank_line_account_fkey FOREIGN KEY (entity_id, account_id) REFERENCES public.ledger_account (entity_id, account_id);
CREATE INDEX IF NOT EXISTS books_bank_line_account_idx ON public.books_bank_line (entity_id, account_id); /* the key is looked up when a ledger account is changed or removed */
ALTER TABLE public.books_bank_line DROP CONSTRAINT IF EXISTS books_bank_line_side_whole;
ALTER TABLE public.books_bank_line ADD CONSTRAINT books_bank_line_side_whole CHECK (NOT transfer_side OR (entry_id IS NOT NULL AND account_id IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS books_bank_line_transfer_side_uq ON public.books_bank_line (entity_id, entry_id, account_id) WHERE transfer_side;
COMMIT;
