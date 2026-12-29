'use strict';
// @guard
/**
 * start-page-prefs.test.cjs — requirement 23: the start page and the Network view a LOGIN keeps (ui_prefs.start · ui_prefs.netview).
 *  - only an id on its closed list is stored; an address, a prototype word or an object is a 400 and writes nothing
 *  - the write is on the caller's OWN row (an employee's login keeps its own, never the shop's)
 *  - SECURITY 1: PATCH /profile writes the SHOP's row, so it refuses both keys (set or remove) before anything is written
 * Run: node tests/start-page-prefs.test.cjs   · no DB, no network (db stubbed).
 * CARD      20-settings-governance-and-plan/preferences-locale-appearance
 */
const path = require('path');
const API = path.join(__dirname, '..');

let writes = [];
const stub = (relative, make) => {
  const file = require.resolve(path.join(API, relative));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: make(require(file)) };
};
stub('db', (real) => Object.assign({}, real, {
  query: async (sql, params) => { writes.push({ sql: String(sql), params }); return { rows: [{ v: JSON.parse((params || ['{}'])[0]) }], rowCount: 1 }; }
}));
/* an employee's login: its own identity row 'actor-1' under the shop 'shop-1' */
const EMPLOYEE = { identity_id: 'actor-1', identity_type: 'actor', parent_entity_id: 'shop-1', access_level: 'editor' };
const authPath = require.resolve(path.join(API, 'middleware', 'auth'));
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: Object.assign(
  (req, res, next) => { req.identity = EMPLOYEE; next(); },
  { entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id, requireScope: () => (q, s, n) => n(), userOf: (r) => r.identity, forgetKey: () => {}, keyAlive: async () => true }) };

let pass = 0, fail = 0;
const t = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '   ' + extra : '')); } };

const express = require('express');
const prefs = require(path.join(API, 'lib', 'entities-prefs'));
const { saveProfile } = require(path.join(API, 'lib', 'entities-profile-save'));
const app = express();
app.use(express.json());
app.use('/api/entities', require(path.join(API, 'routes', 'entities')));

const BAD_STARTS = ['https://example.com', '//example.com', '/accounts.html', 'constructor', '__proto__', 'toString', 'settings', 'Bank', { id: 'bank' }];

async function prefsDoor(patch) {
  for (const id of prefs.START_PAGES) {
    const r = await patch({ start: id });
    t('start "' + id + '" is kept', r.status === 200 && writes.length === 1, r.status + ' ' + JSON.stringify(r.body));
  }
  for (const view of prefs.NET_VIEWS) {
    const r = await patch({ netview: view });
    t('netview "' + view + '" is kept', r.status === 200, r.status);
  }
  for (const bad of BAD_STARTS) {
    const r = await patch({ start: bad });
    t('start ' + JSON.stringify(bad) + ' is refused and nothing written', r.status === 400 && writes.length === 0, r.status);
  }
  const view = await patch({ netview: 'stock' });
  t('a view that is not on the list is refused', view.status === 400 && writes.length === 0, view.status);
  const own = await patch({ start: 'bank' });
  t('the write is on the login\'s own row, not the shop\'s', own.status === 200 && writes[0].params[1] === 'actor-1', JSON.stringify(writes[0] && writes[0].params));
  const removed = await patch({ start: '' });
  t('an empty start removes it', removed.status === 200 && writes[0].params[2].includes('start'), JSON.stringify(writes[0] && writes[0].params));
}

async function shopDoor() {
  for (const sent of [{ start: 'bank' }, { start: 'https://example.com' }, { netview: 'due' }, { start: null }, { netview: null, product_rows: [] }]) {
    writes = [];
    const refused = await saveProfile({ identity: EMPLOYEE, body: { ui_prefs: sent } }, {});
    t('PATCH /profile refuses ' + JSON.stringify(sent) + ' before any write', !!refused && refused.status === 400 && writes.length === 0, JSON.stringify(refused));
  }
  t('the business\'s own ui_prefs keys are not refused', prefs.loginKeyFault({ product_rows: ['stock'] }, true) === null);
}

const server = app.listen(0, '127.0.0.1', async () => {
  try {
    const patch = async (body) => {
      writes = [];
      const r = await fetch(`http://127.0.0.1:${server.address().port}/api/entities/me/prefs/ui`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };
    await prefsDoor(patch);
    await shopDoor();
  } catch (failure) {
    fail++;
    console.log('  FAIL threw: ' + (failure && failure.stack));
  }
  console.log(`\nstart-page-prefs: ${pass + fail} checks · ${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
  server.close();
});
