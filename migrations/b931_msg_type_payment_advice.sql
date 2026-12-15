-- b931_msg_type_payment_advice.sql — a thread message may be a PAYMENT ADVICE (TS-4, Athi 5 Dec 2026): a read-only line "<name> marked this paid on <date>", the fact and the date, never the amount.
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor) after SIT has run it. Safe to repeat: the constraint is dropped IF EXISTS and added again with the wider list; no row is changed
--    (every existing row holds one of the eight old kinds). RLS: unchanged, chit_messages keeps its policies. Before it runs the Mark-paid press still works: lib/chit-paid.adviceLine
--    catches the CHECK refusal inside a savepoint, logs it, and the thread simply has no line (the payment and the hidden payment_marked marker are untouched).
-- NUMBER: b931 was taken by this lane without a reserved range (none was given); the coordinator renumbers if another round holds it.
ALTER TABLE chit_messages DROP CONSTRAINT IF EXISTS chk_chit_messages_msg_type;
ALTER TABLE chit_messages ADD CONSTRAINT chk_chit_messages_msg_type
  CHECK (msg_type::text IN ('info', 'query', 'action', 'risk', 'assumption', 'issue', 'dependency', 'decision', 'payment_advice'));
