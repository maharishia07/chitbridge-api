// @type: unit
// @guard
/**
 * party-tax-ids.test.cjs — lib/party-tax-ids.js: a party's stored tax ids and the one reading of its GSTIN. Offline: a stub db handle.
 * Unit per rule · the refusal path (a read that fails answers an empty map, never a throw) · fail closed (no GSTIN is null, never a made-up value). Run: node tests/party-tax-ids.test.cjs
 * CARD 11-crm-and-marketing/parties-one-record-timeline-interactions
 */
'use strict';
const path = require('path');
const API = path.join(__dirname, '..');
const dbFile = require.resolve(path.join(API, 'db'));
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { trySavepoint: async (db, fn, fallback) => { try { return await fn(db); } catch (_) { return fallback; } } } };
const { taxIdsByParty, gstinOf } = require(path.join(API, 'lib', 'party-tax-ids'));
const PartyFields = require(path.join(API, 'lib', 'party-fields'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

(async () => {
  const rows = [{ party_id: 'p1', scheme: 'PAN', value: 'AAAPL1234C' }, { party_id: 'p1', scheme: 'GSTIN', value: '27AAPFU0939F1ZV' }, { party_id: 'p2', scheme: 'UDYAM', value: 'UDYAM-XX-00-0000001' }];
  let asked = 0;
  const by = await taxIdsByParty({ query: async () => { asked++; return { rows }; } }, 'shop', ['p1', 'p2']);
  ok('the ids group by party, one read for all', asked === 1 && by.get('p1').length === 2 && by.get('p2').length === 1);
  const failed = await taxIdsByParty({ query: async () => { throw new Error('no table'); } }, 'shop', ['p1']);
  ok('refusal path: a read that fails answers an empty map, not a throw', failed instanceof Map && failed.size === 0);
  ok('a stored GSTIN is the answer', gstinOf(by.get('p1'), null) === '27AAPFU0939F1ZV');
  ok('the shop stored one wins over the number the party identity carries', gstinOf(by.get('p1'), '33AAAAA0000A1Z5') === '27AAPFU0939F1ZV');
  ok('no GSTIN stored: the identity number, else null', gstinOf(by.get('p2'), '33AAAAA0000A1Z5') === '33AAAAA0000A1Z5' && gstinOf(by.get('p2'), null) === null && gstinOf(undefined, undefined) === null);
  ok('party-fields re-exports the same two functions', PartyFields.gstinOf === gstinOf && PartyFields.taxIdsByParty === taxIdsByParty);
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exit(1); });
