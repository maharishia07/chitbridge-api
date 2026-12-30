-- RUN-2026-12-31-b995-followup-promise-touch.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first, AFTER b955 and b970. The same SQL as b995_followup_promise_touch.sql (cb-db reads it first, DB-79).
-- b995_followup_promise_touch.sql — a payment promise marks the stored client health stale (FIN-251).
--
-- ⚠️ NOT RUN anywhere. cb-db reads it first (gate DB-79). Test boxes only; production is Athi's (Supabase SQL editor, AS postgres).
-- WHY. The firm's client list serves a stored row until a books write stamps the client (b925 + b955). A promise (party_followup.promise_*, b970) is counted in the cash view but no trigger stamped it,
--      so the firm kept "cash short in 5 days" after the shop had taken a promise that covers it, until the daily recompute (20 h).
-- WHAT. Three row triggers on party_followup calling the SAME stamp as the other books tables that name their client in another column: public.books_touch_key('owner_entity_id') (b955).
--      Only a row that carries a promise stamps: taken (INSERT), changed or ended (UPDATE of the promise or of done_at), removed (DELETE). A reminder with no promise stamps nothing. No new function.
-- ORDER. After b955 and b970; where either has not run it does nothing (run it again after them). No api change goes with it.
-- LOOKED AT (DISCIPLINES 4a): b955 books_touch_key (SECURITY DEFINER, EXECUTE revoked from PUBLIC: a trigger needs none), client_books_touch (own-entity RLS; the definer writes it), b970 columns.
-- RE-RUN is safe. LOCK. lock_timeout 5s. No backfill: a stored row that missed an older promise is recomputed by the daily floor within 20 h.
-- ROLL BACK: BEGIN; SET LOCAL lock_timeout = '5s'; DROP TRIGGER IF EXISTS books_touch_ins ON public.party_followup; DROP TRIGGER IF EXISTS books_touch_upd ON public.party_followup; DROP TRIGGER IF EXISTS books_touch_del ON public.party_followup; COMMIT;
-- CHECK (read-only, must read ok = true):
--    SELECT 'three promise stamps' AS what, count(*) = 3 AS ok FROM pg_trigger WHERE tgrelid = 'public.party_followup'::regclass AND tgname LIKE 'books_touch_%' AND NOT tgisinternal;
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $do$
BEGIN
  IF to_regprocedure('public.books_touch_key()') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'party_followup' AND column_name = 'promise_minor') THEN
    DROP TRIGGER IF EXISTS books_touch_ins ON public.party_followup;
    CREATE TRIGGER books_touch_ins AFTER INSERT ON public.party_followup FOR EACH ROW WHEN (NEW.promise_minor IS NOT NULL) EXECUTE FUNCTION public.books_touch_key('owner_entity_id');
    DROP TRIGGER IF EXISTS books_touch_upd ON public.party_followup;
    CREATE TRIGGER books_touch_upd AFTER UPDATE ON public.party_followup FOR EACH ROW
      WHEN ((OLD.promise_minor IS NOT NULL OR NEW.promise_minor IS NOT NULL)
            AND (OLD.done_at, OLD.promise_minor, OLD.promise_currency, OLD.promise_day, OLD.party_id) IS DISTINCT FROM (NEW.done_at, NEW.promise_minor, NEW.promise_currency, NEW.promise_day, NEW.party_id))
      EXECUTE FUNCTION public.books_touch_key('owner_entity_id');
    DROP TRIGGER IF EXISTS books_touch_del ON public.party_followup;
    CREATE TRIGGER books_touch_del AFTER DELETE ON public.party_followup FOR EACH ROW WHEN (OLD.promise_minor IS NOT NULL) EXECUTE FUNCTION public.books_touch_key('owner_entity_id');
  END IF;
END $do$;
COMMIT;
