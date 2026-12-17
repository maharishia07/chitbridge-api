-- RUN-2026-12-16-0-movein-until.sql — MOVEIN-GAP-1: correct shops ALREADY moved in. ATHI RUNS THIS on prod AFTER b939_books_setting_moved_in_until.sql; the lane never runs it.
-- For every shop whose start was lowered by a move-in (live_from set): moved_in_until = the shop-day AFTER the latest "journals up to and including" it gave (move_in_import.as_at, kind general_ledger).
-- Idempotent (GREATEST, only ever later). A shop with no general-ledger import row keeps its floor. Zone: identities.timezone, else UTC.
-- PREVIEW FIRST: run the SELECT, read each entity's old and new floor, then the UPDATE.
SELECT s.entity_id, s.live_from, m.last_as_at, ((m.last_as_at + 1)::timestamp AT TIME ZONE COALESCE(i.timezone, 'UTC')) AS new_moved_in_until
  FROM books_setting s
  JOIN (SELECT entity_id, max(as_at) AS last_as_at FROM move_in_import WHERE kind = 'general_ledger' GROUP BY entity_id) m ON m.entity_id = s.entity_id
  LEFT JOIN identities i ON i.identity_id = s.entity_id
 WHERE s.live_from IS NOT NULL;

UPDATE books_setting s
   SET moved_in_until = GREATEST(COALESCE(s.moved_in_until, 'epoch'::timestamptz), ((m.last_as_at + 1)::timestamp AT TIME ZONE COALESCE(i.timezone, 'UTC')))
  FROM (SELECT entity_id, max(as_at) AS last_as_at FROM move_in_import WHERE kind = 'general_ledger' GROUP BY entity_id) m
  LEFT JOIN identities i ON i.identity_id = m.entity_id
 WHERE s.entity_id = m.entity_id AND s.live_from IS NOT NULL;
-- CHECK: SELECT entity_id, live_from, moved_in_until FROM books_setting WHERE live_from IS NOT NULL;
