-- NUMBER. api develop ends at b941; open branches hold b942-b946 (bank, firm-invite, tax code, access events) (17 Dec 2026) -> b947. Re-list the open branches' migrations/ trees before landing and rename if another round took it.
-- WHAT IT IS. move_in_import.kind may also be 'payment_links' (the report that says which invoice or bill each payment paid; REQ-MOVEIN-CUTOVER-CASH rev 5 section 10). Same widening as b930: the CHECK is dropped and added again with one more word; no row changes.
-- LOOKED AT (DISCIPLINES 4a): b930 (the last widening of this very CHECK); lib/move-in-proof.js store() (answers stored:false and says so while this has not run, so the import still works before it).
-- OWNER: lib/move-in-proof.js · cb-db for the gate (DB-79).
-- ROLL BACK: ALTER TABLE public.move_in_import DROP CONSTRAINT IF EXISTS move_in_import_kind_check; ALTER TABLE public.move_in_import ADD CONSTRAINT move_in_import_kind_check CHECK (kind IN ('accounts', 'contacts', 'items', 'trial_balance', 'open_bills', 'general_ledger', 'proof_trial_balance')); (only while no payment_links row exists)
-- CHECK (read-only): SELECT pg_get_constraintdef(oid) LIKE '%payment_links%' AS ok FROM pg_constraint WHERE conname = 'move_in_import_kind_check' AND conrelid = 'public.move_in_import'::regclass;
-- RLS: unchanged (a CHECK, no new table or column).

BEGIN;
SET LOCAL lock_timeout = '5s';   -- a busy table fails the run fast (nothing changes; run it again) instead of queueing the live site behind it
ALTER TABLE public.move_in_import DROP CONSTRAINT IF EXISTS move_in_import_kind_check;   -- idempotent re-run: no DO block (the runner cannot parse $$)
ALTER TABLE public.move_in_import ADD CONSTRAINT move_in_import_kind_check
  CHECK (kind IN ('accounts', 'contacts', 'items', 'trial_balance', 'open_bills', 'general_ledger', 'proof_trial_balance', 'payment_links'));
COMMIT;
