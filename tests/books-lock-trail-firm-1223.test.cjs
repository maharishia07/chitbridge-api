/**
 * books-lock-trail-firm-1223.test.cjs — W-RH1-P1-9: a month's lock trail names the FIRM beside the person who locked it.
 * Fails when: by_firm is dropped from the trail rows · the grant join loses its tenant key (grantor_entity = this shop) · a database without b866 errors instead of null · by_firm is lost on the way to GET /periods.
 * Run: node tests/books-lock-trail-firm-1223.test.cjs
 * CARD 16-finance/month-lock
 */
// @guard
'use strict';
const schema = require('../lib/schema'), trail = require('../lib/books-lock-trail'), advice = require('../lib/books-month-advice');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('   ok   ' + n); } else { fail++; console.log('   FAIL ' + n); } };
(async () => {
  let sql = '';
  const db = { query: async (text) => { sql = text; return { rows: [{ row_id: '2026-27/3', by_name: 'Priya Shah', by_firm: 'Coolabah Advisers', new: 'soft_locked', old: 'open' }] }; } };
  schema.hasColumn = async () => true;
  const rows = await trail.lockTrail(db, 'shop-1', '2026-27');
  ok('the firm comes from the grant the change was made under, keyed on THIS shop', /g\.grantor_entity = l\.entity_id/.test(sql) && /f\.display_name AS by_firm/.test(sql) && rows[0].by_firm === 'Coolabah Advisers');
  schema.hasColumn = async () => false;
  await trail.lockTrail(db, 'shop-1', null);
  ok('fail-closed: without b866 the read still works and says no firm (null, never an error)', /NULL::text AS by_firm/.test(sql) && !/books_access_grant/.test(sql));
  const out = advice.lockTrailOf([{ row_id: '2026-27/3', at: 'a', by: 'p', by_name: 'Priya Shah', by_firm: 'Coolabah Advisers', old: 'open', new: 'soft_locked' }, { row_id: '2026-27/3', at: 'b', by: 'o', by_name: 'Owner', old: 'soft_locked', new: 'open' }], { fiscal_year: '2026-27', period: 3 });
  ok('GET /periods rows carry by_firm, null when there is none', out[0].by_firm === 'Coolabah Advisers' && out[1].by_firm === null);
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
