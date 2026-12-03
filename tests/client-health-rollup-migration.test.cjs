#!/usr/bin/env node
/** tests/client-health-rollup-migration.test.cjs — the b925 file's shape, read as text (offline; the SQL itself is proven by the S41 fresh-DB rebuild, never here).
 *  Guards: (1) every books table that carries an entity_id has a touch trigger or is on the reviewed exempt list, so a new books table cannot be forgotten (cb-db 3 Dec);
 *  (2) the enumeration function is a definer with a pinned path, ids and stamps only, no PUBLIC execute (cb-security 3 Dec); (3) both tables are forced-RLS with the firm policy.
 *  MUTANTS (each must fail the check named): drop 'party_item' from the trigger list → (1); drop pg_temp from the path → (2); drop the WITH CHECK → (3). */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'b925_client_health_rollup.sql'), 'utf8');
let checks = 0;
const it = (what, fn) => { fn(); checks++; console.log('  ok  ' + what); };

/** the books tables that hold a client's books (entity_id). Adding one means a trigger in the migration list OR a reviewed line in EXEMPT with its reason. */
const BOOKS_TABLES = ['journal_entry', 'bank_rec_log', 'review_mark', 'fiscal_period', 'books_setting', 'party_item'];
const EXEMPT = { chit_messages: 'the query thread: on_us is stale until the next sweep (named gap, REQ R5; sender_entity_id, not entity_id)', books_change_log: 'a log row of a change a stamped table already made' };

const listed = (/FOREACH t IN ARRAY ARRAY\[([^\]]*)\]/.exec(sql) || [])[1] || '';
const triggered = [...listed.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);

it('every books table has a touch trigger or a reviewed exemption', () => {
  for (const table of BOOKS_TABLES) assert.ok(triggered.includes(table), table + ' has no books_touch trigger in b925');
  for (const table of triggered) assert.ok(BOOKS_TABLES.includes(table) || EXEMPT[table], table + ' is triggered but is not a books table in this guard');
});
it('journal_entry (insert-only) gets the INSERT trigger only', () => assert.ok(/IF t <> 'journal_entry' THEN/.test(sql)));
it('the stamp is one upsert per statement, debounced, and holds no health formula', () => {
  assert.ok(/FOR EACH STATEMENT/.test(sql) && /REFERENCING NEW TABLE AS nt/.test(sql));
  assert.ok(/touched_at < now\(\) - interval '5 seconds'/.test(sql));
  assert.ok(!/status_rank|action_count/.test(/CREATE OR REPLACE FUNCTION public\.books_touch_new[\s\S]*?\$\$;/.exec(sql)[0]));
});
const fn = (/CREATE OR REPLACE FUNCTION ops\.f_health_pairs\(\)[\s\S]*?\$\$;/.exec(sql) || [''])[0];
it('the enumeration is a definer with the path pinned and pg_temp last', () => {
  assert.ok(/SECURITY DEFINER/.test(fn));
  assert.ok(/SET search_path = pg_catalog, public, pg_temp/.test(fn));
});
it('the enumeration returns exactly ids and stamps (no name, no amount)', () => {
  const cols = /RETURNS TABLE\(([^)]*)\)/.exec(fn)[1].split(',').map((c) => c.trim().split(/\s+/)[0]);
  assert.deepStrictEqual(cols, ['firm_entity', 'client_entity', 'grant_id', 'can_see_costs', 'touched_at', 'computed_at']);
});
it('the enumeration lists only grants that are not revoked and not past their end', () => assert.ok(/g\.revoked_at IS NULL AND g\.expires_at > now\(\)/.test(fn)));
it('no PUBLIC execute, cb_app only', () => {
  assert.ok(/REVOKE ALL ON FUNCTION ops\.f_health_pairs\(\) FROM PUBLIC/.test(sql));
  assert.ok(/GRANT EXECUTE ON FUNCTION ops\.f_health_pairs\(\) TO cb_app/.test(sql));
});
it('both tables are ENABLE + FORCE RLS with a firm / own policy that also has WITH CHECK', () => {
  for (const table of ['client_health_summary', 'client_books_touch']) {
    assert.ok(new RegExp('ALTER TABLE ' + table + ' ENABLE ROW LEVEL SECURITY;\\s+ALTER TABLE ' + table + ' FORCE ROW LEVEL SECURITY').test(sql), table + ' RLS');
  }
  assert.strictEqual((sql.match(/WITH CHECK \(/g) || []).length, 2);
  assert.ok(/firm_entity_id = NULLIF\(current_setting\('app\.current_entity', true\), ''\)::uuid/.test(sql));
});
it('the summary is keyed by the grant (an auditor and an adviser grant of one client are two rows)', () => assert.ok(/PRIMARY KEY \(firm_entity_id, client_entity_id, grant_id\)/.test(sql)));
it('the sort name key is bytes, not the database collation', () => assert.ok(/name_key\s+text\s+COLLATE "C"/.test(sql)));
it('every index says why', () => {
  const indexes = sql.split('\n').filter((l) => /^CREATE (UNIQUE )?INDEX/.test(l)).length;
  const whys = sql.split('\n').filter((l) => /^-- WHY:/.test(l)).length;
  assert.ok(whys >= indexes, indexes + ' indexes, ' + whys + ' WHY lines');
});
it('the file is idempotent and says it was not run', () => {
  assert.ok(/NOT RUN anywhere/.test(sql));
  assert.ok(!/CREATE TABLE (?!IF NOT EXISTS)/.test(sql));
});
console.log('\n  ' + checks + ' checks');
