-- RUN-2026-12-18-b951-repair-xero3-bas-excluded.sql — for Athi ONLY, AFTER b951, SIT first. Production SQL is Athi's; nothing here has been run.
-- WHAT. Books moved in BEFORE this fix have the source's "BAS Excluded" on no ledger, so the G1 reader still counts them. A chart re-upload does NOT repair it (the accounts are "Already moved in" and skipped). This sets the flag by the source code the ledger kept (ledger_account.source_code, b302).
-- WHO. One shop at a time: replace the entity id and the list of source codes with the accounts whose chart "Tax Code" was BAS Excluded AND that are income accounts (an income-nature ledger is the only kind the G1 reader looks at). xero3: source code 220 (Fuel Tax Credit, ours 4201 and 4202).
-- FIND THE SHOP (read-only): SELECT entity_id, enabled_at FROM books_setting ORDER BY updated_at DESC;  (or by the shop's sign-in handle through the entity table)
-- CHECK FIRST (read-only): SELECT code, name, nature, source_code FROM ledger_account WHERE entity_id = '<shop entity id>' AND source_code IN ('220');
BEGIN;
UPDATE ledger_account SET source_tax_code = 'not_reported'
 WHERE entity_id = '<shop entity id>' AND nature = 'income' AND source_code IN ('220') AND source_tax_code IS NULL;
-- expect: the same count the CHECK above listed (1 row for xero3 220; 4202 only if it carries source code 220 too). If the count differs, ROLLBACK instead of COMMIT.
COMMIT;
