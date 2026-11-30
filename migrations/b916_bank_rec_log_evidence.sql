-- b916_bank_rec_log_evidence.sql — walk AU-R5 P1 (28 Nov 2026): a sign-off says what it rested on. Two NULLABLE columns on the insert-only bank_rec_log:
--    statement_to  the last day the statement itself covers (the statement's stated end, else its last line; sent by the device that parsed it). A sign-off may not claim a period_to past it.
--    open_lines    how many statement lines still needed a decision when it was signed (0 = all matched, recorded or explained). NULL = not counted (every row signed before this file).
--
-- ⚠️ NOT RUN anywhere · Athi's deployer lane runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat (IF NOT EXISTS). Nullable columns only; no row is rewritten.
-- The api is correct BEFORE and AFTER this file runs: before it, the two figures are accepted and not kept, and every sign-off reads "statement end not recorded · lines not counted"; after it, new sign-offs carry them.
-- LOOKED AT (DISCIPLINES 4a): bank_rec_log (b864, insert-only, one entity policy; b871 added grant_id/by_name/by_firm the same way). No new table, no index (read by seq with the row).
-- OWNER: lib/bank-rec-log.js appendStatement (the write) and evidenceOf (the read).
-- ROLL BACK: ALTER TABLE bank_rec_log DROP COLUMN IF EXISTS statement_to, DROP COLUMN IF EXISTS open_lines;
-- CHECK (read-only, all-true block; every row must read ok = true):
--    SELECT 'evidence columns' AS what, (SELECT count(*) FROM information_schema.columns WHERE table_name = 'bank_rec_log' AND column_name IN ('statement_to', 'open_lines') AND is_nullable = 'YES') = 2 AS ok
--    UNION ALL SELECT 'log still insert-only', NOT has_table_privilege('cb_app', 'public.bank_rec_log', 'UPDATE')
--    UNION ALL SELECT 'RLS still enabled and forced', (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.bank_rec_log'::regclass);
-- RLS: no table is new and no policy changes (the one entity policy of b864 covers the new columns).

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE bank_rec_log ADD COLUMN IF NOT EXISTS statement_to date;
ALTER TABLE bank_rec_log ADD COLUMN IF NOT EXISTS open_lines   integer CHECK (open_lines IS NULL OR open_lines >= 0);

COMMIT;
