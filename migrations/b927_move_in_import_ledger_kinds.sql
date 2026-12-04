-- b927_move_in_import_ledger_kinds.sql — the two history kinds of the move-in (general_ledger, proof_trial_balance) may be kept in move_in_import (REQ-MOVE-IN-QB-XERO-HISTORY-2026-12-04, slice 1).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor) after SIT has run it. Safe to repeat: the constraint is dropped IF EXISTS and added again with the wider list; no row is changed
--    (every existing row has one of the five old kinds, so the new check holds for all of them). Before it runs the importer still works: lib/move-in-proof.store() answers
--    { stored: false } for a history kind and the reply says so in words.
-- WHY. b765 limited `kind` to the five original files; a history import or a proof of their trial balance would be refused by the CHECK (23514).
ALTER TABLE move_in_import DROP CONSTRAINT IF EXISTS move_in_import_kind_check;
ALTER TABLE move_in_import ADD CONSTRAINT move_in_import_kind_check
  CHECK (kind IN ('accounts', 'contacts', 'items', 'trial_balance', 'open_bills', 'general_ledger', 'proof_trial_balance'));
