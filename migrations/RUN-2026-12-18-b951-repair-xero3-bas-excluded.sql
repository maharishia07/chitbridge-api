-- RUN-2026-12-18-b951-repair-xero3-bas-excluded.sql — for Athi ONLY, AFTER b951, SIT first. Production SQL is Athi's; nothing here has been run on production.
-- RUN AS postgres (the Supabase SQL editor). Under the app role cb_app, row-level security would hide the rows and the UPDATE would change 0 rows: the DO block below then raises and nothing is kept.
-- WHAT. Books moved in BEFORE the BAS-excluded fix have the source's "BAS Excluded" on no ledger, so the G1 and 1A readers still treat its lines as a sale. A chart re-upload does NOT repair it (the accounts are "Already moved in" and skipped). This sets the flag by the source code the ledger kept (ledger_account.source_code, b302).
-- WHO. One shop at a time: replace the <shop entity id> in every place, the source code list (the accounts whose chart "Tax Code" was BAS Excluded AND that are income accounts: the G1 reader only looks at income ledgers) and `expected` (the number of rows the CHECK below listed). xero3: source code 220 (Fuel Tax Credit, our 4201), expected 1.
-- FIND THE SHOP (read-only): SELECT entity_id, enabled_at FROM books_setting ORDER BY updated_at DESC;
-- CHECK FIRST (read-only; run it, count the rows, put the count in `expected`): SELECT code, name, nature, source_code, source_tax_code FROM ledger_account WHERE entity_id = '<shop entity id>' AND nature = 'income' AND source_code IN ('220') AND source_tax_code IS NULL;
-- THE STEPS BELOW: count before, UPDATE inside a DO block that RAISES (the whole transaction then rolls back) when the number of rows changed is not `expected`, then count and list what is flagged. Run the file as one script.
BEGIN;
SELECT count(*) AS flagged_before FROM ledger_account WHERE entity_id = '<shop entity id>' AND source_tax_code IS NOT NULL;
DO $repair$
DECLARE
  expected integer := 1;   -- the count the CHECK listed
  changed integer;
BEGIN
  UPDATE ledger_account SET source_tax_code = 'not_reported'
   WHERE entity_id = '<shop entity id>' AND nature = 'income' AND source_code IN ('220') AND source_tax_code IS NULL;
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed <> expected THEN
    RAISE EXCEPTION 'b951 repair: % row(s) changed, expected % - nothing kept (run as postgres; check the entity id and the source codes)', changed, expected;
  END IF;
END
$repair$;
SELECT count(*) AS flagged_after FROM ledger_account WHERE entity_id = '<shop entity id>' AND source_tax_code IS NOT NULL;
SELECT code, name, source_code, source_tax_code FROM ledger_account WHERE entity_id = '<shop entity id>' AND source_tax_code IS NOT NULL ORDER BY code;
COMMIT;
