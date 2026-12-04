-- b926_au_bank_account_fees_backfill.sql — the AU "Bank account fees" ledger (6095) in the chart of every Australian shop already seeded (bank-fee split, 3 Dec 2026, PR-A).
--
-- ⚠️ NOT RUN anywhere · Athi runs it (Supabase SQL editor, AS postgres: RLS does not apply to the owner, so one run sees every shop) after SIT has run it, and ONLY after the engines pack row
--    (role bank_account_fees, code 6095, since_version) has landed and the api adopted it. Safe to repeat: bare ON CONFLICT DO NOTHING (both unique indexes: (entity_id, code) and (entity_id, role));
--    a second run inserts 0 rows. Adds rows only; nothing is updated or deleted. Same shape as b850.
--
-- WHY. A posted shop's chart is stored per shop (ledger_account) and cb_app cannot delete or reseed it (b272), so a ledger a newer pack adds is not there until a row is inserted. The api inserts it for
--    a shop that is restamped to the adding version (lib/books-store-pack.addChartAdditions, run by books-pack-pin.restamp) and for every NEW shop (enable); a shop that is never restamped needs THIS file.
-- THE ROW. role bank_account_fees · code 6095 · name 'Bank account fees' · nature expense · parent: the same parent as the shop's 6090 row. tally_group / sch3_line / saft_grouping / pack_version are
--    COPIED from the shop's own 6090 row (same group and statement line), never typed. Group, code and name are cb-country's call: if the pack row differs, this file is replaced BEFORE it is run.
-- pack_version: a row written by THIS file carries the shop's own 6090 stamp; a row the api writes on restamp carries the version that added it (since_version). Both are labels of the same ledger; no figure reads them.
-- 6090 IS NOT TOUCHED: its name, its postings and every lodged period stay exactly as they are.
-- A SHOP THAT USES CODE 6095 ITSELF, or holds the role on another code: ON CONFLICT DO NOTHING skips it (a partial shop); the CHECK below counts it.
-- ROLL BACK (only rows no entry or balance uses; the FKs refuse the rest):
--    DELETE FROM ledger_account a WHERE a.role = 'bank_account_fees'
--      AND NOT EXISTS (SELECT 1 FROM journal_line l WHERE l.account_id = a.account_id) AND NOT EXISTS (SELECT 1 FROM account_balance b WHERE b.account_id = a.account_id);
-- CHECK (read-only): SELECT count(*) AS au_shops_missing_bank_account_fees FROM ledger_account g WHERE g.code = '6090' AND upper(g.pack_code) = 'AU'
--      AND NOT EXISTS (SELECT 1 FROM ledger_account x WHERE x.entity_id = g.entity_id AND x.role = 'bank_account_fees');   Expect 0 after the run (a partial shop counts here).
-- RLS: unchanged. ledger_account stays ENABLED + FORCED with its entity policy; each row carries its own shop's entity_id.

DO $$
DECLARE shops integer;
BEGIN
  SELECT count(*) INTO shops FROM ledger_account g WHERE g.code = '6090' AND upper(g.pack_code) = 'AU';
  IF shops = 0 THEN
    RAISE NOTICE 'b926: no Australian shop chart here (fresh database): 0 rows inserted, expected.';
  END IF;
END $$;

INSERT INTO ledger_account (entity_id, code, name, parent_id, is_group, nature, role, pack_code, pack_version, tally_group, sch3_line, saft_grouping, active)
SELECT g.entity_id, '6095', 'Bank account fees', g.parent_id, false, g.nature, 'bank_account_fees', g.pack_code, g.pack_version, g.tally_group, g.sch3_line, g.saft_grouping, true
  FROM ledger_account g
 WHERE g.code = '6090' AND upper(g.pack_code) = 'AU'
ON CONFLICT DO NOTHING;
