-- b893_journal_entry_by_role.sql — V2-03 (DECISIONS 3 Dec, item 4): every books entry names the PERSON who made it, with their role.
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first, AFTER b871. Safe to repeat (IF NOT EXISTS). One nullable column; no row is rewritten, NO BACKFILL (an old owner entry's
-- created_by names the company, so a backfill would stamp the company as the person: old rows read "person not recorded").
-- SQL FIRST: until this runs the writer cannot stamp the role, so V2-03 stays open on SIT/prod; the api is correct BEFORE and AFTER (it checks the column, as for by_firm).
-- NUMBER. b892 was the newest on origin/develop; rename before landing if another round took b893.
-- LOOKED AT (DISCIPLINES 4a): journal_entry already holds by_name / by_firm (b871); only the role is new. Insert-only trigger untouched (DDL, not an UPDATE).
-- WHAT IT DOES. journal_entry + by_role: 'adviser' | 'staff' | 'owner' | 'system', NULL for every row made before.
-- OWNER: lib/books-person.js stampColumns (the write) · lib/books-daybook.js postedByIn (the read).
-- ROLL BACK: ALTER TABLE journal_entry DROP COLUMN IF EXISTS by_role;
-- CHECK (read-only): SELECT 'by_role column' AS what, count(*) = 1 AS ok FROM information_schema.columns WHERE table_name = 'journal_entry' AND column_name = 'by_role';
-- RLS: no table is new and no policy changes (the entity policy covers the new column).

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE journal_entry ADD COLUMN IF NOT EXISTS by_role text CHECK (by_role IS NULL OR by_role IN ('adviser', 'staff', 'owner', 'system'));

COMMIT;
