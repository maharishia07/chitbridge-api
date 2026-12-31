// @guard
'use strict';
/**
 * CARD  16-finance/bank-reconciliation-and-bank-rail
 * OWNER cb-settings · RISK personal-data
 * tests/bank-settings-route.test.cjs — the rules of the six Bank settings doors (routes/governance-bank-settings), one case each: the switch, who may see, who may change,
 * what reaches the library, a refusal in its own words, and fail closed when a read or the vault is unavailable. No database: lib/bank-accounts is a stand-in that notes each call.
 * Run: node tests/bank-settings-route.test.cjs
 */
const assert = require('./support/counted-assert.cjs');
const express = require('express');

const stand = (name, exported) => {
  const file = require.resolve(name);
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exported };
};
const world = { on: true, who: null, key: null, fails: null, calls: [] };
const act = (name, answer) => async (...args) => {
  world.calls.push([name, ...args]);
  if (world.fails) throw world.fails;
  return answer;
};
stand('../lib/bank-accounts', {
  on: () => world.on,
  list: act('list', { accounts: [] }),
  add: act('add', { account: {} }),
  change: act('change', { account: {} }),
  retire: act('retire', { account: {}, rules_off: 0 }),
  bringBack: act('bringBack', { account: {} }),
  remove: act('remove', { ref: 'acct-ref-0001' })
});

const mount = require('../routes/governance-bank-settings');
const { problem } = require('../lib/problem');
const { said, thrownAs, contract } = require('../lib/governance-contract');

const SHOP = '11111111-1111-4111-8111-111111111111';
const OWNER = { identity_id: SHOP, identity_type: 'entity' };
const STAFF = { identity_id: '66666666-6666-4666-8666-666666666666', parent_entity_id: SHOP, identity_type: 'actor', access_level: 'viewer' };
const ADD = { ref: 'new-ref-0001', name: 'Savings', account_no: '999988887777', bank_name: 'Test Bank' };
const ONE = '/bank-accounts/acct-ref-0001';
/* method, path, body, the library call it stands for */
const CHANGES = [['POST', '/bank-accounts', ADD, 'add'], ['PATCH', ONE, { name: 'Renamed' }, 'change'], ['POST', ONE + '/retire', {}, 'retire'], ['POST', ONE + '/bring-back', {}, 'bringBack'], ['DELETE', ONE, undefined, 'remove']];
const DOORS = [['GET', '/bank-accounts', undefined, 'list']].concat(CHANGES);

const auth = (req, res, next) => {
  req.identity = world.who;
  if (world.key) req.api_key = world.key;
  if (world.grant) req.acting_for_grant = true;
  next();
};
auth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;

async function main() {
  console.error = () => undefined; /* a 5xx is logged; the cases read the answer */
  const router = express.Router();
  mount(router, { auth, problem, said, thrownAs, checked: contract.checked });
  const app = express();
  app.use(express.json());
  app.use(router);
  const server = app.listen(0);
  server.unref(); /* a failed case ends the run; the open door does not hold it */
  const send = async (method, path, body, more) => {
    Object.assign(world, { on: true, who: OWNER, key: null, grant: false, fails: null, calls: [] }, more);
    const res = await fetch('http://127.0.0.1:' + server.address().port + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) };
  };

  for (const [method, path, body] of DOORS) {
    const off = await send(method, path, body, { on: false });
    assert.deepStrictEqual([off.status, world.calls.length], [404, 0], 'switched off, the door is closed and nothing is read: ' + method + ' ' + path);
  }

  let got = await send('GET', '/bank-accounts?show=acct-ref-0001');
  assert.deepStrictEqual([got.status, world.calls[0]], [200, ['list', SHOP, { show: 'acct-ref-0001' }]], 'the owner sees the list and may ask to see one number');
  got = await send('GET', '/bank-accounts?show=acct-ref-0001', undefined, { who: STAFF, grant: true });
  assert.deepStrictEqual([got.status, world.calls[0]], [200, ['list', SHOP, { show: '' }]], 'a reader the owner gave access sees the list, never a whole number');
  for (const more of [{ who: STAFF }, { key: { id: 'k1' } }]) {
    got = await send('GET', '/bank-accounts', undefined, more);
    assert.deepStrictEqual([got.status, world.calls.length], [403, 0], 'refused without the owner\'s leave, nothing read');
    assert.ok(got.text.includes('Ask the owner to see bank details.'), 'the refusal says whom to ask');
  }

  for (const [method, path, body, call] of CHANGES) {
    for (const more of [{ who: STAFF }, { key: { id: 'k1' } }]) {
      got = await send(method, path, body, more);
      assert.deepStrictEqual([got.status, world.calls.length], [403, 0], 'only the owner may change: ' + method + ' ' + path);
      assert.ok(got.text.includes('Ask the owner to change bank details.'), 'the refusal says whom to ask');
    }
    got = await send(method, path, body);
    assert.deepStrictEqual([got.status, world.calls[0][0], world.calls[0][1]], [call === 'add' ? 201 : 200, call, SHOP], 'the owner\'s act reaches the library for this shop: ' + call);
  }

  const kept = Object.assign(new Error('This account is retired. Bring it back first.'), { status: 409, code: 'BANK_ACCOUNT_RETIRED' });
  got = await send('PATCH', ONE, { name: 'Renamed' }, { fails: kept });
  assert.deepStrictEqual([got.status, got.json.code], [409, 'BANK_ACCOUNT_RETIRED'], 'the library\'s refusal keeps its status and code');
  assert.ok(got.text.includes('This account is retired. Bring it back first.'), 'and is said in its own words');

  const secret = 'relation "entity_profile" does not exist';
  for (const [method, path, body] of DOORS) {
    got = await send(method, path, body, { fails: new Error(secret) });
    assert.ok(got.status === 500 && !got.text.includes(secret) && !got.json.accounts, 'a failed read is refused, never answered as an empty list, and its cause is not said: ' + method + ' ' + path);
  }
  got = await send('GET', '/bank-accounts', undefined, { fails: Object.assign(new Error('vault unavailable'), { status: 503 }) });
  assert.ok(got.status === 503 && !got.json.accounts, 'a vault that is unavailable refuses the read');

  server.close();
  console.log('bank-settings-route: all cases passed');
}

main().catch((failure) => {
  console.log('FAIL bank-settings-route: ' + failure.message);
  process.exitCode = 1;
});
