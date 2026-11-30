#!/usr/bin/env node
// @type: unit
/**
 * sec-117-rc11-source-read-hostile.test.cjs — the hostile proof behind the RC-11 change (api PR#1483): a books grant may GET a chit uuid, and only when isSourceOf says it is the source document of an entry of the granted books.
 * OWNS: (1) no guessing: random and neighbouring ids, another shop's chit and a missing chit all answer the ONE 404, byte for byte, never a 403; the entity asked is the grant's, never the header · (2) the answer a cost-blind grant reads is stripped of cost and money, then cut to the allow-list · (3) a revoked, expired, switched-off or absent grant never reaches the route.
 * CALLED BY CI. No database, no network (the db handle is a model of the shared SQL; the real-SQL scope proof is tests/sec-117-source-doc-scope.realstack.cjs). CARD 04-network/ACC-176-AUDITOR-GRANT
 */
'use strict';
const plain = require('assert');
let checks = 0; /* the guard runner reads the last "<n> checks": every assert is counted */
const assert = new Proxy(plain, { get: (target, key) => (typeof target[key] === 'function' ? (...args) => { checks++; return target[key](...args); } : target[key]) });
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = ''; process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const SHOP_A = '11111111-1111-4111-8111-111111111111', SHOP_B = '44444444-4444-4444-8444-444444444444';
const SOURCE_A = '22222222-2222-4222-8222-222222222222', DAY_SOURCE_A = '55555555-5555-4555-8555-555555555555', SOURCE_B = '66666666-6666-4666-8666-666666666666', FIRM_ONLY = '77777777-7777-4777-8777-777777777777';
/** the books as the shared SQL sees them: shop A's entries (one source chit, one walk-in day's list), shop B's entry; a chit no entry names is nobody's source */
const ENTRIES = [{ entity: SHOP_A, source: SOURCE_A, list: [] }, { entity: SHOP_A, source: null, list: [DAY_SOURCE_A] }, { entity: SHOP_B, source: SOURCE_B, list: [] }];
const asked = [];
const modelDb = { query: async (sql, params) => { asked.push({ sql, params }); assert.ok(/j\.entity_id = \$1/.test(sql), 'the entity is asked in the SQL itself'); const [entity, chit] = params; return { rows: [{ linked: ENTRIES.some((e) => e.entity === entity && (e.source === chit || e.list.includes(chit))) }] }; } };

/* the route's own middleware, with the db door replaced by the model: withEntity(entity, fn) hands the model and records which entity it was opened for */
const dbDoor = require('../db');
const opened = [];
dbDoor.withEntity = async (entity, fn) => { opened.push(entity); return fn(modelDb); };
const chitsRouter = require('../routes/chits');
const layer = chitsRouter.stack.find((l) => l.route && l.route.path === '/:chit_id' && l.route.methods.get);
const gate = require('../middleware/books-grant');
const handles = layer.route.stack.map((s) => s.handle);
const sourceLinked = handles.find((h) => h.name === 'sourceLinked');

/** drive sourceLinked as the grant's request: identity = the synthetic one (parent_entity_id = the grantor), the header names a DIFFERENT shop when `header` is given */
async function read(chitId, { entity = SHOP_A, header } = {}) {
  const out = { next: false, status: null, body: null };
  const res = { locals: {}, status(s) { out.status = s; return this; }, set() { return this; }, setHeader() {}, type() { return this; }, getHeader() { return undefined; }, json(b) { out.body = JSON.stringify(b); return this; }, send(b) { out.body = String(b); return this; } };
  const req = { acting_for_grant: 'g-1', identity: { identity_id: 'firm-person', identity_type: 'actor', parent_entity_id: entity }, params: { chit_id: chitId }, id: 'r1', headers: header ? { 'x-books-for': header } : {}, method: 'GET', originalUrl: '/api/chits/' + chitId, baseUrl: '', get() { return undefined; } };
  await sourceLinked(req, res, (err) => { if (err) throw err; out.next = true; });
  return out;
}

