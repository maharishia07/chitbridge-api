'use strict';
// @type: unit
// @guard
/**
 * tests/movein-firm-door-guard.test.cjs — MOVE-IN SLICE 2 guard (offline, no database): the firm seat reaches EXACTLY two move-in doors (preflight, preview), the import and the imports list stay closed to an adviser, the auditor reaches none,
 * the owner gate admits the dry run only through the ONE firm-door input (lib/books-may firmDoor), and the proof stamp is set in the proof store, never read from a body.
 * Each check fails when its guard is removed (the guard is named in the line).
 * CARD      23-connectors-and-integrations/xero-quickbooks-myob
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const front = require('../middleware/books-grant');
const may = require('../lib/books-may');

const req = (method, fullPath) => { const cut = '/api/books'; return { method, baseUrl: cut, path: fullPath.slice(cut.length) || '/', query: {}, headers: {} }; };
const listed = (role, method, fullPath) => front.listedFor(role, req(method, fullPath));
let n = 0;
const check = (what, fn) => { fn(); n++; console.log('  ok   ' + what); };

check('MOVEIN_DRY_DOORS is exactly preflight and preview (a third door must be named here and in the PR)', () => {
  assert.deepStrictEqual([...front.MOVEIN_DRY_DOORS].sort(), ['POST /api/books/move-in/preflight', 'POST /api/books/move-in/preview']);
});
check('an adviser reaches preflight and preview (with or without a trailing slash)', () => {
  for (const door of ['/api/books/move-in/preflight', '/api/books/move-in/preview', '/api/books/move-in/preview/']) assert.strictEqual(listed('adviser', 'POST', door), true, door);
});
check('an adviser does NOT reach the import, the imports list, a case variant or an encoded variant (moveInDryDoor, exact match)', () => {
  assert.strictEqual(listed('adviser', 'POST', '/api/books/move-in/import'), false);
  assert.strictEqual(listed('adviser', 'GET', '/api/books/move-in/imports'), false);
  assert.strictEqual(listed('adviser', 'GET', '/api/books/move-in/preview'), false);
  assert.strictEqual(listed('adviser', 'POST', '/api/books/move-in/Preview'), false);
  assert.strictEqual(listed('adviser', 'POST', '/api/books/move-in/%70review'), false);
});
check('the auditor reaches no move-in door', () => {
  for (const door of ['/api/books/move-in/preflight', '/api/books/move-in/preview', '/api/books/move-in/import']) assert.strictEqual(listed('auditor', 'POST', door), false, door);
});
check('the owner gate admits the dry run only through firmDoor, set by the front (never by a header or body)', () => {
  assert.strictEqual(may.ownerAct({ identity: { parent_entity_id: 'x', acting_preset: 'adviser' }, acting_movein_dry: true }, 'POST'), true);
  assert.strictEqual(may.ownerAct({ identity: { parent_entity_id: 'x', acting_preset: 'adviser' }, headers: { 'x-movein-dry': '1' }, body: { acting_movein_dry: true } }, 'POST'), false);
  assert.strictEqual(may.ownerAct({ identity: { parent_entity_id: 'x', acting_preset: 'adviser' } }, 'POST'), false);
});
check('the flag is set only in middleware/books-grant (grep: no route or lib sets it)', () => {
  const root = path.join(__dirname, '..');
  const setters = [];
  for (const dir of ['routes', 'lib', 'middleware']) for (const file of fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.js'))) {
    if (/acting_movein_dry\s*=[^=]/.test(fs.readFileSync(path.join(root, dir, file), 'utf8'))) setters.push(dir + '/' + file);
  }
  assert.deepStrictEqual(setters, ['middleware/books-grant.js']);
});
check('the proof store stamps imported_by itself, after the proof is built (move-in-proof.store)', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'lib', 'move-in-proof.js'), 'utf8');
  assert.ok(/Object\.assign\(\{\}, rec\.proof, \{ imported_by: importedBy_\(\) \}\)/.test(text));
});
console.log('\n' + n + ' passed, 0 failed');
