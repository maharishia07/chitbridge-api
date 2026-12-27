#!/usr/bin/env node
// @type: unit
// @guard
/**
 * books-actions-queue-accountant-1222.test.cjs - path check run 2 (22 Dec 2026), red E: the shop's own accountant seat READS the approval queue (GET /api/books-actions), nothing more.
 *
 * OWNS      the proof, seat by seat, of both directions: ALLOWED the owner and the shop's accountant seat (an actor of the shop with hat manager who can edit: the seat that may already
 *           PREPARE into this queue) read the list: 200; REFUSED the same seat is 403 on one action (GET /:id), on review, on return and on accept; a plain staff member (no manager hat)
 *           and a device key stay 403 on the list; and the queue is read for the accountant with owner:false, so a held pay run's body (PPL-68, viewOf) stays closed to it while the owner's read keeps owner:true.
 * CALLED BY CI (T1). No database, no network: lib/books-action listActions is a recorder, the gates are the REAL routes/books-actions.js.
 * NOT PROVED HERE (listActions is a recorder): that the read WRITES nothing for this seat. That is tests/books-actions-queue-read-nowrite-1222.realstack.cjs, on the real lib and a real database.
 * FLOW      seat -> real route gate -> recorded actor -> asserts on status and on actor.owner
 * CARD      04-network/ACC-176B-ADVISER-REQUIREMENT
 */
'use strict';
const path = require('path');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const HERE = path.join(__dirname, '..');
const { harness, SHOP, OWNER, STAFF } = require('./lib/problem-world.cjs');

const MOUNT = '/api/books-actions';
const ACTION_ID = '66666666-6666-4666-8666-666666666666';
const ACCOUNTANT = Object.assign({}, STAFF, { hat: 'manager', access_level: 'editor', whole_entity: true /* requirement 21: the accountant holds the whole business */, display_name: 'Shop accountant' });
const lab = harness({ here: HERE, mounts: [MOUNT], routeFiles: { [MOUNT]: 'routes/books-actions.js' }, legacyFile: path.join(HERE, 'docs', 'contracts', 'api-legacy.json'), inherited: () => false, notFrozen: () => true });
const { check, world } = lab;

(async () => {
  lab.installStubs();
  const actions = require(path.join(HERE, 'lib', 'books-action.js'));
  const asked = [];
  actions.listActions = async (store, query, actor) => { asked.push(actor); return { actions: [], total: 0, page: 1, limit: 100 }; };
  const ledger = require(path.join(HERE, 'lib', 'books.js'));
  const country = require(path.join(HERE, 'lib', 'country-setup.js'));
  country.gate = async () => undefined;
  ledger.settingOf = async () => ({ entity_id: SHOP, enabled: true, walkin_grain: 'day', fy_start_month: 4, functional_currency: 'INR', country: 'IN', pack_version: '1', timezone: 'Asia/Kolkata' });
  const router = require(path.join(HERE, 'routes', 'books-actions.js'));
  const server = lab.appOf([{ mount: MOUNT, router }]).listen(0);
  const port = server.address().port;
  let attempt = 0;
  const play = (method, url, body, who, setup) => {
    Object.assign(world, { realAuth: false, asKey: false, db: 'ok', who, sqlRows: null }, setup);
    return lab.send(port, method, url, body && Object.assign({ store_id: SHOP }, body), undefined, { 'idempotency-key': 'attempt-' + ++attempt });
  };

  let a = await play('GET', MOUNT + '?limit=100&page=1', undefined, OWNER);
  check('the owner reads the queue: 200, read as the owner (owner true)', a.status === 200 && asked.length === 1 && asked[0].owner === true, [a.status, asked[0]]);
  a = await play('GET', MOUNT + '?limit=100&page=1', undefined, ACCOUNTANT);
  check('the shop accountant seat reads the queue: 200', a.status === 200, a.text);
  check('...and is read as NOT the owner (owner false): a held pay run body stays closed (PPL-68)', asked.length === 2 && asked[1].owner === false, asked[1]);
  a = await play('GET', MOUNT + '?limit=100&page=1', undefined, STAFF);
  check('a plain staff member (no manager hat) is still 403 ACTION_NOT_FOR_YOU on the list', a.status === 403 && a.json && a.json.code === 'ACTION_NOT_FOR_YOU', [a.status, a.json && a.json.code]);
  a = await play('GET', MOUNT + '?limit=100&page=1', undefined, ACCOUNTANT, { asKey: true });
  check('a device key is still refused on the list', a.status === 403, a.status);
  a = await play('GET', MOUNT + '/' + ACTION_ID, undefined, ACCOUNTANT);
  check('the accountant seat is still 403 on ONE action (GET /:id is not widened)', a.status === 403 && a.json && a.json.code === 'ACTION_NOT_FOR_YOU', [a.status, a.json && a.json.code]);
  a = await play('POST', MOUNT + '/' + ACTION_ID + '/review', { body_hash: 'x' }, ACCOUNTANT);
  check('...and 403 on review', a.status === 403, a.status);
  a = await play('POST', MOUNT + '/' + ACTION_ID + '/return', { body_hash: 'x', reason: 'no' }, ACCOUNTANT);
  check('...and 403 on return', a.status === 403, a.status);
  a = await play('POST', MOUNT + '/' + ACTION_ID + '/accept', { body_hash: 'x', total_minor: 1, currency: 'INR' }, ACCOUNTANT);
  check('...and 403 on accept (the owner only)', a.status === 403, a.status);
  check('only the two allowed reads reached the queue', asked.length === 2, asked.length);
  server.close();
  console.log('\n  ' + lab.count.passed + ' checks, ' + lab.count.failed + ' failed');
  process.exitCode = lab.count.failed ? 1 : 0;
})().catch((failure) => {
  console.log('  FAIL  the test itself failed: ' + (failure && failure.stack ? failure.stack.split('\n').slice(0, 4).join(' | ') : failure));
  process.exitCode = 1;
});
