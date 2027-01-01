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
/* a case may seat a world: world.mine is the caller's own row, world.shop the parent's; a column comes back only when the statement NAMES it, as Postgres does */
let world = null;
const rowsFor = (sql) => {
  if (!world || !/FROM identities WHERE identity_id = \$1/.test(sql)) return [];
  if (/self_copy_pref/.test(sql)) {
    const row = Object.assign({}, world.mine);
    if (!/\bcapabilities\b/.test(sql.slice(0, sql.indexOf('FROM')))) delete row.capabilities;
    return [row];
  }
  return /^SELECT capabilities/.test(sql.trim()) ? [Object.assign({}, world.shop)] : [];
};
const answer = async (sql) => { asked.push(String(sql)); const rows = rowsFor(String(sql)); return { rows, rowCount: rows.length }; };
const standIn = { query: answer, queryAs: async (id, sql) => answer(sql), withEntity: async (id, fn) => fn({ query: answer }), pool: {} };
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
    const out = meRead.entityOutOf(row, { capabilities: [], governance: null, storefront_access: 'browse', catalogue_visibility: 'public', visibility_cap: {}, locale_prefs: {}, ui_prefs: {}, policy_flags: {}, ledger_on: false });
    assert.strictEqual(out.country, 'AU');
    assert.deepStrictEqual(out.capabilities, []);
    assert.ok(!('capabilities_debug' in out), 'no diagnostic field in the answer');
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
  /* 1 Jan 2027: the /me row never named `capabilities`, so every owner was answered [] whatever the shop held */
  const SHOP_ID = '33333333-3333-4333-8333-333333333333', STAFF_ID = '44444444-4444-4444-8444-444444444444';
  const asOwner = { identity: { identity_id: SHOP_ID, identity_type: 'entity' }, query: {}, id: 'r2' };
  const asStaff = { identity: { identity_id: STAFF_ID, parent_entity_id: SHOP_ID, identity_type: 'actor' }, query: {}, id: 'r3' };
  const capsOf = async (req, own, shop) => {
    world = { mine: { identity_id: req.identity.identity_id, country: 'AU', capabilities: own }, shop: { capabilities: shop } };
    const body = (await meRead.readMe(req)).body;
    world = null;
    assert.deepStrictEqual(body.entity.capabilities, body.capabilities, 'the copy inside entity (the one the web reads) is the same');
    assert.ok(!('capabilities_debug' in body) && !('capabilities_debug' in body.entity), 'no diagnostic field in the answer');
    return body.capabilities;
  };
  await yes('an owner whose shop holds a capability is answered it', async () => {
    assert.deepStrictEqual(await capsOf(asOwner, ['connector', 'dispute'], ['connector', 'dispute']), ['connector', 'dispute']);
  });
  await yes('an owner whose shop holds none is answered [] (a column never set, and an empty list)', async () => {
    assert.deepStrictEqual(await capsOf(asOwner, null, null), []);
    assert.deepStrictEqual(await capsOf(asOwner, [], []), []);
  });
  await yes('a staff seat is answered the shop\'s list, never its own row\'s, as before', async () => {
    assert.deepStrictEqual(await capsOf(asStaff, null, ['connector']), ['connector']);
    assert.deepStrictEqual(await capsOf(asStaff, ['own-row'], []), []);
  });
  console.log('\n' + checks + ' checks');
})().catch((err) => { console.error(err); process.exitCode = 1; });
