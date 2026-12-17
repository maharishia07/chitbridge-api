-- b947_journal_entry_source_gen.sql — a bank line whose entry was REVERSED can be added again under the SAME reference (bank P1, 17 Dec 2026, lane bank-p1-1217; coordinator: "the one-entry-per-reference rule must ignore reversed entries").
--
-- ⚠️ NOT RUN on production · Athi runs it (Supabase SQL editor, AS postgres), SIT first (gate DB-79, cb-db). Run on the lane's test box only so far.
-- WHY. journal_entry_src_uq is UNIQUE (entity_id, source_ref): a reference that ever posted can never post again, and journal_entry is insert-only (books_insert_only), so the index cannot "see" that the first entry
--    was reversed later (a reversal is another row; a partial index cannot look at another row). The page said "added" for a line whose entry was reversed and nothing posted, and the month could never be signed off.
-- WHAT. One column journal_entry.source_gen (integer, NOT NULL, default 0) = which post of that reference this entry is. The unique index becomes (entity_id, source_ref, source_gen) with the SAME name and filter.
--    Every existing row is generation 0, so the new index holds exactly when the old one did. Only lib/books-duplicate.js writes a generation above 0: a BANK-LINE reference (lib/bank-source-ref FORMS) whose latest entry
--    is reversed posts again as generation = the number of entries the reference already has. Everything else (invoices, chits, closes, payments) still answers a repeat with the first entry, as before.
--    A race of two re-adds meets the same index: one wins, the other reads the winner (duplicate: true), as for the first post.
-- BEFORE THE MIGRATION RUNS the api is correct: lib/books-source-gen.ready() reads the schema, the re-add answers "reversed: true" as it did, and the page says in words that the line could not be added again.
-- RE-RUN is a no-op (the index swap only runs while the index is not yet the three-column one). LOCK. lock_timeout 5s: a busy table fails the run instead of queueing every write behind it. Building the new index scans journal_entry once; run it in a quiet minute (CREATE UNIQUE INDEX without CONCURRENTLY, so it can sit inside the one transaction below).
-- ROLL BACK (only while no generation above 0 exists: check the first query below): BEGIN; DROP INDEX journal_entry_src_uq; CREATE UNIQUE INDEX journal_entry_src_uq ON journal_entry (entity_id, source_ref) WHERE source_ref IS NOT NULL; ALTER TABLE journal_entry DROP COLUMN source_gen; COMMIT;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'column exists, not null, default 0' AS what, (SELECT count(*) FROM information_schema.columns WHERE table_name = 'journal_entry' AND column_name = 'source_gen' AND is_nullable = 'NO' AND column_default = '0') = 1 AS ok
--    UNION ALL SELECT 'index covers the generation', (SELECT indexdef FROM pg_indexes WHERE indexname = 'journal_entry_src_uq') LIKE '%(entity_id, source_ref, source_gen)%'
--    UNION ALL SELECT 'no reference has two entries of one generation', NOT EXISTS (SELECT 1 FROM journal_entry WHERE source_ref IS NOT NULL GROUP BY entity_id, source_ref, source_gen HAVING count(*) > 1);
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE journal_entry ADD COLUMN IF NOT EXISTS source_gen integer NOT NULL DEFAULT 0;
DO $ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='journal_entry_src_uq' AND indexdef LIKE '%(entity_id, source_ref, source_gen)%') THEN
  CREATE UNIQUE INDEX IF NOT EXISTS journal_entry_src_gen_uq ON journal_entry USING btree (entity_id, source_ref, source_gen) WHERE (source_ref IS NOT NULL);
  DROP INDEX IF EXISTS journal_entry_src_uq;
  ALTER INDEX journal_entry_src_gen_uq RENAME TO journal_entry_src_uq;
 END IF; END $;
COMMIT;
