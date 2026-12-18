// @guard
/**
 * tests/entities-me-read.test.cjs — the sections of GET /api/entities/me (lib/entities-me-read.js) and of PATCH /api/entities/profile (lib/entities-profile-save.js) as units.
 *
 * OWNS      the unit checks of the pure parts (the preferences each only when its column exists, the include names, the entity block), and the doors that fail closed: an unknown caller is refused 404
 *           and nothing else is read, a co-assist is refused 403 when it sets the shop's handle (before the database is asked), and a currency a co-assist sends is refused. The whole answers are
 *           tests/api-problem-entities.test.cjs (its golden replays every route's bytes and SQL).
 * CALLED BY scripts/guards.cjs (via its @guard mark) · CI. No database, no network: the database is a stand-in that answers no rows.
 * FLOW      each part called with a plain value → compared with the answer it has always given
 * CARD      19-onboarding-and-shop-setup/entity-kind-constitution-vertical-plan-type
 */
'use strict';
const path = require('path');
const assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const dbPath = require.resolve(path.join(__dirname, '..', 'db'));
const asked = [];
const standIn = { query: async (sql) => { asked.push(String(sql)); return { rows: [], rowCount: 0 }; }, queryAs: async () => ({ rows: [] }), withEntity: async (id, fn) => fn({ query: async () => ({ rows: [] }) }), pool: {} };
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: standIn };
const meRead = require('../lib/entities-me-read');
const profileSave = require('../lib/entities-profile-save');
let checks = 0;
const yes = async (what, fn) => { await fn(); checks++; console.log('  ok  ' + what); };

(async () => {
  await yes('preferences: each only when its column exists, {} reads as never chosen, storefront access defaults to browse', () => {
    const row = { storefront_access: 'login', locale_prefs: { a: 1 }, ui_prefs: { b: 2 }, policy_flags: { c: 3 } };
    assert.deepStrictEqual(meRead.prefsOf(row, { storefront_access: true, locale_prefs: true, ui_prefs: true, policy_flags: true }), { storefront_access: 'login', locale_prefs: { a: 1 }, ui_prefs: { b: 2 }, policy_flags: { c: 3 } });
    assert.deepStrictEqual(meRead.prefsOf(row, {}), { storefront_access: 'browse', locale_prefs: {}, ui_prefs: {}, policy_flags: {} });
  });
  await yes('include names are split, trimmed and the empty ones dropped', () => {
    assert.deepStrictEqual(meRead.includesAsked({ query: { include: ' readiness, vault ,,' } }), ['readiness', 'vault']);
    assert.deepStrictEqual(meRead.includesAsked({ query: {} }), []);
  });
  await yes('the entity block is the row plus what was read after it, the row itself untouched', () => {
    const row = { country: 'AU', email: 'a@example.com', user_id: 'shop', bridge_id: 'CB1' };
    const out = meRead.entityOutOf(row, { capabilities: [], capabilities_debug: 'ok', governance: null, storefront_access: 'browse', catalogue_visibility: 'public', visibility_cap: {}, locale_prefs: {}, ui_prefs: {}, policy_flags: {}, ledger_on: false });
    assert.strictEqual(out.country, 'AU');
    assert.strictEqual(out.capabilities_debug, 'ok');
    assert.deepStrictEqual(Object.keys(row), ['country', 'email', 'user_id', 'bridge_id']);
  });
  await yes('an unknown caller is refused 404 and nothing is read after the row (fail closed)', async () => {
    asked.length = 0;
    const answer = await meRead.readMe({ identity: { identity_id: '11111111-1111-4111-8111-111111111111', identity_type: 'entity' }, query: {}, id: 'r1' });
    assert.ok(answer.refusal, 'the words of the refusal');
    assert.strictEqual(answer.body, undefined);
    assert.ok(!asked.some((sql) => /UPDATE identities SET last_active_at/.test(sql)), 'a refused caller is not marked active');
  });
  await yes('a co-assist may not set the shop handle: refused 403 before the database is asked', async () => {
    asked.length = 0;
    const actor = { body: { user_id: 'newhandle' }, identity: { identity_id: '22222222-2222-4222-8222-222222222222', parent_entity_id: '11111111-1111-4111-8111-111111111111', identity_type: 'actor' } };
    assert.strictEqual(profileSave.handleEntityOnly(actor).status, 403);
    assert.strictEqual(profileSave.handleEntityOnly({ body: {}, identity: actor.identity }), null);
    assert.strictEqual(profileSave.handleEntityOnly({ body: { user_id: 'x' }, identity: { identity_type: 'entity' } }), null);
    const refusal = await profileSave.saveProfile(actor, { writeProfileRow: async () => assert.fail('nothing is written'), visibilityCapFor: async () => assert.fail('nothing is read') });
    assert.strictEqual(refusal.status, 403);
    assert.strictEqual(asked.length, 0);
  });
  await yes('a co-assist that sends a currency is refused 403 and nothing is written', async () => {
    const actor = { body: { currency_code: 'AUD' }, identity: { identity_id: '22222222-2222-4222-8222-222222222222', parent_entity_id: '11111111-1111-4111-8111-111111111111', identity_type: 'actor' } };
    const refusal = await profileSave.saveProfile(actor, { writeProfileRow: async () => assert.fail('nothing is written'), visibilityCapFor: async () => assert.fail('nothing is read') });
    assert.strictEqual(refusal.status, 403);
  });
  console.log('\n' + checks + ' checks');
})().catch((err) => { console.error(err); process.exitCode = 1; });
