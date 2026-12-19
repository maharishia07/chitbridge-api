-- schema-lint: allow R8 byte-for-byte copy of b952_sim_tables_write_only.sql: Athi runs ONE of the two on a database, never both
-- RUN-2026-12-19-b952-sim-tables-write-only.sql — for Athi: paste into the Supabase SQL editor AS postgres, SIT first. Byte-for-byte b952_sim_tables_write_only.sql below this line.
-- b952_sim_tables_write_only.sql — SEC-75 P1 slice (lane rls-p1-1219, 19 Dec 2026): the public tour's visitor tables are write-only for the app role.
-- NUMBER. b952 follows b951 (19 Dec 2026: no open branch names b952). Re-list the open branches' migrations/ trees before landing and rename if another round took it.
-- WHAT IT IS. sim_leads (visitor name, e-mail, organisation) and sim_feedback (free text) have no shop key, so no row policy can fit them; RLS stays off (db/rls-baseline.json class platform-private).
--    cb_app holds SELECT, INSERT, UPDATE and DELETE on both (000 baseline ACL), so any injection or bug in any route could read every visitor's e-mail. The code only INSERTs
--    (routes/simulator.js:112 and :136). This file narrows the role to what the code does: INSERT, plus SELECT of the id column for INSERT ... RETURNING id.
-- LOOKED AT (DISCIPLINES 4a): git grep sim_leads / sim_feedback on origin/develop: only routes/simulator.js and its tests; cb_backup keeps its SELECT (this file does not touch it);
--    the sim_feedback.lead_id foreign key is checked by the table owner, not cb_app, so it needs no grant.
-- OWNER: routes/simulator.js · cb-db for the gate (DB-79). Production SQL is Athi's: SIT first.
-- ROLL BACK: GRANT SELECT, UPDATE, DELETE ON sim_leads, sim_feedback TO cb_app;
-- CHECK (read-only, expect ok = true on every row): SELECT 'sim_leads email not readable' AS what, NOT has_column_privilege('cb_app','sim_leads','email','SELECT') AS ok
--    UNION ALL SELECT 'sim_leads id readable', has_column_privilege('cb_app','sim_leads','id','SELECT')
--    UNION ALL SELECT 'sim_feedback not readable', NOT has_table_privilege('cb_app','sim_feedback','SELECT');
-- RLS: unchanged (off; no shop key). This is a grant change, not a policy. Idempotent: a REVOKE of a missing grant is a no-op; touches no rows.

BEGIN;
SET LOCAL lock_timeout = '5s';
REVOKE SELECT, UPDATE, DELETE ON sim_leads, sim_feedback FROM cb_app;
GRANT SELECT (id) ON sim_leads TO cb_app;
COMMIT;
