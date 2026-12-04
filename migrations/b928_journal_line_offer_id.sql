-- b928_journal_line_offer_id.sql — MK-C option 2 (Athi 4 Dec 2026: "yes to MK-C option 2 now, option 1 later", "yes to the offer_id column").
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first. Safe to repeat (IF NOT EXISTS). It touches no existing row and no amount.
--    The api is correct BEFORE and AFTER this file runs: schema.hasColumn('journal_line','offer_id') decides; before it runs lines are written as today and "Who came back" says by_offer_migrated:false, never a 500.
-- NUMBER. api develop ends at b927 (checked 4 Dec 2026) → b928. Check the open PRs for a reserved b928 and rename before landing if another round took it.
-- WHAT IT IS. journal_line.offer_id uuid NULL: the offer (definitions.definition_id of kind 'offer') a SALES line's discount came from — a TRACE TAG only. Posting stays NET (Dr cash 9000 / Cr sales 9000); the tag lets
--    the books say which offer a sale belonged to. Option 1 (a contra-revenue line, role sales_discounts 4095) is queued in PM/area-queue/books-tax.md and does not use this column for money.
-- LOOKED AT (DISCIPLINES 4a): journal_line (b392 added txn_currency · fx_rate_source · fx_rate_date the same way: nullable columns, hasColumn guard); books_insert_only() (an ADD COLUMN is not an UPDATE: the books stay insert-only).
-- OWNER: lib/books-store.js (the one writer of journal_line) · lib/offer-books.js (the one reader) · cb-db for the gate (DB-79).
-- ROLL BACK (nothing else reads it before the build ships): DROP INDEX IF EXISTS journal_line_offer_idx; ALTER TABLE journal_line DROP COLUMN IF EXISTS offer_id;
-- CHECK (read-only): SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'journal_line' AND column_name = 'offer_id') AS ok;
-- RLS: unchanged. journal_line is already ENABLE + FORCE with its entity policy; a new column is covered by the table's policy.

ALTER TABLE journal_line ADD COLUMN IF NOT EXISTS offer_id uuid NULL;
COMMENT ON COLUMN journal_line.offer_id IS 'MK-C: the offer (definition id) a sales line''s discount came from; a trace tag only, no amount; null on every line written before b928 and on every line of a sale with no offer';
CREATE INDEX IF NOT EXISTS journal_line_offer_idx ON journal_line (entity_id, offer_id) WHERE offer_id IS NOT NULL;
