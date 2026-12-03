-- b923_fixed_asset_dep_method.sql — REQ-DEPRECIATION-METHOD rule 13 (2 Dec 2026, api db/fixed-asset-dep-method-1202): the depreciation method a PERSON chose for one asset.
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first; gate DB-79 (cb-db). Safe to repeat (ADD COLUMN IF NOT EXISTS). One nullable column; no row is rewritten.
-- The api is correct BEFORE and AFTER this file runs: the reader of dep_method sits behind schema.hasColumn (cb-accounting's separate PR); before it an asset reads as "method not chosen".
-- LOOKED AT (DISCIPLINES 4a): fixed_asset has no method column (baseline 000:3585; b280, b891); the shop-level field is shop.depreciation_method and stays the shop default, not this.
-- WHAT IT DOES.
--    fixed_asset.dep_method  text NULL: the country-pack code of the method chosen for THIS asset (e.g. prime_cost, diminishing_value, slm, wdv).
--    NULL = not chosen: never back-filled, never defaulted, read as "not chosen" in every year. No SQL CHECK on purpose: the engine validates the value against the country pack's list, so a new method is a pack change, not a migration.
-- OWNER: lib/books-assets.js (cb-accounting's PR). FIELDS.md row added in the same PR.
-- ROLL BACK: ALTER TABLE fixed_asset DROP COLUMN IF EXISTS dep_method;
-- CHECK (read-only, all-true block; every row must read ok = true):
--    SELECT 'dep_method exists' AS what, count(*) = 1 AS ok FROM information_schema.columns WHERE table_name = 'fixed_asset' AND column_name = 'dep_method'
--    UNION ALL SELECT 'no row back-filled', count(*) = 0 FROM fixed_asset WHERE dep_method IS NOT NULL;
-- RLS: unchanged (fixed_asset stays ENABLE + FORCE + rls_entity; table-level cb_app SELECT, INSERT, UPDATE already covers the new column; no column revoke exists on this table).

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE fixed_asset ADD COLUMN IF NOT EXISTS dep_method text;

COMMIT;