(async () => {
  assert.ok(sourceLinked, 'GET /:chit_id carries sourceLinked');
  assert.strictEqual(handles[0], gate, 'the grant front is the FIRST layer of the route: the grant is decided before auth and before sourceLinked');
  assert.ok(handles.indexOf(sourceLinked) > handles.findIndex((h) => h.name === 'auth'), 'sourceLinked runs after sign-in and before the handler');

  /* (1a) only what the books name passes: the entry's source chit and a walk-in day's source chit */
  assert.strictEqual((await read(SOURCE_A)).next, true, 'the source chit of an entry passes');
  assert.strictEqual((await read(DAY_SOURCE_A)).next, true, "a walk-in day's source chit passes");
  /* (1b) no guessing: the one 404, the same bytes whether the chit is another shop's, nobody's, or a neighbour of a real id */
  const missing = await read(FIRM_ONLY);
  assert.strictEqual(missing.status, 404); assert.ok(/NOT_FOUND/.test(missing.body) && !missing.next, 'a chit of no entry: 404 NOT_FOUND, the route never runs');
  const other = await read(SOURCE_B);
  assert.strictEqual(other.status, 404, "another tenant's chit id is a 404, never a 403 (no oracle)"); assert.strictEqual(other.body, missing.body, "another tenant's chit and a missing chit answer byte for byte the same"); assert.ok(!other.next);
  let guesses = 0;
  const neighbour = (id, step) => id.slice(0, -4) + (parseInt(id.slice(-4), 16) + step & 0xffff).toString(16).padStart(4, '0');
  const tries = [];
  for (let i = 1; i <= 40; i++) tries.push(neighbour(SOURCE_A, i), neighbour(DAY_SOURCE_A, -i), neighbour(SOURCE_B, i));
  for (let i = 0; i < 200; i++) tries.push(require('crypto').randomUUID());
  for (const id of tries) { if (ENTRIES.some((e) => e.source === id || e.list.includes(id))) continue; const r = await read(id); guesses++; assert.ok(!r.next && r.status === 404 && r.body === missing.body, 'a guessed id is the same 404: ' + id); }
  assert.ok(guesses > 300, 'enough guesses were made: ' + guesses);
  /* (1c) the entity is the grant's (the synthetic identity's), never the header, a path or a body: a header naming shop B changes nothing */
  asked.length = 0; opened.length = 0;
  const spoof = await read(SOURCE_B, { header: SHOP_B });
  assert.ok(!spoof.next && spoof.status === 404, 'X-Books-For naming shop B does not vouch for B chits when the grant is A: still the 404');
  assert.deepStrictEqual([...new Set(opened)], [SHOP_A], 'the db was opened for the grant entity only');
  assert.ok(asked.every((q) => q.params[0] === SHOP_A), 'every question named the grant entity as $1');
  assert.ok(!asked.some((q) => q.sql.includes(SOURCE_B) || q.sql.includes(SHOP_B)), 'the chit id and entity are bound parameters, never in the SQL text');
  /* a hostile path value never reaches the database */
  asked.length = 0;
  for (const bad of ["x' OR '1'='1", '../' + SOURCE_A, SOURCE_A + '%00', '', SOURCE_A.toUpperCase().replace(/-/g, '')]) { const r = await read(bad); assert.ok(!r.next && r.status === 404, 'not a uuid: ' + bad); }
  assert.strictEqual(asked.length, 0, 'a non-uuid never reaches the database');
  /* a failed read is never an open door */
  const was = dbDoor.withEntity; dbDoor.withEntity = async () => { throw new Error('db down'); };
  let failed = null; try { const r = await (async () => { const out = { next: false }; await sourceLinked({ acting_for_grant: 'g', identity: { parent_entity_id: SHOP_A }, params: { chit_id: SOURCE_A }, headers: {} }, { status() { return this; }, json() { return this; }, set() { return this; }, setHeader() {}, type() { return this; }, send() { return this; } }, (err) => { failed = err || 'passed'; out.next = !err; }); return out; })(); assert.strictEqual(r.next, false, 'a failing read does not pass the request on as allowed'); } catch (e) { failed = e; }
  assert.ok(failed && failed !== 'passed', 'a failing read goes to the error handler (5xx), not to the chit'); dbDoor.withEntity = was;

  /* (2) cost-blind: a grant that says no costs makes the seat blind; the answer is stripped then cut to the allow-list */
  const cost = require('../lib/cost'), costView = require('../lib/cost-view'), ev = require('../lib/books-evidence');
  const real = { identity_id: 'firm-person', bridge_id: 'b', display_name: 'P', identity_type: 'actor', parent_entity_id: 'firm', can_see_costs: true };
  const seatOf = (grantSees, personSees) => gate.syntheticOf({ ...real, can_see_costs: personSees }, { grant_id: 'g', grantor_entity: SHOP_A, preset: 'auditor', can_see_costs: grantSees });
  assert.strictEqual(await cost.isCostBlind({ identity: seatOf(false, true) }, SHOP_A), true, 'the grant says no costs: blind, whatever the person may');
  assert.strictEqual(await cost.isCostBlind({ identity: seatOf(true, false) }, SHOP_A), true, 'the person is a Reports seat: blind, whatever the grant says');
  assert.strictEqual(await cost.isCostBlind({ identity: seatOf(undefined, true) }, SHOP_A), true, 'a grant that does not say yes is blind (fail closed)');
  assert.strictEqual(await cost.isCostBlind({ identity: seatOf(true, true) }, SHOP_A), false, 'only grant AND person together see costs');
  const header = { chit_id: SOURCE_A, direction: 'inbound', purpose: 'supplier_invoice', sender_entity_id: '99999999-9999-4999-8999-999999999999', recipient_entity_id: SHOP_A, sender_entity_display_name: 'Acme Supplies', all_recipients: [{ email: 'a@example.com' }], summary_json: { money: { total_minor: 123456 } }, business_json: { invoice: { total: '1234.56' }, cost_price: 77, notes: 'cost 77.00' }, currency_code: 'AUD' };
  const answer = { header, detail: { line_items: [{ name: 'Bolt', qty: 2, unit_price: '50.00', cost: '30.00', line_total: '100.00', item_data: { cost_price: 30, sku: 'B1', buying_price: 31 } }], total_value: '1234.56' }, bill_total: '1234.56', attachments: [], amendments: [], participants: [{ display_name: 'Other party' }], state_log: [{ detail: 'internal' }], books_wait: { why: 'waiting on 1,234.56' } };
  const blindView = ev.sourceView(costView.chitAnswer(answer, true, header, SHOP_A, { party: 'supplier', deliveryRows: [] }, 'firm-person'));
  const text = JSON.stringify(blindView);
  for (const leak of ['1234.56', '123456', '50.00', '30.00', '100.00', '77', 'buying_price', 'cost_price', 'total_value', 'bill_total']) assert.ok(!text.includes(leak), 'a cost-blind grant reads no "' + leak + '" on a purchase document: ' + text);
  for (const gone of ['participants', 'state_log', 'books_wait']) assert.strictEqual(blindView[gone], undefined, gone + ' is cut');
  assert.ok(!JSON.stringify(blindView.header.all_recipients || []).includes('a@example.com') && (blindView.header.all_recipients || []).every((side) => Object.keys(side).every((k) => ['role', 'display_name', 'bridge_id'].includes(k))), 'the recipients list is cut to who it is between as issued (role, name, bridge id): no address, no entity id (P1-4, recipientsView)'); assert.strictEqual(blindView.header.recipient_entity_id, undefined, 'internal ids are cut'); assert.strictEqual(blindView.cost_hidden, true, 'the answer says something was hidden');
  assert.ok(blindView.read_only === true && Object.keys(blindView.actions).length === 0, 'read only, no action offered');
  const openView = ev.sourceView(costView.chitAnswer(answer, false, header, SHOP_A, {}, 'firm-person'));
  assert.ok(JSON.stringify(openView).includes('1234.56') && openView.participants === undefined && !JSON.stringify(openView.header.all_recipients || []).includes('a@example.com'), 'a grant that may see costs reads the figures, still never the other parties');

  /* (2b) entity_id appears ONLY for the granted member, never for another party (recipientsView) */
  const OTHER_ENTITY = '88888888-8888-4888-8888-888888888888';
  const twoSides = { ...answer, header: { ...header, all_recipients: [{ role: 'to', display_name: 'Client', bridge_id: 'b-a', entity_id: SHOP_A, email: 'a@example.com' }, { role: 'cc', display_name: 'Other', bridge_id: 'b-o', entity_id: OTHER_ENTITY, email: 'o@example.com' }] } };
  const sides = ev.sourceView(costView.chitAnswer(twoSides, false, twoSides.header, SHOP_A, {}, 'firm-person'), SHOP_A).header.all_recipients;
  assert.strictEqual(sides.length, 2, 'both sides are named as issued');
  assert.strictEqual(sides[0].entity_id, SHOP_A, 'the granted member own id is named');
  assert.strictEqual(sides[1].entity_id, undefined, 'another party id is never named');
  assert.ok(!JSON.stringify(sides).includes(OTHER_ENTITY) && !JSON.stringify(sides).includes('example.com'), 'no other id, no address');
  assert.strictEqual(ev.sourceView(twoSides).header.all_recipients.some((side) => side.entity_id), false, 'with no member named, no entity id at all');
  /* (3) an ended, expired, switched-off or absent grant never reaches sourceLinked: the grant front answers first */
  const grants = require('../lib/books-grant');
  const row = (extra) => ({ preset: 'auditor', revoked_at: null, unexpired: true, edge_live: true, ...extra });
  for (const [what, r, code] of [['revoked', row({ revoked_at: new Date() }), 'BOOKS_GRANT_ENDED'], ['expired', row({ unexpired: false }), 'BOOKS_GRANT_ENDED'], ['edge off', row({ edge_live: false }), 'BOOKS_GRANT_NOT_LIVE'], ['no grant', null, 'BOOKS_GRANT_NONE']]) {
    const verdict = grants.answerOf(grants.verdictOf(r, { listed: true, method: 'GET' }), r);
    assert.strictEqual(verdict.allowed, false, what + ': not allowed'); assert.strictEqual(verdict.code, code, what + ' says ' + code); assert.strictEqual(verdict.status, 403, what + ': 403');
  }
  assert.strictEqual(grants.verdictOf(row(), { listed: true, method: 'GET' }), 'allowed', 'a live grant is allowed (the control case)');
  /* through the real front: a denied look never calls next, so sourceLinked and the handler never run; the identity is never swapped for the synthetic one */
  const realLook = grants.look;
  for (const [what, outcome] of [['revoked', 'revoked'], ['expired', 'expired'], ['edge off', 'edge_off'], ['no grant', 'no_grant']]) {
    grants.look = async () => grants.answerOf(outcome, null);
    let reached = false; const out = { status: null };
    const callerIdentity = { identity_id: 'firm-person', identity_type: 'actor', parent_entity_id: 'firm', can_see_costs: true, hat: 'owner' };
    const req = { method: 'GET', path: '/api/chits/' + SOURCE_A, originalUrl: '/api/chits/' + SOURCE_A, baseUrl: '', headers: { 'x-books-for': SHOP_A }, query: {}, identity: callerIdentity, id: 'r1', get() { return undefined; } };
    const res = { status(s) { out.status = s; return this; }, set() { return this; }, setHeader() {}, type() { return this; }, json() { return this; }, send() { return this; } };
    const front = gate.frontOf((r, s, n) => n());
    await front(req, res, () => { reached = true; });
    assert.strictEqual(reached, false, what + ': the request never reaches the route'); assert.ok(!req.acting_for_grant, what + ': no grant is acted under');
    assert.strictEqual(req.identity, callerIdentity, what + ': the caller keeps its own identity');
  }
  grants.look = realLook;
  console.log('sec-117-rc11-source-read-hostile: ok · ' + checks + ' checks');
})().catch((e) => { console.error(e); process.exitCode = 1; });
