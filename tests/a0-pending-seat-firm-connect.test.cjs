#!/usr/bin/env node
// @type: contract
// @guard
/**
 * a0-pending-seat-firm-connect.test.cjs — A0-3: a seat whose token was minted with no real first sign-in stays status 'pending'.
 * OWNS      the proof that a firm ask naming a pending business (by handle, by bridge id or by node id) gets the same 404 (status, code, message) as an unknown one
 *           (no enumeration), that the true reason is only logged, that an active handle is found, and that a handle matching a pending AND an active identity finds the active one.
 * CALLED BY scripts/guards.cjs · CI. No database: a stand-in pool that honours the ORDER BY the service asks for.
 * FLOW      stub pool → src/services/network.requestConnect → thrown refusal compared
 * MIN       contract - same refusal for pending and unknown on every path; active found; active beats pending
 * CARD      04-network/connections-and-invitations
 */
'use strict';
const path = require('path');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const ROOT = path.join(__dirname, '..');
const ACTOR = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', bridge_id: 'CBFIRM0001', path: 'CBFIRM0001' };
const HANDLES = {
  pendingseat: [{ identity_id: 'p1', status: 'pending' }],
  activeseat: [{ identity_id: 'a1', status: 'active' }],
  twinseat: [{ identity_id: 'p2', status: 'pending' }, { identity_id: 'a2', status: 'active' }]
};
const NODES = { 'n-pend': { id: 'n-pend', bridge_id: 'CBPEND0001', path: 'CBPEND0001' } };
const STATUS = { CBPEND0001: 'pending' };
const run = async (sql, params) => {
  const first = String((params || [])[0] || '');
  if (/from identities\s+where \(lower\(user_id\)/i.test(sql)) {
    const found = (HANDLES[first.toLowerCase()] || []).slice();
    if (/order by \(status = 'active'\) desc/i.test(sql)) found.sort((x, y) => (y.status === 'active') - (x.status === 'active'));
    return { rows: /limit 1/i.test(sql) ? found.slice(0, 1) : found };
  }
  if (/from identities where upper\(bridge_id\)/i.test(sql)) return { rows: STATUS[first.toUpperCase()] ? [{ status: STATUS[first.toUpperCase()] }] : [] };
  if (/from cb_entity where id *= *\$1/i.test(sql)) return { rows: NODES[first] ? [NODES[first]] : [] };
  return { rows: [] };
};
const stub = { query: run, connect: async () => ({ query: run, release() {} }) };
const dbPath = require.resolve(path.join(ROOT, 'db'));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: run, pool: stub, withTx: async (f) => f(stub), withEntity: async (i, f) => f(stub) } };
const srcDb = require.resolve(path.join(ROOT, 'src', 'db'));
require.cache[srcDb] = { id: srcDb, filename: srcDb, loaded: true, exports: { pool: stub, withTx: async (f) => f(stub) } };
const logs = [];
const logPath = require.resolve(path.join(ROOT, 'lib/logger'));
const real = require(logPath);
require.cache[logPath].exports = Object.assign({}, real, { info: (m, c) => logs.push([m, c]) });
const net = require(path.join(ROOT, 'src/services/network'));
const refusal = (body) =>
  net.requestConnect(Object.assign({ type: 'agency' }, body), ACTOR).then(
    () => null,
    (e) => ({ status: e.status, code: e.code, message: e.message })
  );
let failed = 0;
let checks = 0;
const check = (label, ok, detail) => {
  checks++;
  if (!ok) failed++;
  console.log((ok ? 'ok   ' : 'FAIL ') + label + (ok ? '' : ' :: ' + JSON.stringify(detail)));
};
(async () => {
  const pend = await refusal({ childHandle: 'pendingseat' });
  const unk = await refusal({ childHandle: 'nobodyhere' });
  check('both refused with 404 CHILD_NOT_FOUND', !!pend && !!unk && pend.status === 404 && pend.code === 'CHILD_NOT_FOUND', [pend, unk]);
  check('pending and unknown answer byte-identically', JSON.stringify(pend) === JSON.stringify(unk), [pend, unk]);
  check('the answer never names the reason', !!pend && !/pending/i.test(pend.message), pend);
  check('the true reason is logged (pending and unknown)', logs.some(([, c]) => c && c.reason === 'not_active:pending') && logs.some(([, c]) => c && c.reason === 'unknown_handle'), logs);
  const byId = await refusal({ childId: 'n-pend' });
  check('the node-id path refuses a pending seat the same way', JSON.stringify(byId) === JSON.stringify(unk), byId);
  check('an active handle is found', (await net.identityOfHandle('activeseat')) === 'a1', null);
  check('a pending row never hides an active one', (await net.identityOfHandle('twinseat')) === 'a2', null);
  console.log(checks + ' checks, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
