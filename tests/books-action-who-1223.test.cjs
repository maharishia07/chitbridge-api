/**
 * books-action-who-1223.test.cjs — W-RH1-P1-9: an entry posted from a firm person's action names THAT person and firm (not role staff/owner, firm null).
 * Fails when: settle() stops passing preparerWho · preparerWho reads anything but the stored step · an unnamed step is stamped as an adviser.
 * Run: node tests/books-action-who-1223.test.cjs
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
// @guard
'use strict';
const fs = require('fs'), path = require('path');
const reqctx = require('../lib/reqctx'), schema = require('../lib/schema'), store = require('../lib/books-store'), act = require('../lib/books-action');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('   ok   ' + n); } else { fail++; console.log('   FAIL ' + n); } };
schema.hasColumn = async () => true;
(async () => {
  const header = { posting_date: '2026-10-20', fiscal_year: 'FY', period: 1, event_type: 'manual', currency: 'AUD', total_minor: 100, created_by: 'id-1' };
  const first = { actor_name: 'Priya Shah', firm_name: 'Coolabah Advisers', grant_id: 'g1' };
  let seen = null;
  const db = { query: async (sql, values) => { seen = values; return { rows: [{ entry_id: 'e1', created_at: 'now' }] }; } };
  await reqctx.runWithActor('owner-1', () => reqctx.runActingFor(first.grant_id, () => store.insertEntry(db, 'ent', header), act.preparerWho(first)), { name: 'Shop', owner: true });
  const n = seen.length;
  ok('owner-accepted firm action: stamped with the preparer name, firm and role adviser', seen[n - 3] === 'Priya Shah' && seen[n - 2] === 'Coolabah Advisers' && seen[n - 1] === 'adviser');
  ok('a step with no kept name gives no stamp (never an unnamed adviser)', act.preparerWho({ actor_name: null, firm_name: 'F' }) === null);
  ok('the name comes from the step only (a forged body is not read)', act.preparerWho(Object.assign({ body: { name: 'Mallory' } }, first)).name === 'Priya Shah');
  ok('settle passes preparerWho to runActingFor', /runActingFor\(first\.grant_id, \(\) => postWith\([^)]*\), preparerWho\(first\)\)/.test(fs.readFileSync(path.join(__dirname, '..', 'lib/books-action.js'), 'utf8')));
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
