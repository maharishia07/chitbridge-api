-- RUN-2026-12-23-test-box-turn-reversed-firm-edges.sql — TEST BOXES ONLY (SIT). NEVER PRODUCTION. Data fix, no schema change; lane connect-dir-1223.
-- schema-lint: allow R8 a data fix with no b-number twin: it is run by hand on a SIT test database and is not part of the schema
--
-- WHAT. An 'agency' edge has the FIRM as parent. The 23 Dec rehearsal made some the other way round (the firm's own "Ask to connect" button); the shop then could not give access.
--       This turns each such edge round: parent <-> child. The firm test is lib/people firmSql VERBATIM (declares the firm vertical, OR holds a live grant AND has no own trade; ownTradeSql as on develop).
-- SAFE. Only edges whose child is a firm and whose parent is not. Skips edges with no requested_by (a legacy row: turning it would flip which side approves) and any edge whose turned pair already has an open agency edge (no duplicates).
--       Run the SELECT below first and read the rows; then the UPDATE. Safe to repeat (a turned edge no longer matches).
-- HARD GUARD: this file raises, and changes nothing, unless it runs on a known TEST database. To run it on a SIT box whose database has another name, add that name below (never a production name).
DO $$ BEGIN
  IF current_database() NOT IN ('cb_local', 'cb_s41', 'cb_test', 'cb_fresh', 'cb_tpl') THEN
    RAISE EXCEPTION 'RUN-2026-12-23-test-box-turn-reversed-firm-edges: % is not a known test database; nothing was changed', current_database();
  END IF;
END $$;
WITH firm AS (
  SELECT i.bridge_id FROM identities i WHERE i.identity_type = 'entity' AND (
    EXISTS (SELECT 1 FROM entity_governance dg JOIN constitution dc ON dc.constitution_key = dg.constitution_key AND dc.active = true WHERE dg.entity_id = i.identity_id AND dc.vertical = 'accounting-firm')
    OR (EXISTS (SELECT 1 FROM books_access_grant fg WHERE fg.grantee_entity = i.identity_id AND fg.revoked_at IS NULL)
        AND NOT (EXISTS (SELECT 1 FROM chit_header oh WHERE oh.entity_id = i.identity_id AND NOT (oh.business_json ? 'job')) OR EXISTS (SELECT 1 FROM books_payment ob WHERE ob.entity_id = i.identity_id))))
)
SELECT e.id, e.state, p.bridge_id AS parent_bridge, c.bridge_id AS child_bridge
  FROM cb_edge e JOIN cb_entity p ON p.id = e.parent_id JOIN cb_entity c ON c.id = e.child_id
 WHERE e.type = 'agency' AND e.state IN ('requested','active','suspended') AND e.requested_by IS NOT NULL
   AND c.bridge_id IN (SELECT bridge_id FROM firm) AND p.bridge_id NOT IN (SELECT bridge_id FROM firm);

WITH firm AS (
  SELECT i.bridge_id FROM identities i WHERE i.identity_type = 'entity' AND (
    EXISTS (SELECT 1 FROM entity_governance dg JOIN constitution dc ON dc.constitution_key = dg.constitution_key AND dc.active = true WHERE dg.entity_id = i.identity_id AND dc.vertical = 'accounting-firm')
    OR (EXISTS (SELECT 1 FROM books_access_grant fg WHERE fg.grantee_entity = i.identity_id AND fg.revoked_at IS NULL)
        AND NOT (EXISTS (SELECT 1 FROM chit_header oh WHERE oh.entity_id = i.identity_id AND NOT (oh.business_json ? 'job')) OR EXISTS (SELECT 1 FROM books_payment ob WHERE ob.entity_id = i.identity_id))))
)
UPDATE cb_edge e SET parent_id = e.child_id, child_id = e.parent_id
  FROM cb_entity p, cb_entity c
 WHERE p.id = e.parent_id AND c.id = e.child_id
   AND e.type = 'agency' AND e.state IN ('requested','active','suspended') AND e.requested_by IS NOT NULL
   AND c.bridge_id IN (SELECT bridge_id FROM firm) AND p.bridge_id NOT IN (SELECT bridge_id FROM firm)
   AND NOT EXISTS (SELECT 1 FROM cb_edge d WHERE d.parent_id = e.child_id AND d.child_id = e.parent_id AND d.type = 'agency' AND d.state IN ('requested','active','suspended'));
