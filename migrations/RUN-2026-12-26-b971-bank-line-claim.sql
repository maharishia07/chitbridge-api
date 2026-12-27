-- RUN-2026-12-26-b971-bank-line-claim.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte body of b971_bank_line_claim.sql; run ONE of the two on a database.
-- schema-lint: allow R8 byte-for-byte copy of b971_bank_line_claim.sql: Athi runs ONE of the two on a database, never both

-- b971_bank_line_claim.sql — one bank statement line, one holder, held by the database (FIN-207 slice 2; cashnote-1225, 26 Dec 2026).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (a box's own test DB only). Safe to repeat. It changes, reverses and deletes NO books entry.
--    The api is correct BEFORE and AFTER this file runs: with no table it behaves as slice 1 (lib/bank-source-ref's look). The look STAYS with the table.
--    PRODUCTION waits for a backup of the live database (none since 29 November). Run it AGAIN a minute after the new api is deployed: lines booked in between have no claim yet.
-- NUMBER. b971: next free (b970 is on develop; b973, b974 are other lanes').
-- WHAT IT IS. books_bank_line (entity_id, bank_line) is the primary key, so one line has one holder: the entry that booked it, or the bank sale (chit_id) or payment (payment_id) that holds it first.
--    Release: the trigger below, on a reversing entry. A sale cancelled with nothing posted is released by the api when the line is asked for again.
--    A line that posts two rows (a loan's principal and interest) has ONE claim; reversing the holder frees it while the sibling stays live, which the api's look still refuses.
--    Not claimed by any door yet: an accepted match on the Bank page, and a loan EMI, asset, GST payment, write-off, returned cheque or pay-staff entry that carries no bank reference in its source_ref.
-- NAME. bank_line is the posting's own reference, CBBankProject.refsOf in the web: 'bank:<hash of account, date, amount, bank reference else words>-<n>'.
--    Known limit: n is counted within the file read, so a file holding only the later of two equal lines can MISS one and book the other TWICE; a line without a bank
--    reference exported in two formats has two names. Matches accepted before slice 3 get no claim: they name the line another way, which SQL cannot turn into this one.
-- BACKFILL (below). The oldest live holder of each line gets the claim. A line booked twice already keeps BOTH entries;
--    the file ENDS with a list of those lines (empty = none). Reverse the LATER entry of each, then run this file again.
-- PRIVACY. A line reference ('bank:<file fingerprint>-<line>') and ids; no name, no amount. RETENTION: the shop's life; it goes with the shop (cascade). RLS by shop.
-- OWNER: lib/bank-line-claim.js · tests/bank-line-claim.realstack.cjs · cb-db for the gate (DB-79).
-- ROLL BACK, then restart the api at once (it remembers that the table is there):
--    BEGIN; DROP TRIGGER IF EXISTS books_bank_line_release ON journal_entry; DROP FUNCTION IF EXISTS public.books_bank_line_release(); DROP TABLE IF EXISTS books_bank_line; COMMIT;
-- CHECK (read-only, every row must read ok = true):
--    SELECT 'RLS enabled and forced' AS what, (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.books_bank_line'::regclass) AS ok
--    UNION ALL SELECT 'cb_app may look, claim and release, never edit', has_table_privilege('cb_app', 'books_bank_line', 'SELECT') AND has_table_privilege('cb_app', 'books_bank_line', 'INSERT') AND has_table_privilege('cb_app', 'books_bank_line', 'DELETE') AND NOT has_table_privilege('cb_app', 'books_bank_line', 'UPDATE')
--    UNION ALL SELECT 'release trigger', EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'books_bank_line_release' AND NOT tgisinternal);

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'b971: run this file as a role that bypasses row security (postgres in the Supabase editor): the backfill would find nothing';
  END IF;
END
$guard$;

CREATE TABLE IF NOT EXISTS books_bank_line (
  entity_id  uuid        NOT NULL,
  bank_line  text        NOT NULL CHECK (bank_line LIKE 'bank:%'),
  entry_id   uuid,
  payment_id uuid,
  chit_id    uuid,
  accepted   boolean     NOT NULL DEFAULT false, /* slice 3 (FIN-255): a claim made by accepting a match; only such a claim may Undo give back */
  made_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT books_bank_line_pkey PRIMARY KEY (entity_id, bank_line),
  CONSTRAINT books_bank_line_one_holder CHECK (num_nonnulls(entry_id, payment_id, chit_id) = 1),
  CONSTRAINT books_bank_line_accept_entry CHECK (NOT accepted OR entry_id IS NOT NULL)
);
ALTER TABLE books_bank_line DROP CONSTRAINT IF EXISTS books_bank_line_entity_fkey;
ALTER TABLE books_bank_line ADD CONSTRAINT books_bank_line_entity_fkey FOREIGN KEY (entity_id) REFERENCES identities (identity_id) ON DELETE CASCADE;

ALTER TABLE books_bank_line ENABLE ROW LEVEL SECURITY;  ALTER TABLE books_bank_line FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON books_bank_line;
CREATE POLICY own_rows ON books_bank_line FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
REVOKE ALL ON books_bank_line FROM PUBLIC;
REVOKE ALL ON books_bank_line FROM cb_app;
GRANT SELECT, INSERT, DELETE ON books_bank_line TO cb_app;
GRANT SELECT ON books_bank_line TO cb_backup;

CREATE OR REPLACE FUNCTION public.books_bank_line_release() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
BEGIN
  DELETE FROM books_bank_line b USING journal_entry o
   WHERE o.entity_id = NEW.entity_id AND o.entry_id = NEW.reverses_entry_id AND b.entity_id = NEW.entity_id
     AND (b.entry_id = o.entry_id OR o.source_ref = 'pay:' || b.payment_id::text OR o.source_ref = 'chit:' || b.chit_id::text);
  RETURN NULL;
END $f$;
DROP TRIGGER IF EXISTS books_bank_line_release ON journal_entry;
CREATE TRIGGER books_bank_line_release AFTER INSERT ON journal_entry FOR EACH ROW WHEN (NEW.reverses_entry_id IS NOT NULL) EXECUTE FUNCTION public.books_bank_line_release();

-- the backfill: no entry may be written between the read and the claims
LOCK TABLE journal_entry IN SHARE ROW EXCLUSIVE MODE;

DROP TABLE IF EXISTS _b971_holder; /* kept past COMMIT for the list at the end */
CREATE TEMP TABLE _b971_holder AS
WITH live AS (
  SELECT j.entity_id, j.entry_id, j.entry_no, j.posting_date, j.source_ref, j.created_at FROM journal_entry j
   WHERE j.reverses_entry_id IS NULL AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = j.entity_id AND r.reverses_entry_id = j.entry_id)
),
sale AS (
  SELECT h.entity_id, h.chit_id, h.created_at, h.business_json ->> 'bank_line' AS bank_line FROM chit_header h
   WHERE h.sender_entity_id = h.entity_id AND COALESCE(h.role, '') <> 'Draft' AND h.business_json ->> 'bank_line' LIKE 'bank:%'
     AND h.business_json -> 'till' ->> 'id' = 'BANK' AND COALESCE(h.business_json -> 'customer' ->> 'party_id', '') <> ''
)
/* an entry whose own reference names the line (manual, contra, loan, accrual, a typed event) */
SELECT l.entity_id, substring(l.source_ref from '^(?:manual|contra|loan|accrual|ev:[a-z_]+):(bank:.+)$') AS bank_line, l.entry_id, NULL::uuid AS payment_id, NULL::uuid AS chit_id, l.created_at, l.entry_no, l.posting_date
  FROM live l WHERE l.source_ref ~ '^(?:manual|contra|loan|accrual|ev:[a-z_]+):bank:.+$'
UNION ALL /* a payment's entry */
SELECT l.entity_id, p.client_ref, l.entry_id, NULL, NULL, l.created_at, l.entry_no, l.posting_date
  FROM live l JOIN books_payment p ON p.entity_id = l.entity_id AND l.source_ref = 'pay:' || p.payment_id::text WHERE p.client_ref LIKE 'bank:%'
UNION ALL /* an accepted proposal's entry */
SELECT l.entity_id, a.action_ref, l.entry_id, NULL, NULL, l.created_at, l.entry_no, l.posting_date
  FROM live l JOIN (SELECT DISTINCT store, action_id, action_ref FROM books_action_step WHERE action_ref LIKE 'bank:%') a ON a.store = l.entity_id AND l.source_ref = 'action:' || a.action_id::text
UNION ALL /* a payment with no entry at all */
SELECT p.entity_id, p.client_ref, NULL, p.payment_id, NULL, p.created_at, NULL, NULL
  FROM books_payment p WHERE p.client_ref LIKE 'bank:%' AND NOT EXISTS (SELECT 1 FROM journal_entry j WHERE j.entity_id = p.entity_id AND j.source_ref = 'pay:' || p.payment_id::text)
   AND NOT EXISTS (SELECT 1 FROM party_item i WHERE i.entity_id = p.entity_id AND i.payment_id = p.payment_id AND i.ref_kind = 'status' AND i.status = 'bounced') /* a cheque that bounced before clearing holds nothing */
UNION ALL /* a bank sale: held by the sale itself while it waits and after it is posted; not once its entry is reversed, nor cancelled with nothing posted */
SELECT s.entity_id, s.bank_line, NULL, NULL, s.chit_id, s.created_at, l.entry_no, l.posting_date
  FROM sale s LEFT JOIN live l ON l.entity_id = s.entity_id AND l.source_ref = 'chit:' || s.chit_id::text
 WHERE l.entry_id IS NOT NULL
    OR (NOT EXISTS (SELECT 1 FROM journal_entry j WHERE j.entity_id = s.entity_id AND j.source_ref = 'chit:' || s.chit_id::text)
        AND NOT EXISTS (SELECT 1 FROM chit_status c WHERE c.entity_id = s.entity_id AND c.chit_id = s.chit_id AND c.current_status IN ('cancelled', 'rejected')));

INSERT INTO books_bank_line (entity_id, bank_line, entry_id, payment_id, chit_id)
SELECT DISTINCT ON (h.entity_id, h.bank_line) h.entity_id, h.bank_line, h.entry_id, h.payment_id, h.chit_id
  FROM _b971_holder h JOIN identities i ON i.identity_id = h.entity_id
 ORDER BY h.entity_id, h.bank_line, h.created_at, h.entry_no
ON CONFLICT ON CONSTRAINT books_bank_line_pkey DO NOTHING;

DO $report$
DECLARE
  doubled record;
  claims bigint;
  lines bigint := 0;
BEGIN
  FOR doubled IN
    SELECT entity_id, bank_line, string_agg(COALESCE(entry_no, 'a sale or payment not in the books') || ' of ' || COALESCE(posting_date::text, '-'), ', ' ORDER BY created_at) AS held_by
      FROM _b971_holder GROUP BY entity_id, bank_line HAVING count(*) > 1
  LOOP
    lines := lines + 1;
    RAISE NOTICE 'b971 booked more than once: shop % line % : %', doubled.entity_id, doubled.bank_line, doubled.held_by;
  END LOOP;
  SELECT count(*) INTO claims FROM books_bank_line;
  RAISE NOTICE 'b971: % claims held, % lines booked more than once (nothing was changed or reversed)', claims, lines;
END
$report$;

COMMIT;

/* THE LIST A PERSON READS (read-only; the editor shows the last result, not the notices): lines booked more than once. No rows = none. */
SELECT entity_id AS shop, bank_line AS line,
       string_agg(COALESCE(entry_no, 'a sale or payment not in the books') || ' of ' || COALESCE(posting_date::text, '-'), ', ' ORDER BY created_at, entry_no) AS held_by_oldest_first,
       'reverse the LATER entry, then run b971 again' AS what_to_do
  FROM _b971_holder GROUP BY entity_id, bank_line HAVING count(*) > 1 ORDER BY entity_id, bank_line;
