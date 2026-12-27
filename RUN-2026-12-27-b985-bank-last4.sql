-- b985_ledger_account_bank_last4.sql — the last four digits of a bank account's number (cashnote; Athi, 27 Dec 2026: "add a statement automatically detects which bank statement").
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (a box's own test DB only). Safe to repeat. It changes no existing row; no backfill.
--    The api is correct BEFORE and AFTER this file runs: with no column the list carries no digits, the write is refused in words and rechart leaves the column alone.
-- NUMBER. b985. cb-db read the design 27 Dec 2026 (GO with four changes, taken). The RUN- copy is byte for byte this body: Athi runs ONE of the two on a database.
-- WHAT. ledger_account.bank_last4: four digits, on a ledger that is not a group and is an asset or a liability (a bank, card or UPI ledger). NULL = not known. Which ledgers ARE bank ledgers is the api's one test
--       (lib/cash-roles.isBankLedger): a row check cannot see the group.
-- PRIVACY. Never the whole number. Read only in the bank record's own list, never by the chart readers. Forgotten when a row is given another role (rechart).
-- OWNER: lib/bank-last4.js · cb-accounting, cb-db for the gate (DB-79). RLS: the table's own policy (rls_entity, forced) covers the column.
-- ROLL BACK, then restart the api: ALTER TABLE public.ledger_account DROP COLUMN IF EXISTS bank_last4;
ALTER TABLE public.ledger_account ADD COLUMN IF NOT EXISTS bank_last4 text NULL;
ALTER TABLE public.ledger_account DROP CONSTRAINT IF EXISTS ledger_account_bank_last4_fmt;
ALTER TABLE public.ledger_account ADD CONSTRAINT ledger_account_bank_last4_fmt CHECK (bank_last4 IS NULL
  OR (bank_last4 ~ '^[0-9]{4}$' AND NOT is_group AND nature IN ('asset', 'liability')));
