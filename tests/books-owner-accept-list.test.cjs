#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/books-owner-accept-list.test.cjs — ACC-447: what waits for the OWNER's OK includes an adviser's action nobody reviewed (DECISIONS 19 Nov, RC-9/10: review is never enforced, the owner may accept it and the record says so).
 * OWNS      the one decision lib/books-action-queue.statesOf and its three readers: the owner's list (GET /api/books-actions?state=waiting_accept), the To-do row entries_to_ok and the Home count (waitingForOwner): reviewed, not reviewed,
 *           self-reviewed, returned, withdrawn, accepted, the shop's own staff's held entry, another shop's action, a firm person's lists (unchanged), an auditor's list (unchanged), the pay run body (never opened to a non-owner), nothing counted twice.
 * CALLED BY scripts/guards.cjs · CI. No database, no network: a fake handle answers the queue's SQL with the same rule the SQL states (the real SQL runs on sit-au: tests/shop-bookkeeper-approves.realstack.cjs).
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.DATABASE_URL = '';
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const HERE = path.join(__dirname, '..');
const standIn = (relative, exported) => {
  const file = require.resolve(path.join(HERE, relative));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exported };
};
standIn('lib/schema', { hasColumn: async () => true, hasTable: async () => true });
standIn('lib/books-grant', { liveById: async () => true, endedSql: () => 'false', endedReasonSql: () => "''" }); /* the owner opening the queue first closes what an ended grant left open: none here */

const SHOP = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222', GRANT = '33333333-3333-4333-8333-333333333333';
const id = (n) => '00000000-0000-4000-8000-00000000000' + n;
const RUN = { kind: 'pay_run', period_to: '2026-12-06', paste: 'Name\tGross\nAva Quill\t700' };
let stepNo = 0;
const step = (action, kind, extra) => Object.assign({ step_id: ++stepNo, action_id: id(action), store: SHOP, step: kind, kind: 'journal', body: { lines: [] }, body_hash: 'h' + action, total_minor: 1000, currency: 'INR', action_ref: 'r' + action, actor_identity_id: 'maker', actor_name: 'Maker', firm_name: 'Firm', role: 'adviser', reason: null, grant_id: GRANT, entry_id: null, at: '2026-12-01T00:00:00Z' }, extra);
const ROWS = [
  step(1, 'prepared'), /* an adviser's action nobody reviewed */
  step(2, 'prepared'), step(2, 'reviewed', { actor_identity_id: 'colleague', role: 'reviewer' }), /* reviewed by a colleague */
  step(3, 'prepared'), step(3, 'reviewed', { reason: 'self_reviewed' }), /* self-reviewed */
  step(4, 'prepared'), step(4, 'returned', { role: 'owner', grant_id: null }), /* returned */
  step(5, 'prepared'), step(5, 'withdrawn'), /* withdrawn */
  step(6, 'prepared'), step(6, 'accepted', { role: 'owner', grant_id: null }), /* accepted */
  step(7, 'prepared', { role: 'staff', grant_id: null, actor_identity_id: 'bookkeeper' }), /* the shop's own staff's held entry */
  step(8, 'prepared', { store: OTHER }), /* another shop's adviser action */
  step(9, 'prepared', { kind: 'event', body: RUN, total_minor: 70000 }) /* an adviser's pay run nobody reviewed */
];
/** the queue's SQL rule in JS: a head is the `prepared` step of this store; its latest step reads `reviewed` when it is still `prepared` and the role has no review step (staff, auditor); it is kept when that is one of the asked states */
function headsOf(params) {
  const [store, states, mine, grant] = params;
  const latest = (head) => {
    const all = ROWS.filter((row) => row.action_id === head.action_id);
    const last = all[all.length - 1];
    return last.step === 'prepared' && NO_REVIEW.includes(head.role) ? 'reviewed' : last.step;
  };
  return ROWS.filter((row) => row.step === 'prepared' && row.store === store && (!mine || row.actor_identity_id === mine) && (!grant || row.grant_id === grant) && (!states || states.includes(latest(row)))).reverse();
}
const fakeHandle = {
  query: async (sql, params) => {
    const text = String(sql);
    if (/count\(\*\)::int AS n FROM books_action_step p/.test(text)) return { rows: [{ n: headsOf(params).length }], rowCount: 1 };
    if (/SELECT p\.action_id FROM books_action_step p/.test(text)) {
      const cut = /LIMIT (\d+) OFFSET (\d+)/.exec(text); /* the page is in the query's own text */
      if (!cut) throw new Error('the page read asks for no LIMIT and OFFSET');
      return { rows: headsOf(params).slice(Number(cut[2]), Number(cut[2]) + Number(cut[1])).map((head) => ({ action_id: head.action_id })), rowCount: 1 };
    }
    if (/FROM books_action_step WHERE store = \$1 AND action_id = ANY/.test(text)) return { rows: ROWS.filter((row) => row.store === params[0] && params[1].includes(row.action_id)), rowCount: 1 };
    return { rows: [], rowCount: 0 };
  }
};
standIn('db', { withEntity: async (store, run) => run(fakeHandle), queryAs: async () => ({ rows: [] }) });
const action = require(path.join(HERE, 'lib', 'books-action'));
const NO_REVIEW = action.NO_REVIEW_ROLES; /* read only after the db stand-in: loading the books first would cache the real db */
const queue = require(path.join(HERE, 'lib', 'books-action-queue'));
const NO_REVIEW_ROLES = action.NO_REVIEW_ROLES;

