// @guard
'use strict';
/**
 * tests/movein-assumed-links-older-file-1219.test.cjs — a GL file OLDER than files already moved in says so (lane movein-order-free-1219).
 * Made-up figures. Three files by quarter: F1 Jul (invoice 100.00 + receipt 100.00), F2 Oct (invoice 200.00 + receipt 200.00), F3 Jan (invoice 50.00 + receipt 50.00). Contact A.
 * The note is ONE sentence, only when a link was guessed, only when the file's own new debtors rows are strictly earlier than the latest day already in.
 *   order F1,F2,F3 (oldest first): no note on any file · order F3,F2,F1 (newest first): F2 and F1 each get the note, F3 (first) none
 *   a re-imported file (no new refs) · a file with no dated rows · the same day · no link guessed: no note
 * It goes red when: the strict compare turns loose (same day notes) · a null day compares as earlier · a re-import notes · the note is said with no link guessed.
 */
process.env.NODE_ENV = 'test';
const assert = require('assert');
const Assumed = require('../lib/move-in-assumed-links');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const F = {
  F1: [['inv', 'I1', '2026-07-01', 10000], ['pay', 'R1', '2026-07-05', 10000]],
  F2: [['inv', 'I2', '2026-10-01', 20000], ['pay', 'R2', '2026-10-05', 20000]],
  F3: [['inv', 'I3', '2027-01-01', 5000], ['pay', 'R3', '2027-01-05', 5000]]
};
const eventsOf = (files) => files.flatMap((name, at) => F[name].map(([kind, ref, day, amount], i) => ({ kind, party_id: 'A', ref, day, amount, seq: at * 10 + i })));
const plan = (world) => Assumed.planAssumed(world, 'AUD');
/** load the files one after another as applyLedger does: a snapshot BEFORE, the world AFTER, the note from both → which files got the note */
function run(order) {
  return order.map((name, at) => {
    const prior = eventsOf(order.slice(0, at)), world = eventsOf(order.slice(0, at + 1));
    const before = at ? { latest: prior.map((one) => one.day).sort().pop(), refs: new Set(prior.map((one) => one.ref)) } : { latest: null, refs: new Set() };
    return Assumed.olderFileNote(before, world, plan(world)) !== null;
  });
}
eq(run(['F1', 'F2', 'F3']), [false, false, false], 'oldest first: no note');
eq(run(['F3', 'F2', 'F1']), [false, true, true], 'newest first: the 2nd and 3rd file are older than what is in');
const world = eventsOf(['F1', 'F2']);
eq(Assumed.olderFileNote({ latest: '2026-10-05', refs: new Set(world.map((one) => one.ref)) }, world, plan(world)), null, 're-imported file: nothing new, no note');
const same = [{ kind: 'inv', party_id: 'A', ref: 'S1', day: '2026-10-05', amount: 1000, seq: 0 }, { kind: 'pay', party_id: 'A', ref: 'S2', day: '2026-10-05', amount: 1000, seq: 1 }];
eq(Assumed.olderFileNote({ latest: '2026-10-05', refs: new Set() }, same, plan(same)), null, 'the same day is not older');
const undated = [{ kind: 'inv', party_id: 'A', ref: 'U1', day: null, amount: 1000, seq: 0 }, { kind: 'pay', party_id: 'A', ref: 'U2', day: null, amount: 1000, seq: 1 }];
eq(Assumed.olderFileNote({ latest: '2026-10-05', refs: new Set() }, undated, plan(undated)), null, 'no dates: no note');
const lone = [{ kind: 'inv', party_id: 'A', ref: 'L1', day: '2026-01-01', amount: 1000, seq: 0 }];
eq(Assumed.olderFileNote({ latest: '2026-10-05', refs: new Set() }, lone, plan(lone)), null, 'no link guessed: no note');
eq(Assumed.olderFileNote(null, world, plan(world)), null, 'no snapshot (accrual shop): no note');
const first = eventsOf(['F1']);
assert.ok(/^This file is older than ones already in; the guessed links were made without it/.test(Assumed.olderFileNote({ latest: '2027-01-05', refs: new Set() }, first, plan(first)))); n++;
console.log('movein-assumed-links-older-file-1219: ' + n + ' checks passed');
