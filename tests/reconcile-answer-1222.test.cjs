// @guard
/**
 * tests/reconcile-answer-1222.test.cjs — the GET /api/folders/reconcile answer is the same after REPORTS-DOC-DIRECTION-1 moved its helpers into lib/reconcile-answer.js.
 * OWNS      hand-computed figures for the answer: filed · unfiled · inbox vs bills · own and tree per folder · assigned/unassigned segments · reconciles · the discrepancy when a copy sits in a folder the shop cannot see · a parent loop (counted once, no throw) · no rows.
 * CALLED BY CI (tests/*.test.cjs)
 * FLOW      rows + folders + a measurer → reconcileAnswer → the figures the route sends
 */
'use strict';
const realAssert = require('assert');
let pass = 0;
/** assert that counts each check it passes (a failed one throws and ends the run red) */
const assert = new Proxy(realAssert, { get: (target, key) => (typeof target[key] === 'function' ? (...args) => { target[key](...args); pass++; } : target[key]) });
const { reconcileAnswer } = require('../lib/reconcile-answer');

const measureSeg = (list) => ({ n: list.length });
const track = { scope: 'task', direction: 'received' };
const row = (id, o) => Object.assign({ chit_id: id, folder_id: null, assigned_to_actor_id: null, doc_kind: null }, o);
const folderA = { folder_id: 'A', parent_id: null, name: 'A' };
const folderB = { folder_id: 'B', parent_id: 'A', name: 'B' };

/* hand-computed: r1 in A (assigned) · r2 in B · r3 an unfiled bill · r4 unfiled plain */
const rows = [row('r1', { folder_id: 'A', assigned_to_actor_id: 'p1' }), row('r2', { folder_id: 'B' }), row('r3', { doc_kind: 'bill_received' }), row('r4')];
const out = reconcileAnswer(track, rows, [folderA, folderB], measureSeg);
assert.deepStrictEqual(
  [out.scope, out.direction, out.total, out.unfiled, out.inbox, out.in_bills, out.filed, out.reconciles, out.discrepancy],
  ['task', 'received', 4, 2, 1, 1, 2, true, undefined]
);
assert.deepStrictEqual(out.folders, [
  { folder_id: 'A', parent_id: null, name: 'A', own: 1, tree: 2, segments: { n: 1, assigned: 1, unassigned: 0 } },
  { folder_id: 'B', parent_id: 'A', name: 'B', own: 1, tree: 1, segments: { n: 1, assigned: 0, unassigned: 1 } }
]);
assert.deepStrictEqual(out.overall, { n: 4, assigned: 1, unassigned: 3 });

/* a copy filed in a folder the shop cannot see: it does not reconcile, and says how many are missing */
const ghost = reconcileAnswer(track, [row('g1', { folder_id: 'ghost' })], [folderA], measureSeg);
assert.deepStrictEqual([ghost.filed, ghost.reconciles, ghost.discrepancy], [1, false, { filed: 1, sum_of_folders: 0, missing: 1 }]);

/* a parent loop is counted once, never followed round again */
const loop = reconcileAnswer(track, [row('l1', { folder_id: 'A' })], [{ folder_id: 'A', parent_id: 'B', name: 'A' }, { folder_id: 'B', parent_id: 'A', name: 'B' }], measureSeg);
assert.deepStrictEqual(loop.folders.map((item) => [item.folder_id, item.own, item.tree]), [['A', 1, 1], ['B', 0, 1]]);

/* fail-closed: an unfiled copy of an unknown document kind stays in the inbox, never in bills */
const unknownKind = reconcileAnswer(track, [row('u1', { doc_kind: 'unheard-of' })], [], measureSeg);
assert.deepStrictEqual([unknownKind.inbox, unknownKind.in_bills], [1, 0]);

/* nothing to count */
const empty = reconcileAnswer({ scope: 'order', direction: 'sent' }, [], [], measureSeg);
assert.deepStrictEqual([empty.total, empty.filed, empty.reconciles, empty.folders], [0, 0, true, []]);

console.log('\n' + pass + ' passed, 0 failed');
process.exitCode = 0;
