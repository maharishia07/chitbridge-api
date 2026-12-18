-- RUN-2026-12-18-b950-party-item-reversal-index.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first, ON ITS OWN (no BEGIN/COMMIT: CONCURRENTLY). Byte-for-byte b950_party_item_reversal_index.sql after the DB-79 gate (18 Dec); if b950 changes, regenerate this file from it.
-- schema-lint: allow R8 byte-for-byte copy of b950_party_item_reversal_index.sql: Athi runs ONE of the two on a database, never both

-- b950_party_item_reversal_index.sql — an index for "was this allocation taken back?" (lane db-reversal-index-1218, 18 Dec 2026; found by cash-bas-links-1218, api #1927).
--
-- ⚠️ NOT RUN on production · Athi runs it (Supabase SQL editor, AS postgres), ON ITS OWN: CREATE INDEX CONCURRENTLY cannot run inside a transaction, so this file has no
--    BEGIN/COMMIT and must not be pasted together with another file (same as b770). SIT first (gate DB-79, cb-db). Touches no rows; writers are not blocked while it builds.
-- NUMBER. b949 is on #1921 (bank_rec_log rule), nothing else open names a migration (18 Dec 2026) -> b950. Re-list the open branches' migrations/ trees before landing.
-- WHY. lib/books-allocation-sql.js reversedSql() is EXISTS (SELECT 1 FROM party_item r WHERE r.entity_id = a.entity_id AND r.ref_kind = 'reversal' AND r.reverses_kind = 'allocation'
--    AND r.reverses = a.item_id::text), run once per allocation row by lib/books-cash-docs.js allocationRows (the cash-basis GST read) and by books-store paymentAllocations.
--    party_item has no index that starts (entity_id, reverses): the planner reads every row of the shop through party_item_ref_idx for each allocation, so the cost grows with
--    allocations x rows. On the xero3 book (22,760 allocations) one monthly return passed the 15 s statement timeout.
-- WHAT. One partial index: (entity_id, reverses) WHERE ref_kind = 'reversal'. Partial because a reversal row is rare next to bills and allocations (small index, cheap writes); column
--    order follows the predicate (entity_id equality, then reverses equality). The same index also answers openPayments' r.reverses = p.ref. No query text changes.
-- BEFORE THE MIGRATION RUNS everything is correct, only slow on a book with many allocations. IF NOT EXISTS makes a re-run a no-op. An interrupted CONCURRENTLY build can leave an INVALID index
--    (check below shows it): then DROP INDEX CONCURRENTLY party_item_reversal_idx; and run this again.
-- ROLL BACK: DROP INDEX CONCURRENTLY IF EXISTS party_item_reversal_idx;   (nothing reads the name; the api only gets slow again)
-- CHECK (read-only, must read ok = true): SELECT i.indisvalid AND i.indisready AS ok FROM pg_index i WHERE i.indexrelid = 'public.party_item_reversal_idx'::regclass;
-- RLS: unchanged (an index is not a policy; party_item keeps FORCE RLS, rls_entity and the insert-only trigger). Grants unchanged.

CREATE INDEX CONCURRENTLY IF NOT EXISTS party_item_reversal_idx
  ON public.party_item USING btree (entity_id, reverses) WHERE (ref_kind = 'reversal');
