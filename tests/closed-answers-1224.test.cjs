// @guard
/**
 * closed-answers-1224.test.cjs — ACC-251 · CRM-205: the answer a door really gives fits the closed shape docs/contracts/api-output-shapes.json holds for it.
 * OWNS      the proof for POST /api/books/assets/:id/dispose (and the same register row in GET and POST /api/books/assets) and GET /api/relationships/suppliers/:id/catalogue
 * CALLED BY scripts/guards.cjs (the @guard line). No database: a stand-in answers a row the way Postgres does (bigint as text, a date as a Date, an empty column as null).
 * FLOW      a fixed_asset row → real lib/books-assets + real disposeAsset → JSON → the closed shape · a public shop → real buildPublicView through the real route → the output allow-list drops nothing
 * CARD      28-platform-and-operations/api-standard
 * It goes red when: a shape asks for `entity` again (only the in-memory ledger adds it) · forbids created_at · refuses a null the column may hold · the supplier catalogue answers a key its shape does not list.
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
process.env.OUTPUT_ALLOWLIST = 'enforce';
const path = require('path');
const express = require('express');
const Ajv2020 = require('ajv/dist/2020');
const kit = require('./lib/cat-proof-kit.cjs');
const { ok, done, API } = kit;

const SHOP = '5e5e5e5e-0000-4000-8000-000000000001', SUPPLIER = '5e5e5e5e-0000-4000-8000-000000000002';
const ASSET = 'a55e7000-0000-4000-8000-000000000001', ENTRY = 'e4740000-0000-4000-8000-000000000001';
/* never depreciated, typed by nobody we know, no entry behind it: every column that may be empty is empty */
const ASSET_ROW = { asset_id: ASSET, name: 'Oven', asset_class: 'plant', cost_minor: '120000', currency: null, put_to_use: new Date(2026, 6, 1), source_entry_id: null, source_chit_id: null, accumulated_minor: '0', last_dep_fy: null,
  fy_charged_minor: '0', purchased_on: null, disposed_on: new Date(2026, 9, 5), disposal_entry_id: ENTRY, proceeds_minor: '50000', created_by: null, created_at: new Date('2026-07-01T04:00:00Z') };
const SUPPLIER_ROW = { identity_id: SUPPLIER, display_name: 'Corner Hardware', bridge_id: 'BBBB3333', currency_code: 'INR', business_status: 'open' };

const { db } = kit.standInDb((sql) => {
  const s = sql.replace(/\s+/g, ' ');
  if (/FROM fixed_asset WHERE entity_id = \$1 AND asset_id = \$2/.test(s)) return { rows: [ASSET_ROW] };
  if (/FROM supplier_list WHERE owner_entity_id = \$1 AND supplier_entity_id = \$2/.test(s)) return { rows: [{ '?column?': 1 }] };
  if (/SELECT identity_id, display_name, bridge_id, currency_code, business_status FROM identities/.test(s)) return { rows: [SUPPLIER_ROW] };
  if (/SELECT catalogue_visibility, plan, params_override, bridge_id, business_status FROM identities/.test(s)) return { rows: [{ catalogue_visibility: 'public', plan: 'free', params_override: {}, bridge_id: 'BBBB3333', business_status: 'open' }] };
  if (/FROM entity_schemas/.test(s)) return { rows: [{ schema_id: 's1', schema_name: 'Default' }] };
  if (/SELECT item_id, item_data, created_at FROM catalogue_items WHERE entity_id = \$1/.test(s)) return { rows: [{ item_id: 'i1', item_data: { name: 'Tea', price: 50 }, created_at: '2026-10-01' }] };
  if (/SELECT storefront_access, policy_flags, country FROM identities/.test(s)) return { rows: [{ storefront_access: 'browse', policy_flags: {}, country: 'IN' }] };
  return { rows: [], rowCount: 0 };
});
kit.mock('db', db);
const schema = require(path.join(API, 'lib', 'schema'));
schema.hasColumn = async () => true;
schema.hasTable = async () => false;
const pass = (req, res, next) => { req.identity = { identity_id: SHOP, identity_type: 'entity', display_name: 'Shop A', bridge_id: 'AAAA2222' }; next(); };
kit.mock('middleware/auth', new Proxy(pass, { get: (t, name) => (name === 'entityOf' ? (req) => req.identity.identity_id : name === 'requireScope' ? () => (req, res, next) => next() : name in t ? t[name] : undefined) }));
kit.mock('lib/remote-catalogue', { forSupplier: async () => null }); /* this supplier is on this installation */

