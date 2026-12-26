-- RUN-2026-12-27-b977-books-counted-never-later.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte body of b977_books_counted_never_later.sql; run ONE of the two on a database.
-- schema-lint: allow R8 byte-for-byte copy of b977_books_counted_never_later.sql: Athi runs ONE of the two on a database, never both

-- b977_books_counted_never_later.sql — corrects b976: the books' tables are never counted LATER than Postgres would by itself, small database or large.
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat. It touches no row and no data: two storage settings on each of six tables.
--    The api is correct before and after this file runs. It sets both values itself, so it is right whether or not b976 ran.
-- WHY. b976 set "after 1,000 changed rows, scale 0". Postgres by itself counts after 50 rows plus 10 percent of the table, so below about 9,500 rows b976 counted later than no setting at all.
--      Here: after 50 rows plus 0.2 percent of the table. 200 rows: 50 · 2,000: 54 · 200,000: 450 · 475,000: 1,000 · 1,000,000: 2,050.
--      Above about 475,000 rows this is later than b976 (still far sooner than the 10 percent). It changes analyze only; vacuum, the insert part too, is as before.
-- TABLES. The six of b976.
-- OWNER: cb-finance (SPD-67) · cb-db for the gate.
-- ROLL BACK (to no setting of our own, Postgres's 50 rows plus 10 percent): ALTER TABLE <each> RESET (autovacuum_analyze_scale_factor, autovacuum_analyze_threshold);
-- CHECK (read-only, six rows, every row must read ok = true; the second column shows the values):
--    SELECT relname AS what, reloptions AS settings, reloptions @> ARRAY['autovacuum_analyze_scale_factor=0.002', 'autovacuum_analyze_threshold=50'] AS ok FROM pg_class
--     WHERE oid IN ('public.journal_entry'::regclass, 'public.journal_line'::regclass, 'public.account_balance'::regclass, 'public.party_item'::regclass, 'public.books_payment'::regclass, 'public.bank_rec_log'::regclass)
--     ORDER BY relname;
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE journal_entry SET (autovacuum_analyze_scale_factor = 0.002, autovacuum_analyze_threshold = 50);
ALTER TABLE journal_line SET (autovacuum_analyze_scale_factor = 0.002, autovacuum_analyze_threshold = 50);
ALTER TABLE account_balance SET (autovacuum_analyze_scale_factor = 0.002, autovacuum_analyze_threshold = 50);
ALTER TABLE party_item SET (autovacuum_analyze_scale_factor = 0.002, autovacuum_analyze_threshold = 50);
ALTER TABLE books_payment SET (autovacuum_analyze_scale_factor = 0.002, autovacuum_analyze_threshold = 50);
ALTER TABLE bank_rec_log SET (autovacuum_analyze_scale_factor = 0.002, autovacuum_analyze_threshold = 50);
COMMIT;
