-- b927_crm_activity_backfill.sql — customers billed in the books only get their CRM activity (boundary walk 2026-12-04, BW-01/02/07).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat: it only RAISES txn_count / last_txn_at (GREATEST), never lowers, never inserts a row.
--    The api is correct BEFORE and AFTER: from this change on, every books posting moves the two columns itself (lib/crm.touchFromItems); this file only brings the OLD books-only history level.
-- NUMBER. api develop ends at b925; b926 is taken by api #1676 (bank-fee backfill) → b927 (checked 4 Dec 2026). Check the open PRs for a reserved b927 and rename before landing.
-- WHAT IT DOES. For each customer_list row: txn_count = max(its count, the number of bill documents the books hold for that party: party_item receivable, ref_kind 'bill', kind not opening_balance,
--    amount > 0, not a reversal row); last_txn_at = max(its value, the latest receivable document date). A bill a chit made is already in txn_count, so GREATEST never counts it twice.
-- OWNER: lib/crm.js touchFromItems (the live writer) · tests/crm-books-activity.test.cjs.
-- ROLL BACK: not needed (a count is derived data); a wrong run is repaired by running it again after the fix.
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'no billed customer left at zero' AS what, NOT EXISTS (SELECT 1 FROM customer_list c WHERE COALESCE(c.txn_count, 0) = 0 AND EXISTS (SELECT 1 FROM party_item p WHERE p.entity_id = c.owner_entity_id AND p.party_id = c.customer_identity_id AND p.side = 'receivable' AND p.ref_kind = 'bill' AND COALESCE(p.kind, '') <> 'opening_balance' AND p.amount_minor > 0 AND p.reverses IS NULL)) AS ok;

WITH bills AS (
  SELECT p.entity_id, p.party_id, COUNT(DISTINCT p.ref) AS n
    FROM party_item p
   WHERE p.side = 'receivable' AND p.ref_kind = 'bill' AND COALESCE(p.kind, '') <> 'opening_balance' AND p.amount_minor > 0 AND p.reverses IS NULL
   GROUP BY p.entity_id, p.party_id
), latest AS (
  SELECT p.entity_id, p.party_id, MAX(p.doc_date) AS d
    FROM party_item p
   WHERE p.side = 'receivable' AND p.reverses IS NULL AND p.doc_date IS NOT NULL
   GROUP BY p.entity_id, p.party_id
)
UPDATE customer_list c
   SET txn_count = GREATEST(COALESCE(c.txn_count, 0), COALESCE(b.n, 0)),
       last_txn_at = GREATEST(COALESCE(c.last_txn_at, '-infinity'::timestamptz), COALESCE(l.d::timestamptz, '-infinity'::timestamptz))
  FROM latest l
  LEFT JOIN bills b ON b.entity_id = l.entity_id AND b.party_id = l.party_id
 WHERE c.owner_entity_id = l.entity_id AND c.customer_identity_id = l.party_id
   AND (GREATEST(COALESCE(c.txn_count, 0), COALESCE(b.n, 0)) <> COALESCE(c.txn_count, 0)
        OR GREATEST(COALESCE(c.last_txn_at, '-infinity'::timestamptz), l.d::timestamptz) <> COALESCE(c.last_txn_at, '-infinity'::timestamptz));
