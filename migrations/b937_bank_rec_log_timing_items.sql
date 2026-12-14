-- b937_bank_rec_log_timing_items.sql — lane BNK-new-4 (14 Dec 2026, api branch l1/finance-bank-signoff-net-1214; plan docs/critique/L1-BNK-NEW-4.md): a sign-off keeps the net of the listed outstanding items AND the items behind it,
-- so an auditor can see later what explained a gap. Before this the net came only from the page and was kept nowhere.
--
-- ⚠️ NOT RUN anywhere · Athi's deployer lane runs it (Supabase SQL editor, AS postgres), SIT first; gate DB-79 (cb-db read it 14 Dec: GO with the two edits now in). Safe to repeat (ADD COLUMN IF NOT EXISTS; each constraint added only when pg_constraint lacks it, as b922).
-- Three nullable columns on one existing table; no row is rewritten, no sign-off already stored is touched or refused.
-- The api is correct BEFORE and AFTER this file runs: every read and write of the new columns is behind schema.hasColumn('bank_rec_log', 'timing_items'). Before it, the listed items are still CHECKED against the books and the sign-off
-- is stored without them, and the answer says so ("checked but not kept until the next update"); after it, new sign-offs carry them. Run it BEFORE the web release that sends `timing_items`.
-- LOOKED AT (DISCIPLINES 4a): bank_rec_log (b864 insert-only, one entity policy; b916 evidence columns and b922 closing_source were added the same way). grep timing_ lib/ migrations/ on origin/develop: nothing of this name exists. No new table, no index (read with the row).
-- WHAT IT DOES.
--    timing_minor   bigint NULL  the net of the listed items as the server checked it: -(sum of the entries' Dr - Cr) = cheques issued less deposits not credited (the sign the BRS adds). 0 is a value ("the list nets to nil"), NULL is "not recorded".
--    timing_items   jsonb  NULL  an array, at most 500 items, one object per item: { entry_id, entry_no, posting_date, net_minor (the ledger's own Dr less Cr on the account) }. [] = "a list was sent and it was empty" (kept, so the next month is not read as legacy).
--    timing_source  text   NULL  'page_list' = listed by the page, checked against the books, NOT against the statement.
--    Constraints (named): bank_rec_log_timing_kind_chk (a mark row carries none of the three: they are NULL unless kind = 'statement') · bank_rec_log_timing_all_or_none_chk (all three NULL or all three set, so [] with 0 stays different from "not recorded")
--    · bank_rec_log_timing_items_chk (an array, 500 items at most: the api's MAX_TIMING_ITEMS in lib/bank-rec-signoff.js, the SAME number; a longer list is refused in words by the api, never cut) · bank_rec_log_timing_source_chk ('page_list').
--    Why 500: entry_ids on a mark is capped at 50 (b864); a month's cheques and deposits not yet on the statement for a busy shop is tens, a few hundred at the most; 500 items is about 75 KB of jsonb a row. This is a judgement, not a census: re-count with the real lists after the first quarter.
-- OWNER: lib/bank-rec-log.js appendStatement (the write) · lib/bank-rec-signoff.js (the proof and MAX_TIMING_ITEMS).
-- ROLL BACK (drops the kept lists of every sign-off made since: copy the three columns first if any exist): ALTER TABLE bank_rec_log DROP CONSTRAINT IF EXISTS bank_rec_log_timing_kind_chk, DROP CONSTRAINT IF EXISTS bank_rec_log_timing_all_or_none_chk, DROP CONSTRAINT IF EXISTS bank_rec_log_timing_items_chk, DROP CONSTRAINT IF EXISTS bank_rec_log_timing_source_chk,
--    DROP COLUMN IF EXISTS timing_minor, DROP COLUMN IF EXISTS timing_items, DROP COLUMN IF EXISTS timing_source; THEN RESTART the api: schema.hasColumn keeps a found column for good, so after the drop every sign-off and every GET /bank/log would name columns that are gone.
-- CHECK (read-only, all-true block; every row must read ok = true):
--    SELECT 'timing columns' AS what, (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'bank_rec_log' AND column_name IN ('timing_minor', 'timing_items', 'timing_source') AND is_nullable = 'YES') = 3 AS ok
--    UNION ALL SELECT 'four named constraints', (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.bank_rec_log'::regclass AND conname IN ('bank_rec_log_timing_kind_chk', 'bank_rec_log_timing_all_or_none_chk', 'bank_rec_log_timing_items_chk', 'bank_rec_log_timing_source_chk')) = 4
--    UNION ALL SELECT 'log still insert-only', NOT has_table_privilege('cb_app', 'public.bank_rec_log', 'UPDATE')
--    UNION ALL SELECT 'RLS still enabled and forced', (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.bank_rec_log'::regclass);
-- RLS: no table is new and no policy changes (the one entity policy of b864 covers the new columns; cb_app keeps SELECT and INSERT only, books_insert_only refuses UPDATE and DELETE).

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE bank_rec_log ADD COLUMN IF NOT EXISTS timing_minor bigint;
ALTER TABLE bank_rec_log ADD COLUMN IF NOT EXISTS timing_items jsonb;
ALTER TABLE bank_rec_log ADD COLUMN IF NOT EXISTS timing_source text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.bank_rec_log'::regclass AND conname = 'bank_rec_log_timing_kind_chk') THEN
    ALTER TABLE bank_rec_log ADD CONSTRAINT bank_rec_log_timing_kind_chk CHECK (kind = 'statement' OR (timing_minor IS NULL AND timing_items IS NULL AND timing_source IS NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.bank_rec_log'::regclass AND conname = 'bank_rec_log_timing_all_or_none_chk') THEN
    ALTER TABLE bank_rec_log ADD CONSTRAINT bank_rec_log_timing_all_or_none_chk CHECK ((timing_minor IS NULL AND timing_items IS NULL AND timing_source IS NULL) OR (timing_minor IS NOT NULL AND timing_items IS NOT NULL AND timing_source IS NOT NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.bank_rec_log'::regclass AND conname = 'bank_rec_log_timing_items_chk') THEN
    ALTER TABLE bank_rec_log ADD CONSTRAINT bank_rec_log_timing_items_chk CHECK (timing_items IS NULL OR CASE WHEN jsonb_typeof(timing_items) = 'array' THEN jsonb_array_length(timing_items) <= 500 ELSE false END);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.bank_rec_log'::regclass AND conname = 'bank_rec_log_timing_source_chk') THEN
    ALTER TABLE bank_rec_log ADD CONSTRAINT bank_rec_log_timing_source_chk CHECK (timing_source IS NULL OR timing_source IN ('page_list'));
  END IF;
END $$;

COMMIT;
