#!/usr/bin/env node
// @type: contract
// @guard
/**
 * network-tree.test.cjs — lib/network-tree: a loop is refused, and a member's branch moves under its new parent (NET-93).
 * OWNS      one check per rule of refuseCycle, reRootGuard and joinTree.
 * CALLED BY scripts/guards.cjs · CI. No database: a stand-in client that answers each statement and keeps what was written.
 * FLOW      stand-ins → the real lib/network-tree → each answer, write or refusal compared
 * MIN       unit-per-rule - each rule has its own check; refusal-path - every refusal is named by its code; fail-closed - a refused join moves nothing
 * CARD      04-network/connections-and-invitations
 */
'use strict';
const path = require('path');
const { treeDoor } = require(path.join(__dirname, '..', 'lib', 'network-tree'));

let failed = 0;
const check = (name, holds) => {
  if (!holds) failed++;
  console.log((holds ? 'ok   ' : 'FAIL ') + name);
};

let world = {};
const sent = [];
const client = {
  query: async (sql) => {
    sent.push(sql);
    if (/ as bad/.test(sql)) return { rows: [{ bad: world.bad, deep: world.deep }] };
    if (/from cb_entity where id/.test(sql)) return { rows: [world.child] };
    return { rows: [] };
  }
};
const tree = treeDoor({
  err: (status, message, code) => Object.assign(new Error(message), { status, code }),
  getById: async () => ({ id: 'p', path: 'P' }),
  hasLiveParent: async () => world.parented
});
const moved = () => sent.some((sql) => /^update cb_entity set path/.test(sql));

/** joined(change) → the code of the refusal or 'joined', for a free, claimed root child changed as asked */
async function joined(change) {
  world = Object.assign({ bad: false, deep: false, parented: false, child: { id: 'c', path: 'C', claimed: true } }, change);
  sent.length = 0;
  try {
    await tree.joinTree(client, { parent_id: 'p', child_id: 'c' });
    return 'joined';
  } catch (error) {
    return error.code;
  }
}

(async () => {
  check('a free, claimed root joins and its branch moves', (await joined({})) === 'joined' && moved());
  check('the one door is named before the move', sent.findIndex((sql) => /cb\.net_reroot/.test(sql)) < sent.findIndex((sql) => /^update cb_entity set path/.test(sql)));
  check('an unclaimed stub is refused and nothing moves', (await joined({ child: { id: 'c', path: 'C', claimed: false } })) === 'UNCLAIMED' && !moved());
  check('a child that already has a parent is refused and nothing moves', (await joined({ parented: true })) === 'HAS_PARENT' && !moved());
  check('a node already inside a tree is refused and nothing moves', (await joined({ deep: true })) === 'HAS_PARENT' && !moved());
  check('a loop is refused and nothing moves', (await joined({ bad: true })) === 'CYCLE' && !moved());
  world = { bad: false, deep: true };
  check('refuseCycle answers whether the child sits inside another tree', (await tree.refuseCycle(client, { path: 'P' }, { path: 'C' })).deep === true);
  process.exitCode = failed ? 1 : 0;
})();
