#!/usr/bin/env node
/**
 * tests/suspense-parks-fresh-db.test.cjs — lib/books-suspense.parksWithClears on a REAL Postgres (daylink-1225, 25 Dec 2026).
 * The Day book asks it for every page of 100 entries. It searched the whole shop for a clear once per entry, BEFORE asking whether the entry was a park:
 * the database cancelled it at 15 s on a freshly posted shop. HAND CASE: 40 entries, none in Suspense → no answer and the clear search never runs (0 loops in the plan).
 * Then park MJ/1 and MJ/2; MJ/1 cleared by a live entry, MJ/2 by a reversed one → only MJ/1.
 * Run: CB_FRESH_DB_URL=postgres://… node tests/suspense-parks-fresh-db.test.cjs   (no URL → skipped, exit 0; the fresh-db CI job sets it)
 */
'use strict';
const path = require('path'), crypto = require('crypto');
const URL = process.env.CB_FRESH_DB_URL || process.env.DATABASE_URL_FRESH;
if (!URL) { console.log('  - suspense-parks-fresh-db: CB_FRESH_DB_URL not set — skipped\n\n  0 checks'); process.exit(0); }
const { Pool } = require(path.join(__dirname, '..', 'node_modules', 'pg'));
const { parksWithClears } = require('../lib/books-suspense');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (why ? ' — ' + why : '')); } };
/** every node of an EXPLAIN plan */
const nodesOf = (node) => [node].concat(...(node.Plans || []).map(nodesOf));
(async () => {
  const pool = new Pool({ connectionString: URL, max: 1 });
  const db = await pool.connect();
  const plans = [];
  const handle = { query: async (sql, args) => { plans.push((await db.query('EXPLAIN (ANALYZE, FORMAT JSON) ' + sql, args)).rows[0]['QUERY PLAN'][0].Plan); return db.query(sql, args); } };
  try {
    await db.query('BEGIN');
    const entity = crypto.randomUUID();
    const account = async (code, nature, role) => (await db.query('INSERT INTO ledger_account (entity_id, code, name, nature, role) VALUES ($1, $2, $2, $3, $4) RETURNING account_id', [entity, code, nature, role])).rows[0].account_id;
    const bank = await account('1500', 'asset', 'bank'), suspense = await account('2900', 'liability', 'suspense');
    let number = 0;
    const entry = async (other, ref, reverses) => {
      const id = crypto.randomUUID(), no = 'MJ/' + (++number);
      await db.query("INSERT INTO journal_entry (entry_id, entity_id, entry_no, event_type, fiscal_year, period, posting_date, currency, total_minor, source_ref, reverses_entry_id) VALUES ($1, $2, $3, 'journal', '2026-27', 4, '2026-10-02', 'AUD', 100, $4, $5)", [id, entity, no, ref || null, reverses || null]);
      await db.query("INSERT INTO journal_line (entity_id, entry_id, line_no, account_id, currency, dr_minor, cr_minor) VALUES ($1, $2, 1, $3, 'AUD', 100, 0), ($1, $2, 2, $4, 'AUD', 0, 100)", [entity, id, bank, other]);
      return id;
    };
    const sales = await account('4000', 'income', 'sales');
    const parkOne = await entry(suspense), parkTwo = await entry(suspense), plain = [];
    for (let i = 0; i < 38; i++) plain.push(await entry(sales));

    const none = await parksWithClears(handle, entity, plain);
    ok('a page with no park answers nothing', none.size === 0, [...none].join(','));
    const searched = nodesOf(plans[0]).filter((node) => node.Alias === 'c' || node.Alias === 'cl');
    ok('and the clear search never runs for it', searched.length > 0 && searched.every((node) => node['Actual Loops'] === 0), JSON.stringify(searched.map((node) => [node.Alias, node['Actual Loops']])));

    await entry(suspense, 'manual:suspense-clear:MJ/1:t1');
    const undone = await entry(suspense, 'manual:suspense-clear:MJ/2:t1');
    await entry(suspense, 'manual:reverse:t1', undone);
    const held = await parksWithClears(handle, entity, [parkOne, parkTwo].concat(plain));
    ok('the park with a live clear is held; the one whose clear was reversed is not', held.size === 1 && held.has(parkOne), [...held].join(','));
  } catch (err) {
    fail++; console.log('  FAIL ' + err.message);
  } finally {
    try { await db.query('ROLLBACK'); } catch (_) { /* nothing open */ }
    db.release(); await pool.end();
  }
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
