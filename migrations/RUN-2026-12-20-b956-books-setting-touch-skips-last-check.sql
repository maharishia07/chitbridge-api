-- RUN-2026-12-20-b956-books-setting-touch-skips-last-check.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first, AFTER b925 and b955. Byte-for-byte b956_books_setting_touch_skips_last_check.sql after the DB-79 gate (cb-db, 20 Dec); if b956 changes, regen.
-- schema-lint: allow R8 byte-for-byte copy of b956_books_setting_touch_skips_last_check.sql: Athi runs ONE of the two on a database, never both

-- b956_books_setting_touch_skips_last_check.sql — the ledger's own nightly check no longer marks every client's stored health stale (speed lane practice-9s-1220, 20 Dec 2026).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first; lanes may run it on a SIT box's own test DB. Safe to repeat (DROP TRIGGER IF EXISTS first). Needs b925 and b955 first (it calls b955's books_touch_key()).
-- NUMBER. api develop ends at b955 (checked 20 Dec 2026; the only open api PR, #2024, holds no migration).
-- WHY (measured on sit-grund, 142 clients, 20 Dec 2026). lib/books-nightly.js runs every 6 h and writes books_setting.last_check for EVERY enabled shop. b925 stamps a client "touched" on ANY update of books_setting,
--    so one nightly pass made the whole firm list stale: the sweep then recomputed all of it on the api's single event loop (the biggest client, 41,015 entries, held the loop about 13 s: api CPU 100%, database idle,
--    a list read behind it answered in 9 s, one in 16.7 s as a 500). A last_check-only update changes no figure of the practice list: lib/books-practice.js reads country, fy_start_month, currency, enabled, enabled_at, live_from, terms, never last_check.
--    Proved on the box before this file: UPDATE books_setting SET last_check = last_check made a fresh client read stale.
-- WHAT IT DOES. The UPDATE stamp on books_setting becomes a row trigger that fires only when some column OTHER than last_check changed (to_jsonb(OLD) - 'last_check' differs from to_jsonb(NEW) - 'last_check'),
--    through the existing books_touch_key('entity_id') (b955, the entity_governance pattern). The INSERT stamp is not touched. A real settings change still stamps, so a stale row is still never served as fresh.
-- ROLL BACK: DROP TRIGGER books_touch_upd ON public.books_setting; CREATE TRIGGER books_touch_upd AFTER UPDATE ON public.books_setting REFERENCING NEW TABLE AS nt FOR EACH STATEMENT EXECUTE FUNCTION public.books_touch_new();
-- CHECKS to run after it (each must answer true):
--    SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.books_setting'::regclass AND tgname = 'books_touch_upd' AND pg_get_triggerdef(oid) LIKE '%last_check%');
--    SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.books_setting'::regclass AND tgname = 'books_touch_ins');

BEGIN;
SET LOCAL lock_timeout = '5s';
DO $do$
BEGIN
  IF to_regclass('public.books_setting') IS NOT NULL AND to_regprocedure('public.books_touch_key()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS books_touch_upd ON public.books_setting;
    CREATE TRIGGER books_touch_upd AFTER UPDATE ON public.books_setting FOR EACH ROW
      WHEN ((to_jsonb(OLD) - 'last_check') IS DISTINCT FROM (to_jsonb(NEW) - 'last_check'))
      EXECUTE FUNCTION public.books_touch_key('entity_id');
  END IF;
END $do$;
COMMIT;
