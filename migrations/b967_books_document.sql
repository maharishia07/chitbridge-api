-- b967_books_document.sql — ACC-598: the paper of a keyed sale invoice, kept at the first save (the engine's finished business_json.invoice, its title and what was missing), so it prints later unchanged.
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres), SIT first (gate DB-79, cb-db). Safe to repeat. It adds one table and touches nothing else.
-- NUMBER. b967 (b966 is the highest on develop, 25 Dec 2026).
-- WHAT. books_document: one row per entry, written in the entry's own transaction by lib/books-paper.store. INSERT-ONLY: no UPDATE or DELETE grant, and the books' own trigger refuses both for every login.
--       Kept as long as the entry. `number` is for searching only and is not unique (a typed number may repeat).
-- BEFORE THE MIGRATION RUNS the api is correct: lib/books-paper.ready() reads the schema; nothing is kept and the save says kept: false.
-- OWNER: lib/books-paper.js (cb-accounting) · cb-db for the gate.
-- ROLL BACK: DROP TABLE books_document;  (only while empty: a kept paper is a record)
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS books_document (
  entity_id   uuid        NOT NULL,
  entry_id    uuid        NOT NULL,
  number      text,
  doc         jsonb       NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_id, entry_id));
CREATE INDEX IF NOT EXISTS books_document_number ON books_document (entity_id, number);

ALTER TABLE books_document ENABLE ROW LEVEL SECURITY;  ALTER TABLE books_document FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS own_rows ON books_document;
CREATE POLICY own_rows ON books_document FOR ALL
  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)
  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);
DROP TRIGGER IF EXISTS books_document_insert_only ON books_document;
CREATE TRIGGER books_document_insert_only BEFORE DELETE OR UPDATE ON books_document FOR EACH ROW EXECUTE FUNCTION public.books_insert_only();
REVOKE ALL ON books_document FROM PUBLIC;
GRANT SELECT, INSERT ON books_document TO cb_app;
REVOKE UPDATE, DELETE ON books_document FROM cb_app;
GRANT SELECT ON books_document TO cb_backup;

COMMIT;
