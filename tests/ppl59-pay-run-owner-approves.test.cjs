#!/usr/bin/env node
// @guard
// @type: unit
/**
 * tests/ppl59-pay-run-owner-approves.test.cjs — PPL-59: the flag pay_run_owner_approves holds ONLY a pay run for the shop's Bookkeeper (lib/books-approval.heldGate, the ONE predicate heldHere). No database: the real gate, the setting and the queue writer swapped.
 * OWNS      flag off: the Bookkeeper's pay run goes on (posts) · flag on: it answers 202 held, nothing posted · an ordinary event, and the owner, are not held by it · a staff seat gets no pay facts on GET /api/entities/policy, nothing read · the gate source still carries the predicate (the test fails if it is removed)
 * CALLED BY scripts/guards.cjs · CI
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.DATABASE_URL = '';
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const HERE = path.join(__dirname, '..');
const SHOP = '11111111-1111-4111-8111-111111111111';
const seat = () => ({ identity_id: '44444444-4444-4444-8444-444444444444', parent_entity_id: SHOP, identity_type: 'actor', display_name: 'Ravi Books', access_level: 'editor', whole_entity: true, can_see_costs: true, hat: 'manager' });
const OWNER = { identity_id: SHOP, identity_type: 'entity', display_name: 'Test shop' };
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n         ' + String((e && e.message) || e).slice(0, 400)); } };
const world = { flags: {}, held: [], readCalls: 0 };
require(path.join(HERE, 'lib', 'policy')).get = async () => world.flags;
require(path.join(HERE, 'lib', 'books-action')).prepareAction = async (entity, maker, input) => { world.held.push(input); return { state: 'waiting_accept', entry: null }; };
const approval = require(path.join(HERE, 'lib', 'books-approval'));
const payPolicy = require(path.join(HERE, 'lib', 'policy-payroll'));
require(path.join(HERE, 'db')).readBatch = async (entity, identity, queries) => { world.readCalls++; return queries.map((query) => ({ rows: /ledger_account/.test(query.text) ? [{ role: 'wages', code: '5100', name: 'Wages' }, { role: 'payg_withholding_payable', code: '2220', name: 'PAYG withholding payable' }, { role: 'wages_payable', code: '2230', name: 'Wages payable' }] : [{ pack_version: '1.0.8' }] })); };
const paySettings = require(path.join(HERE, 'lib', 'pay-settings'));
const PAY_RUN = { kind: 'pay_run', gross: 100, period_to: '2026-12-14' };
async function through(identity, body) {
  const req = { identity, body, params: {}, books: { enabled: true }, headers: {}, get: () => null };
  const out = { nexted: false, status: null, body: null };
  const res = { status(c) { out.status = c; return res; }, json(p) { out.body = p; return res; }, setHeader() {}, type() { return res; }, send(p) { out.body = p; return res; } };
  await approval.heldGate('event', (err) => ({ status: 500, code: 'X', detail: String(err) }))(req, res, () => { out.nexted = true; });
  return out;
}
(async () => {
  console.log('\nPPL-59 pay run owner approves');
  await t('flag off: the Bookkeeper pay run goes on and posts (not held)', async () => {
    world.flags = { pay_run_owner_approves: 'off' }; world.held = [];
    const out = await through(seat(), PAY_RUN);
    assert.strictEqual(out.nexted, true);
    assert.strictEqual(world.held.length, 0);
  });
  await t('flag on: the Bookkeeper pay run answers 202 held, nothing posted', async () => {
    world.flags = { pay_run_owner_approves: 'on' }; world.held = [];
    const out = await through(seat(), PAY_RUN);
    assert.strictEqual(out.nexted, false);
    assert.strictEqual(out.status, 202);
    assert.strictEqual(world.held.length, 1);
    assert.strictEqual(world.held[0].body.kind, 'pay_run');
  });
  await t('flag on: an ordinary event is NOT held by it', async () => {
    world.flags = { pay_run_owner_approves: 'on' }; world.held = [];
    assert.strictEqual((await through(seat(), { kind: 'sale', amount_minor: 100 })).nexted, true);
    assert.strictEqual(world.held.length, 0);
  });
  await t('flag on: the owner own pay run goes on', async () => {
    world.flags = { pay_run_owner_approves: 'on' };
    assert.strictEqual((await through(OWNER, PAY_RUN)).nexted, true);
  });
  await t('GET /api/entities/policy: a staff seat gets no pay facts and nothing of them is read; the owner gets them', async () => {
    const policy = require(path.join(HERE, 'lib', 'policy')), was = policy.read;
    policy.read = async () => ({ flags: { pay_run_owner_approves: 'on' }, country: 'AU', asked: {} });
    const layer = require(path.join(HERE, 'routes', 'entities')).stack.find((item) => item.route && item.route.path === '/policy' && item.route.methods.get);
    const handler = layer.route.stack[layer.route.stack.length - 1].handle;
    const ask = async (identity) => {
      const out = { body: null };
      await handler({ identity, headers: {}, get: () => null, query: { with: 'pay' }, params: {} }, { json(p) { out.body = p; return this; }, status() { return this; }, setHeader() {}, type() { return this; }, send(p) { out.body = p; return this; } });
      return out.body;
    };
    try {
      world.readCalls = 0;
      assert.strictEqual((await ask(seat())).pay, undefined, 'a staff seat is refused the facts: no pay key');
      assert.strictEqual(world.readCalls, 0, 'nothing read for a staff seat');
      const owner = await ask(OWNER);
      assert.strictEqual(owner.flags.pay_run_owner_approves, 'on');
      assert.deepStrictEqual(owner.pay.accounts.map((row) => row.role), paySettings.ROLES);
    } finally { policy.read = was; }
  });
  await t('the reader is closed: only an explicit on holds; a missing or unknown value never does', () => {
    assert.strictEqual(payPolicy.payRunApproves({ pay_run_owner_approves: 'on' }), true);
    for (const flags of [null, {}, { pay_run_owner_approves: 'off' }, { pay_run_owner_approves: 'yes' }]) assert.strictEqual(payPolicy.payRunApproves(flags), false);
  });
  await t('an unreadable setting is refused, never let through: the pay run is not posted', async () => {
    const policy = require(path.join(HERE, 'lib', 'policy')), was = policy.get;
    policy.get = async () => { throw new Error('unavailable'); };
    try {
      const out = await through(seat(), PAY_RUN);
      assert.strictEqual(out.nexted, false);
      assert.ok(out.status >= 400);
    } finally { policy.get = was; }
  });
  await t('pay facts read: the three accounts a pay run posts to and the pack version', async () => {
    const out = await paySettings.read(SHOP, OWNER.identity_id);
    assert.deepStrictEqual(out.accounts.map((row) => row.role), paySettings.ROLES);
    assert.strictEqual(out.pack_version, '1.0.8');
  });
  await t('the gate source carries the one predicate (removing it is red)', () => {
    const src = fs.readFileSync(path.join(HERE, 'lib', 'books-approval.js'), 'utf8');
    assert.ok(/payRunApproves\(flags\) && bodies\.some\(\(body\) => isPersonal\(kind, body\)\)/.test(src)); /* FW24-W01: the one rule (heldAmong) the single door and the batch door both read */
    assert.ok(/const heldHere = \(req, entity, kind, body\) => heldAmong\(req, entity, kind, \[body\]\);/.test(src));
    assert.ok(/await heldHere\(req, entity, kind, body\)/.test(src));
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
