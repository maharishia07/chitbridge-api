-- b939_books_setting_moved_in_until.sql — MOVEIN-GAP-1 (16 Dec 2026, lane movein-gap-1216; owner cb-accounting, critic GO with changes 16 Dec).
-- The start of the shop-day AFTER the latest "journals up to and including" of a moved-in general ledger. The live floor (lib/books-start liveFloorDay) is the EARLIER of live_from
-- (b938, the switch-on day) and this, so the months between the last moved-in journal and the switch-on are the shop's own. NULL = no general ledger moved in with a date: the floor is live_from.
-- The api is correct BEFORE and AFTER: every read is to_jsonb(s) -> 'moved_in_until' (null when absent) and the write checks the column first.
-- LOOKED AT: grep moved_in_until lib/ migrations/ on origin/develop: nothing of this name.
-- OWNER: lib/books-movein-floor.js noteThrough (the only writer, GREATEST) · lib/books-start.js liveFloorDay (the one reader).
-- ROLL BACK: ALTER TABLE books_setting DROP COLUMN IF EXISTS moved_in_until; then RESTART the api (schema.hasColumn keeps a found column).
-- CHECK: SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'books_setting' AND column_name = 'moved_in_until') AS ok;
ALTER TABLE books_setting ADD COLUMN IF NOT EXISTS moved_in_until timestamptz NULL;
