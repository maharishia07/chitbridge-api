-- READ-ONLY (SELECT only). Run by Athi, per environment, on a read replica or in a read-only transaction: BEGIN READ ONLY; ... ROLLBACK;
-- api #2058 (Fable review 22 Dec 2026, finding 1): payments stored with an account_code that is NOT a cash or bank ledger of the shop.
-- Those that are cheques (mode cheque) not yet cleared are refused at clearing now; refunds already posted stay in the books and need an entry by the owner.
-- The test is the same as lib/cash-roles.isCashOrBankLedger: the ledger has role cash or bank, or is a role-less / cash-channel ledger in the same group as the ledger holding role cash or bank; never role suspense.
WITH acct AS (
  SELECT la.entity_id, la.code, la.name, la.role, la.parent_id, la.is_group
  FROM ledger_account la
), cashbank AS (
  SELECT entity_id, parent_id FROM ledger_account WHERE role IN ('cash', 'bank') AND parent_id IS NOT NULL
)
SELECT p.entity_id, p.mode, p.direction, a.code AS account_code, a.name AS account_name, a.role AS account_role, count(*) AS payments, sum(p.amount_minor) AS amount_minor, min(p.created_at)::date AS first_day, max(p.created_at)::date AS last_day
FROM books_payment p
JOIN acct a ON a.entity_id = p.entity_id AND a.code = p.account_code
WHERE p.account_code IS NOT NULL
  AND NOT (
    a.is_group IS NOT TRUE
    AND COALESCE(a.role, '') <> 'suspense'
    AND (a.role IN ('cash', 'bank', 'upi', 'card')
         OR (a.role IS NULL AND EXISTS (SELECT 1 FROM cashbank c WHERE c.entity_id = a.entity_id AND c.parent_id = a.parent_id)))
  )
GROUP BY p.entity_id, p.mode, p.direction, a.code, a.name, a.role
ORDER BY p.entity_id, payments DESC;