let checks = 0;
const same = (actual, expected, why) => {
  checks++;
  assert.deepStrictEqual(actual, expected, why);
};
const nums = (list) => list.actions.map((view) => Number(view.action_id.slice(-1))).sort((a, b) => a - b);
const OWNER = { identity_id: 'owner', owner: true };
const FIRM = { identity_id: 'firm', grant_id: GRANT };
const AUDITOR = { identity_id: 'auditor', owner: false };

(async () => {
  same(NO_REVIEW_ROLES, NO_REVIEW, 'the rig reads the same no-review roles as the books');
  const ownerAccept = await action.listActions(SHOP, { state: 'waiting_accept' }, OWNER);
  same(nums(ownerAccept), [1, 2, 3, 7, 9], "the owner waits on: not reviewed (1), reviewed (2), self-reviewed (3), the staff entry (7), the unreviewed pay run (9); not returned, withdrawn, accepted or another shop's");
  same(ownerAccept.total, 5, 'the total is the same five');
  const view = (list, n) => list.actions.find((one) => one.action_id === id(n));
  same([view(ownerAccept, 1).state, view(ownerAccept, 1).review, view(ownerAccept, 1).review_state], ['waiting_review', 'not_reviewed', 'not_reviewed'], 'an unreviewed row keeps its TRUE state and says not_reviewed');
  same([view(ownerAccept, 2).state, view(ownerAccept, 2).review], ['waiting_accept', 'reviewed'], 'a reviewed row is as before');
  same(view(ownerAccept, 3).review, 'self_reviewed', 'self-reviewed says so');
  same([view(ownerAccept, 7).state, view(ownerAccept, 7).review], ['waiting_accept', 'not_reviewed'], 'the staff entry: waiting_accept, no review step');

  same(nums(await action.listActions(SHOP, { state: 'waiting_accept' }, FIRM)), [2, 3], 'a firm person asking waiting_accept: only its reviewed ones, as before');
  same(nums(await action.listActions(SHOP, { state: 'waiting_review' }, FIRM)), [1, 9], 'a firm person asking waiting_review: as before');
  same(nums(await action.listActions(SHOP, { state: 'waiting_review' }, OWNER)), [1, 9], 'the owner asking waiting_review: as before');
  same(nums(await action.listActions(SHOP, { state: 'waiting_accept' }, AUDITOR)), [2, 3, 7], 'an auditor (not the owner seat): as before');
  same(nums(await action.listActions(SHOP, {}, OWNER)), [1, 2, 3, 7, 9], 'the default open list: as before');
  same(nums(await action.listActions(SHOP, { state: 'returned' }, OWNER)), [4], 'returned: as before');

  const todo = await queue.waitingForOwner(fakeHandle, SHOP, 50);
  const home = await queue.waitingForOwner(fakeHandle, SHOP, 1);
  same([todo.total, home.total, ownerAccept.total], [5, 5, 5], 'the To-do count, the Home count and the owner list total are ONE number');
  same(nums(todo), [1, 2, 3, 7, 9], 'the To-do row lists the same actions');
  same(home.actions.length, 1, 'the limit cuts the rows, never the count');
  same(view(todo, 1).review, 'not_reviewed', 'the To-do item can say not reviewed');
  same(view(todo, 9).body, null, 'the To-do read never opens a held pay run body');
  same(view(ownerAccept, 9).body, RUN, 'the owner seat reads it (the gate is viewOf, not the list)');
  same(view(await action.listActions(SHOP, { state: 'waiting_accept' }, AUDITOR), 7).body.lines, [], 'an auditor still reads the ordinary body (unchanged)');

  const source = (relative) => fs.readFileSync(path.join(HERE, relative), 'utf8');
  same(/waitingForOwner\(handle, entity, 50\)/.test(source('lib/books-todo.js')), true, 'the To-do reads the one queue helper');
  same(/waitingForOwner\(handle, entity, 1\)/.test(source('lib/home-waiting.js')), true, 'the Home line reads the one queue helper');
  same(/state: item\.state, review: item\.review/.test(source('lib/books-todo.js')), true, 'the To-do item carries the true state and the review word');
  console.log('ok  books-owner-accept-list: ' + checks + ' checks');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
