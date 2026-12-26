-- schema-lint: allow R8 byte-for-byte copy of b976_books_counted_after_bulk.sql: Athi runs ONE of the two on a database, never both
-- b976_books_counted_after_bulk.sql — SPD-67: the database counts the books' tables again soon after a large add, however the lines came in.
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat. It touches no row and no data: two storage settings on each of six tables.
--    The api is correct before and after this file runs; it needs no code.
-- WHY. Postgres counts a table again by itself after 50 rows plus 10 percent of the WHOLE table have changed. In a table shared by every shop one new shop's import never reaches that, so the
--      database goes on believing the shop holds about one row and its books screens stop at the time limit. With these settings: counted after about 1,000 changed rows, within about a minute.
-- TABLES. The six a large import or bank run writes into (cb-db, 26 Dec 2026). cb-db's GO: settings only, no function.
-- OWNER: cb-finance (SPD-67) · cb-db for the gate.
-- ROLL BACK: ALTER TABLE <each> RESET (autovacuum_analyze_scale_factor, autovacuum_analyze_threshold);
-- CHECK (read-only, every row must read ok = true, six rows):
--    SELECT relname AS what, reloptions @> ARRAY['autovacuum_analyze_scale_factor=0', 'autovacuum_analyze_threshold=1000'] AS ok FROM pg_class
--     WHERE relname IN ('journal_entry', 'journal_line', 'account_balance', 'party_item', 'books_payment', 'bank_rec_log') AND relkind = 'r';
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE journal_entry SET (autovacuum_analyze_scale_factor = 0, autovacuum_analyze_threshold = 1000);
ALTER TABLE journal_line SET (autovacuum_analyze_scale_factor = 0, autovacuum_analyze_threshold = 1000);
ALTER TABLE account_balance SET (autovacuum_analyze_scale_factor = 0, autovacuum_analyze_threshold = 1000);
ALTER TABLE party_item SET (autovacuum_analyze_scale_factor = 0, autovacuum_analyze_threshold = 1000);
ALTER TABLE books_payment SET (autovacuum_analyze_scale_factor = 0, autovacuum_analyze_threshold = 1000);
ALTER TABLE bank_rec_log SET (autovacuum_analyze_scale_factor = 0, autovacuum_analyze_threshold = 1000);
COMMIT;
