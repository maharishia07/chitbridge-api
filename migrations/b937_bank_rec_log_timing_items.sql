-- b937_bank_rec_log_timing_items.sql — lane BNK-new-4 (14 Dec 2026): a sign-off keeps the net of the listed outstanding items AND the items behind it, so an auditor can see later what explained a gap.
--    timing_minor   the net of the listed items as the server checked it (the same signed figure the BRS adds: cheques issued less cheques deposited, not yet on the statement). NULL = not recorded (every row signed before this file, or from an older web).
--    timing_items   jsonb array, one object per item: { entry_id, entry_no, posting_date, net_minor (the ledger's own Dr less Cr on this account), narration }. NULL = not recorded.
--    timing_source  where the list came from: 'page_list' = listed by the page, checked against the books, NOT against the statement. NULL = not recorded. Stored whenever timing_items is.
--
-- ⚠️ NOT RUN anywhere · Athi's deployer lane runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat (IF NOT EXISTS). Nullable columns only; no row is rewritten, no sign-off already stored is touched or refused.
-- The api is correct BEFORE and AFTER this file runs: before it, the items are checked and the sign-off is stored without them (hasColumn false); after it, new sign-offs carry them.
-- LOOKED AT (DISCIPLINES 4a): bank_rec_log (b864 insert-only, one entity policy; b916 and b922 added columns the same way). No new table, no index (read with the row).
-- OWNER: lib/bank-rec-log.js appendStatement (the write) · lib/bank-rec-signoff.js (the check).
-- ROLL BACK: ALTER TABLE bank_rec_log DROP COLUMN IF EXISTS timing_minor, DROP COLUMN IF EXISTS timing_items, DROP COLUMN IF EXISTS timing_source;
-- CHECK (read-only, all-true block; every row must read ok = true):
--    SELECT 'timing columns' AS what, (SELECT count(*) FROM information_schema.columns WHERE table_name = 'bank_rec_log' AND column_name IN ('timing_minor', 'timing_items', 'timing_source') AND is_nullable = 'YES') = 3 AS ok
--    UNION ALL SELECT 'log still insert-only', NOT has_table_privilege('cb_app', 'public.bank_rec_log', 'UPDATE')
--    UNION ALL SELECT 'RLS still enabled and forced', (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.bank_rec_log'::regclass);
-- RLS: no table is new and no policy changes (the one entity policy of b864 covers the new columns).

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE bank_rec_log ADD COLUMN IF NOT EXISTS timing_minor bigint;
ALTER TABLE bank_rec_log ADD COLUMN IF NOT EXISTS timing_items jsonb CHECK (timing_items IS NULL OR jsonb_typeof(timing_items) = 'array');
ALTER TABLE bank_rec_log ADD COLUMN IF NOT EXISTS timing_source text CHECK (timing_source IS NULL OR timing_source IN ('page_list'));

COMMIT;
