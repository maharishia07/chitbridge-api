/**
 * books-lock-trail-firm-1223.test.cjs — W-RH1-P1-9: a month's lock trail names the FIRM beside the person who locked it.
 * Fails when: by_firm is dropped from the trail rows · the grant join loses its tenant key (grantor_entity = this shop) · a database without b866 errors instead of null · by_firm is lost on the way to GET /periods.
 * Run: node tests/books-lock-trail-firm-1223.test.cjs
 * CARD 16-finance/month-lock
 */
// @guard
'use strict';
const schema = require('../lib/schema'), grants = require('../lib/books-grant'), advice = require('../lib/books-month-advice');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('   ok   ' + n); } else { fail++; console.log('   FAIL ' + n); } };
(async () => {
  let sql = '', asked = 0; const all = [];
  const at = new Date('2026-10-20T01:00:00Z');
  const db = { query: async (text) => { sql = text; all.push(text); asked++; return { rows: [{ at, by: 'p1', row_id: '2026-27/3', firm: 'f1', display_name: 'Coolabah Advisers' }] }; } };
  const trail = [{ at, by: 'p1', by_name: 'Priya Shah', row_id: '2026-27/3', old: 'open', new: 'soft_locked' }, { at: new Date('2026-10-21T01:00:00Z'), by: 'o1', by_name: 'Owner', row_id: '2026-27/3', old: 'soft_locked', new: 'open' }];
  schema.hasColumn = async () => true;
  const rows = await grants.withFirms(db, 'shop-1', trail);
  ok('the firm comes from the grant the change was made under, keyed on THIS shop', all.some((q) => /g\.grantor_entity = l\.entity_id/.test(q)) && rows[0].by_firm === 'Coolabah Advisers' && rows[1].by_firm === null);
  schema.hasColumn = async () => false;
  asked = 0;
  const same = await grants.withFirms(db, 'shop-1', trail);
  ok('fail-closed: without b866 the read still works, asks nothing more and says no firm', asked === 0 && same === trail);
  schema.hasColumn = async () => true;
  asked = 0;
  await grants.withFirms(db, 'shop-1', []);
  ok('an empty trail costs no extra statement', asked === 0);
  const out = advice.lockTrailOf(rows.map((r) => Object.assign({}, r, { row_id: '2026-27/3' })), { fiscal_year: '2026-27', period: 3 });
  ok('GET /periods rows carry by_firm, null when there is none', out[0].by_firm === 'Coolabah Advisers' && out[1].by_firm === null);
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
