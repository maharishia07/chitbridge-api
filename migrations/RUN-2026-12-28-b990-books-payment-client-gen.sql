-- b990_books_payment_client_gen.sql — a bank line whose PAYMENT was reversed can be answered again under the SAME reference (bank P1, 28 Dec 2026). The twin of b947, for books_payment.
--
-- ⚠️ NOT RUN anywhere yet. cb-db reads it first (gate DB-79). Test boxes only; production is Athi's (Supabase SQL editor, AS postgres).
-- WHY. books_payment_client_uq is UNIQUE (entity_id, client_ref): a reference that ever recorded a payment can never record another, also when that payment's entry has since been reversed. A receipt or supplier
--      payment answered wrongly from a bank line, then undone, could not be answered again: the money was then in no account. The index cannot look at journal_entry to see the reversal.
-- WHAT. One column books_payment.client_gen (integer, NOT NULL, default 0) = which payment of that reference this is. The unique index becomes (entity_id, client_ref, client_gen), SAME name and filter.
--      So at most one payment per reference and generation: the reversed one keeps its row and its reference; the next one is generation + 1; two presses at once meet on one generation and one loses.
--      The api writes a generation above 0 only when the latest entry of the reference's payment is reversed AND the reference names a bank line (the one rule: lib/books-source-gen.released).
-- ORDER. The api that writes ON CONFLICT DO NOTHING (no column list) must be LIVE BEFORE this file runs: the older api names the old index (entity_id, client_ref) and EVERY payment insert fails (42P10) once it is widened.
-- OLD ROWS. Every existing row reads generation 0, so the new index holds exactly when the old one did. Until this runs the newer api behaves as today (a reversed payment's line stays refused in words).
-- RE-RUN is safe. LOCK. lock_timeout 5s. Building the index scans books_payment once; run it in a quiet minute.
-- ROLL BACK (only while no generation above 0 exists: SELECT count(*) FROM books_payment WHERE client_gen > 0 must be 0):
--      BEGIN; SET LOCAL lock_timeout = '5s'; DROP INDEX books_payment_client_uq; CREATE UNIQUE INDEX books_payment_client_uq ON books_payment (entity_id, client_ref) WHERE client_ref IS NOT NULL; ALTER TABLE books_payment DROP COLUMN client_gen; COMMIT;  then restart the api (it remembers that the column was there).
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'column exists, not null, default 0' AS what, (SELECT count(*) FROM information_schema.columns WHERE table_name = 'books_payment' AND column_name = 'client_gen' AND is_nullable = 'NO' AND column_default = '0') = 1 AS ok
--    UNION ALL SELECT 'index covers the generation', (SELECT indexdef FROM pg_indexes WHERE indexname = 'books_payment_client_uq') LIKE '%(entity_id, client_ref, client_gen)%'
--    UNION ALL SELECT 'no reference has two payments of one generation', NOT EXISTS (SELECT 1 FROM books_payment WHERE client_ref IS NOT NULL GROUP BY entity_id, client_ref, client_gen HAVING count(*) > 1);
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE books_payment ADD COLUMN IF NOT EXISTS client_gen integer NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS books_payment_client_gen_uq ON books_payment USING btree (entity_id, client_ref, client_gen) WHERE (client_ref IS NOT NULL);
DROP INDEX IF EXISTS books_payment_client_uq;
ALTER INDEX IF EXISTS books_payment_client_gen_uq RENAME TO books_payment_client_uq;
COMMIT;
