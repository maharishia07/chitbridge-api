-- RUN-2026-12-22-b960-books-payment-account-code.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte body of b960_books_payment_account_code.sql; run ONE of the two on a database, never both.
-- schema-lint: allow R8 byte-for-byte copy of b960_books_payment_account_code.sql: Athi runs ONE of the two on a database, never both

-- b960_books_payment_account_code.sql — the ledger a payment settles in (BANK-SECOND-ACCOUNT-1, P1 money; lane bank-second-account-1222, 22 Dec 2026).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (gate DB-79, cb-db). Safe to repeat. It changes no existing row and no existing column.
-- NUMBER. b960 follows b959 (highest on develop, 22 Dec 2026; no open branch holds b960).
-- WHAT. books_payment.account_code — the CODE of the shop's own cash or bank ledger the payment settled in (a statement line of a second bank ledger B reaches B, never the role-bank ledger A). NULL = the pack's mode role,
--    exactly as before (every payment that exists today). The code is a ledger_account.code of the same shop; the api checks it (own shop, a cash or bank ledger, active, the payment's currency) before it is written.
-- BEFORE THE MIGRATION RUNS the api is correct: a POST /payments that names no account is unchanged; one that NAMES an account is refused in words (lib/books-store.js paymentAccountReady), never posted to the main bank.
-- OWNER: lib/books.js recordPayment · lib/books-store.js insertPayment · cb-finance · cb-db for the gate.
-- RLS / GRANTS: books_payment already has RLS enabled and forced and its own grants; ADD COLUMN adds none and touches none.
-- ROLL BACK: BEGIN; ALTER TABLE books_payment DROP COLUMN account_code; COMMIT;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'books_payment.account_code exists, nullable, no default' AS what, (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'books_payment' AND column_name = 'account_code' AND is_nullable = 'YES' AND column_default IS NULL AND data_type = 'text') = 1 AS ok
--    UNION ALL SELECT 'RLS still forced on books_payment', (SELECT count(*) FROM pg_class WHERE relname = 'books_payment' AND relrowsecurity AND relforcerowsecurity) = 1
--    UNION ALL SELECT 'cb_app has no DELETE on books_payment', NOT has_table_privilege('cb_app', 'public.books_payment', 'DELETE');
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE books_payment ADD COLUMN IF NOT EXISTS account_code text;
COMMENT ON COLUMN books_payment.account_code IS 'b960 — the code of the shop''s own cash or bank ledger this payment settled in; NULL = the pack''s mode role. Written with the payment, never changed.';
COMMIT;
