-- RUN-2026-12-23-test-box-turn-reversed-firm-edges.sql — TEST BOXES ONLY (SIT). NEVER PRODUCTION. Data fix, no schema change; lane connect-dir-1223.
-- schema-lint: allow R8 a data fix with no b-number twin: it is run by hand on a SIT test database and is not part of the schema
--
-- WHAT. An 'agency' edge has the FIRM as parent. The 23 Dec rehearsal made some the other way round (the firm's own "Ask to connect" button); the shop then could not give access.
--       This turns each such edge round: parent <-> child. The firm test is the one in lib/people firmSql, read here as: the business declares the accounting-firm vertical, or holds a live books grant.
-- SAFE. Only edges whose child is a firm and whose parent is not. Skips edges with no requested_by (a legacy row: turning it would flip which side approves) and any edge whose turned pair already has an open agency edge (no duplicates).
--       Run the SELECT below first and read the rows; then the UPDATE. Safe to repeat (a turned edge no longer matches).
WITH firm AS (
  SELECT i.bridge_id FROM identities i WHERE i.identity_type = 'entity' AND (
    EXISTS (SELECT 1 FROM entity_governance g JOIN constitution c ON c.constitution_key = g.constitution_key AND c.active = true WHERE g.entity_id = i.identity_id AND c.vertical = 'accounting-firm')
    OR EXISTS (SELECT 1 FROM books_access_grant bg WHERE bg.grantee_entity = i.identity_id AND bg.revoked_at IS NULL))
)
SELECT e.id, e.state, p.bridge_id AS parent_bridge, c.bridge_id AS child_bridge
  FROM cb_edge e JOIN cb_entity p ON p.id = e.parent_id JOIN cb_entity c ON c.id = e.child_id
 WHERE e.type = 'agency' AND e.state IN ('requested','active','suspended') AND e.requested_by IS NOT NULL
   AND c.bridge_id IN (SELECT bridge_id FROM firm) AND p.bridge_id NOT IN (SELECT bridge_id FROM firm);

WITH firm AS (
  SELECT i.bridge_id FROM identities i WHERE i.identity_type = 'entity' AND (
    EXISTS (SELECT 1 FROM entity_governance g JOIN constitution c ON c.constitution_key = g.constitution_key AND c.active = true WHERE g.entity_id = i.identity_id AND c.vertical = 'accounting-firm')
    OR EXISTS (SELECT 1 FROM books_access_grant bg WHERE bg.grantee_entity = i.identity_id AND bg.revoked_at IS NULL))
)
UPDATE cb_edge e SET parent_id = e.child_id, child_id = e.parent_id
  FROM cb_entity p, cb_entity c
 WHERE p.id = e.parent_id AND c.id = e.child_id
   AND e.type = 'agency' AND e.state IN ('requested','active','suspended') AND e.requested_by IS NOT NULL
   AND c.bridge_id IN (SELECT bridge_id FROM firm) AND p.bridge_id NOT IN (SELECT bridge_id FROM firm)
   AND NOT EXISTS (SELECT 1 FROM cb_edge d WHERE d.parent_id = e.child_id AND d.child_id = e.parent_id AND d.type = 'agency' AND d.state IN ('requested','active','suspended'));