const allow = require(path.join(API, 'lib', 'output-allowlist'));
const engine = new Ajv2020({ allErrors: true, strict: false, allowUnionTypes: true });
const shapeOf = (key) => allow.shapesFile().routes[key].schema;
/** what the schema says against an answer, as the caller receives it (after JSON) → [] when it fits */
const faults = (nodeSchema, answer) => { const check = engine.compile(nodeSchema); return check(JSON.parse(JSON.stringify(answer))) ? [] : check.errors.map((e) => e.instancePath + ' ' + e.message + ' ' + JSON.stringify(e.params)); };
const fits = (name, nodeSchema, answer) => { const said = faults(nodeSchema, answer); ok(name, said.length === 0, said.join(' | ')); };

(async () => {
  console.log('\nACC-251 · the asset register row and the dispose answer fit their closed shapes');
  const Assets = require(path.join(API, 'lib', 'books-assets')), Period = require(path.join(API, 'lib', 'books-period'));
  const DISPOSE = shapeOf('POST /api/books/assets/:id/dispose');
  const asset = await Assets.sql.get(db, SHOP, ASSET);
  ok('the real row has created_at and no entity', asset && 'created_at' in asset && !('entity' in asset), JSON.stringify(asset));
  const again = await Period.disposeAsset(SHOP, { entity: SHOP, country: 'IN', functional_currency: 'INR' }, ASSET, { date: '2026-10-06' }, SHOP);
  ok('an asset already disposed of answers duplicate, through the real function', again.duplicate === true && again.entry_id === ENTRY, JSON.stringify(again));
  fits('…and that answer fits the closed shape', DISPOSE, again);
  const posted = { ok: true, entry_id: ENTRY, entry_no: 'MJ/2026-27/000001', posting_date: '2026-10-05', doc_date: '2026-10-05', moved: false, lines: 3, items: 0 };
  fits('a first disposal (the posted keys and the row, as disposeAsset joins them) fits it too', DISPOSE, Object.assign({}, posted, { asset: Object.assign({}, asset, { disposed_on: '2026-10-05', disposal_entry_id: ENTRY, proceeds_minor: 0, wdv_minor: 0 }) }));
  fits('GET /assets: the row, its method not chosen yet', shapeOf('GET /api/books/assets').properties.assets.items, Object.assign({}, asset, { method: null, needs_method: true, life_years: null, rate_pct: null, wdv_minor: 0 }));
  const added = shapeOf('POST /api/books/assets').properties.asset;
  ok('POST /assets: the row it answers may carry created_at and need not carry entity', 'created_at' in added.properties && !added.required.includes('entity'), JSON.stringify(added.required));
  ok('control: a key no one listed is still refused', faults(DISPOSE, Object.assign({}, again, { asset: Object.assign({}, asset, { secret: 1 }) })).length > 0);

  console.log('\nCRM-205 · a supplier\'s catalogue, whole, through the real route');
  const app = express();
  app.use('/api/relationships', require(path.join(API, 'routes', 'relationships')));
  const server = app.listen(0);
  allow.forgetDropped();
  const reply = await kit.call(server.address().port, 'GET', '/api/relationships/suppliers/' + SUPPLIER + '/catalogue');
  ok('the shop on my supplier list answers its item with name and price', reply.status === 200 && reply.body.items && reply.body.items.length === 1 && reply.body.items[0].item_data.price === 50, JSON.stringify(reply.body).slice(0, 300));
  ok('the answer has the shop, the lines and the hidden counts the screen reads', reply.body.shop && Array.isArray(reply.body.lines) && reply.body.unpriced_hidden === 0, JSON.stringify(Object.keys(reply.body)));
  ok('no key of it is outside the closed shape', allow.droppedKeys().length === 0, JSON.stringify(allow.droppedKeys()));
  fits('…and it fits the shape whole', shapeOf('GET /api/relationships/suppliers/:supplier_entity_id/catalogue'), reply.body);
  server.close();
  done();
})().catch((e) => { console.error(e); process.exitCode = 1; });
