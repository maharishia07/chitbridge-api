/**
 * tests/crm-self-party-no.test.cjs — the shop itself never takes a party number (fw05b, 18 Dec 2026: P-00003 was the shop's own list row; no screen showed it, the first real supplier got P-00004).
 * HOW IT FAILS (exit 1): ensureNo / ensureNos on the owner's own id touch the database or return a number · numberAll's SQL does not leave the owner out · a real party stops being numbered (the other direction)
 *   · Home's rail + CRM card do not read crm.roleCounts (one count, rule 2b).
 * Run: node tests/crm-self-party-no.test.cjs   (no database: a fake handle records the statements)
 */
'use strict';
// @guard
const fs = require('fs'), path = require('path'), assert = require('assert');
const PF = require('../lib/party-fields');
const OWNER = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222';
const fake = () => {
  const seen = [];
  return { seen, query: async (sql) => { seen.push(String(sql)); if (/books_counter/.test(sql)) return { rows: [{ n: 4 }] }; return { rows: [] }; } };
};
(async () => {
  const own = fake();
  assert.strictEqual(await PF.ensureNo(own, OWNER, OWNER), null, 'the shop itself gets no number');
  assert.strictEqual(own.seen.length, 0, 'and the series is not touched');
  const set = fake(), got = await PF.ensureNos(set, OWNER, [OWNER]);
  assert.strictEqual(got.size, 0);
  assert.strictEqual(set.seen.length, 0, 'ensureNos leaves the shop out');
  const real = fake();
  await PF.ensureNo(real, OWNER, OTHER);
  assert(real.seen.some((s) => /books_counter/.test(s)), 'a real party still takes the next number (both directions)');
  const all = fake();
  await PF.numberAll(all, OWNER);
  assert(/customer_identity_id <> \$1/.test(all.seen[0]) && /supplier_entity_id <> \$1/.test(all.seen[0]), 'numberAll leaves the owner out');
  const home = fs.readFileSync(path.join(__dirname, '..', 'lib/home-facts.js'), 'utf8');
  assert((home.match(/crmLib\.roleCounts\(parties\)/g) || []).length >= 2, 'Home rail and CRM card both read crm.roleCounts');
  console.log('ok crm-self-party-no');
})().catch((e) => { console.error('FAIL', e.message); process.exitCode = 1; });
