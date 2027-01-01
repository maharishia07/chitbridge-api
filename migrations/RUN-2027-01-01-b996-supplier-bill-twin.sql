-- RUN-2027-01-01-b996-supplier-bill-twin.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. The same SQL as b996_supplier_bill_twin.sql (cb-db read it, GO).
-- b996_supplier_bill_twin.sql — two supplier bills under one number stay two rows, marked -01 and -02 (Athi, 30 Dec 2026; lane dupbill-0101).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), a test box's own database first. Safe to repeat. It changes no existing row.
--    The api is correct BEFORE and AFTER this file runs: with no table, a second bill under one number is booked exactly as today.
-- NUMBER. b996 (the next above every branch on 1 Jan 2027).
-- WHAT. supplier_bill_twin: one row per marked bill: the supplier, the number as compared (no spaces, case or punctuation), the bill's books reference, its ordinal, and the number as printed.
--       No money is kept here. Rows are added by the save of the second bill and never changed or deleted.
-- PRIVACY. RLS by business, enabled and forced. RETENTION: goes with the business (cascade).
-- OWNER: lib/books-bill-twins.js · cb-accounting, cb-db for the gate (DB-79).
-- ROLL BACK, then restart the api: DROP TABLE IF EXISTS supplier_bill_twin, supplier_bill_twin_real;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'RLS enabled and forced' AS what, relrowsecurity AND relforcerowsecurity AS ok FROM pg_class WHERE oid = 'public.supplier_bill_twin'::regclass
--    UNION ALL SELECT 'cb_app may read and add, never change or delete', has_table_privilege('cb_app', 'supplier_bill_twin', 'SELECT') AND has_table_privilege('cb_app', 'supplier_bill_twin', 'INSERT') AND NOT has_table_privilege('cb_app', 'supplier_bill_twin', 'UPDATE') AND NOT has_table_privilege('cb_app', 'supplier_bill_twin', 'DELETE')
--    UNION ALL SELECT 'backup reads', has_table_privilege('cb_backup', 'supplier_bill_twin', 'SELECT');

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS supplier_bill_twin (
  entity_id     uuid        NOT NULL,
  party_id      uuid        NOT NULL,
  number_key    text        NOT NULL CHECK (char_length(number_key) BETWEEN 1 AND 200),
  ref           text        NOT NULL CHECK (char_length(ref) BETWEEN 1 AND 300),           -- party_item.ref of this bill
  ordinal       integer     NOT NULL CHECK (ordinal > 0),
  printed       text        NOT NULL CHECK (char_length(printed) BETWEEN 1 AND 200),       -- the number as on the paper, never with -01
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT supplier_bill_twin_pkey PRIMARY KEY (entity_id, party_id, number_key, ordinal)
);
CREATE UNIQUE INDEX IF NOT EXISTS supplier_bill_twin_ref ON supplier_bill_twin (entity_id, party_id, ref);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'supplier_bill_twin_entity_fkey' AND conrelid = 'public.supplier_bill_twin'::regclass) THEN
    ALTER TABLE public.supplier_bill_twin ADD CONSTRAINT supplier_bill_twin_entity_fkey FOREIGN KEY (entity_id) REFERENCES public.identities (identity_id) ON DELETE CASCADE;
  END IF;
END $$;

ALTER TABLE supplier_bill_twin ENABLE ROW LEVEL SECURITY;  ALTER TABLE supplier_bill_twin FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rls_entity ON supplier_bill_twin;
CREATE POLICY rls_entity ON supplier_bill_twin FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);

REVOKE ALL ON supplier_bill_twin FROM PUBLIC;
REVOKE ALL ON supplier_bill_twin FROM cb_app;
REVOKE ALL ON supplier_bill_twin FROM cb_backup;
GRANT SELECT, INSERT ON supplier_bill_twin TO cb_app;
REVOKE UPDATE, DELETE, TRUNCATE ON supplier_bill_twin FROM cb_app;   -- insert-only (DB-86): said beside its grant
GRANT SELECT ON supplier_bill_twin TO cb_backup;

-- the answer "both are real": the bills of one number up to upto_ordinal are no longer said to seem duplicated. A later bill under the number is asked again.
CREATE TABLE IF NOT EXISTS supplier_bill_twin_real (
  entity_id     uuid        NOT NULL,
  party_id      uuid        NOT NULL,
  number_key    text        NOT NULL CHECK (char_length(number_key) BETWEEN 1 AND 200),
  upto_ordinal  integer     NOT NULL CHECK (upto_ordinal > 0),
  reason        text        CHECK (char_length(reason) <= 300),                            -- why, when a paper is lost
  said_by       uuid,
  said_name     text        CHECK (char_length(said_name) <= 200),
  said_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT supplier_bill_twin_real_pkey PRIMARY KEY (entity_id, party_id, number_key, upto_ordinal)
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'supplier_bill_twin_real_entity_fkey' AND conrelid = 'public.supplier_bill_twin_real'::regclass) THEN
    ALTER TABLE public.supplier_bill_twin_real ADD CONSTRAINT supplier_bill_twin_real_entity_fkey FOREIGN KEY (entity_id) REFERENCES public.identities (identity_id) ON DELETE CASCADE;
  END IF;
END $$;
ALTER TABLE supplier_bill_twin_real ENABLE ROW LEVEL SECURITY;  ALTER TABLE supplier_bill_twin_real FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rls_entity ON supplier_bill_twin_real;
CREATE POLICY rls_entity ON supplier_bill_twin_real FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON supplier_bill_twin_real FROM PUBLIC;
REVOKE ALL ON supplier_bill_twin_real FROM cb_app;
REVOKE ALL ON supplier_bill_twin_real FROM cb_backup;
GRANT SELECT, INSERT ON supplier_bill_twin_real TO cb_app;
REVOKE UPDATE, DELETE, TRUNCATE ON supplier_bill_twin_real FROM cb_app;   -- insert-only (DB-86)
GRANT SELECT ON supplier_bill_twin_real TO cb_backup;

COMMIT;
