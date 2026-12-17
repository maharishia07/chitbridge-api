-- RUN-2026-12-16-sales-group-parents.sql  (NOT in the migration chain: Athi runs it in the SQL editor, SIT first, then production; never run by an agent)
-- WHY (walk 16 Dec 2026, BIZ-new-1): a pack that used one key for a group AND a ledger (AU/AE/NZ/SG/MY/US/JP: sales, purchases, suspense; IN: capital, bank_od) seeded the ledger with NO parent and hung its siblings under the ledger,
--   so the Sales group could not be found (practice year on year, Day book sales and gross profit read by the group rule). The seeding is fixed (books-engines.groupCodeByKey); this repairs the chart of shops seeded before.
-- WHAT: re-parents a PACK ledger (pack_code = the shop country, code in the pack list) to its pack GROUP, ONLY when its parent is NULL or the old wrong ledger (a deliberate re-parent by the owner is left alone). Rows only; no journal, no balance.
--   The list is generated from the pack rows (old key map vs group-only map, every row whose parent differs), 8 packs.
-- SAFE: idempotent (a second run finds 0 rows); ledger_account is UPDATE-able by design (cb_app has UPDATE; no trigger). Run as the table owner (RLS bypass) so every shop is seen.
-- CHECK AFTER: SELECT code, parent_id FROM ledger_account WHERE code IN ('4000','4010','5000') ... each shop: 4000 has the parent whose code is G4000.
-- ROLLBACK: not needed for correctness; the old parents were NULL or the ledger 4000/5000/3000/2020/2900 named in each statement.
DO $$
DECLARE n int; total int := 0;
BEGIN
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G3000' AND g.is_group AND la.pack_code = 'IN' AND la.code IN ('G3200', '3000', '3100')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '3000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'IN', n, 'G3000';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G2020' AND g.is_group AND la.pack_code = 'IN' AND la.code IN ('2020')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '2020'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'IN', n, 'G2020';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G2900' AND g.is_group AND la.pack_code = 'IN' AND la.code IN ('2900')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '2900'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'IN', n, 'G2900';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G2900' AND g.is_group AND la.pack_code = 'AU' AND la.code IN ('2900')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '2900'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'AU', n, 'G2900';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G4000' AND g.is_group AND la.pack_code = 'AU' AND la.code IN ('4000', '4010', '4020', '4030', '4090')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '4000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'AU', n, 'G4000';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G5000' AND g.is_group AND la.pack_code = 'AU' AND la.code IN ('5000', '5090', '5050')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '5000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'AU', n, 'G5000';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G2900' AND g.is_group AND la.pack_code = 'AE' AND la.code IN ('2900')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '2900'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'AE', n, 'G2900';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G4000' AND g.is_group AND la.pack_code = 'AE' AND la.code IN ('4000', '4010', '4020', '4030', '4040', '4090')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '4000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'AE', n, 'G4000';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G5000' AND g.is_group AND la.pack_code = 'AE' AND la.code IN ('5000', '5010', '5090', '5050')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '5000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'AE', n, 'G5000';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G2900' AND g.is_group AND la.pack_code = 'SG' AND la.code IN ('2900')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '2900'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'SG', n, 'G2900';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G4000' AND g.is_group AND la.pack_code = 'SG' AND la.code IN ('4000', '4090')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '4000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'SG', n, 'G4000';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G5000' AND g.is_group AND la.pack_code = 'SG' AND la.code IN ('5000', '5090', '5050')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '5000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'SG', n, 'G5000';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G2900' AND g.is_group AND la.pack_code = 'MY' AND la.code IN ('2900')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '2900'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'MY', n, 'G2900';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G4000' AND g.is_group AND la.pack_code = 'MY' AND la.code IN ('4000', '4090')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '4000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'MY', n, 'G4000';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G5000' AND g.is_group AND la.pack_code = 'MY' AND la.code IN ('5000', '5090', '5050')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '5000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'MY', n, 'G5000';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G2900' AND g.is_group AND la.pack_code = 'US' AND la.code IN ('2900')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '2900'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'US', n, 'G2900';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G4000' AND g.is_group AND la.pack_code = 'US' AND la.code IN ('4000', '4090')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '4000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'US', n, 'G4000';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G5000' AND g.is_group AND la.pack_code = 'US' AND la.code IN ('5000', '5090', '5050')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '5000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'US', n, 'G5000';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G2900' AND g.is_group AND la.pack_code = 'JP' AND la.code IN ('2900')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '2900'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'JP', n, 'G2900';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G4000' AND g.is_group AND la.pack_code = 'JP' AND la.code IN ('4000', '4090')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '4000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'JP', n, 'G4000';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G5000' AND g.is_group AND la.pack_code = 'JP' AND la.code IN ('5000', '5090', '5050')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '5000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'JP', n, 'G5000';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G2900' AND g.is_group AND la.pack_code = 'NZ' AND la.code IN ('2900')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '2900'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'NZ', n, 'G2900';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G4000' AND g.is_group AND la.pack_code = 'NZ' AND la.code IN ('4000', '4010', '4030', '4040', '4090')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '4000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'NZ', n, 'G4000';
  UPDATE ledger_account la SET parent_id = g.account_id FROM ledger_account g
   WHERE g.entity_id = la.entity_id AND g.code = 'G5000' AND g.is_group AND la.pack_code = 'NZ' AND la.code IN ('5000', '5090', '5050')
     AND la.parent_id IS DISTINCT FROM g.account_id
     AND (la.parent_id IS NULL OR la.parent_id IN (SELECT o.account_id FROM ledger_account o WHERE o.entity_id = la.entity_id AND o.code = '5000'));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n; RAISE NOTICE '%: % row(s) re-parented under %', 'NZ', n, 'G5000';
  RAISE NOTICE 'total % row(s) re-parented', total;
END $$;
