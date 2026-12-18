// @guard
/**
 * tests/crm-followup-input.test.cjs — the pure steps of lib/crm-followup-input.js (split out of lib/crm-followups.js, 19 Dec 2026). No database, no network.
 *
 * HAND-COMPUTED (each expectation is the rule's own sentence):
 *   interactionFields  a call needs a direction (in or out) · a note has none, whatever is sent · a kind outside the list is refused · a blank body is refused · a time more than a day ahead is refused · an unreadable time is refused
 *   tallyByAssignee    two due rows for one person and one for nobody count per person, today and late apart; the Unassigned bucket is the key ''
 *   staleRefusal       one follow-up reads "a follow-up", three read "3 follow-ups"; the status is 409 and the code STALE_FOLLOWUP
 *   ringsAgain         a snooze or a reopen puts the follow-up back on the bell; marking it done does not
 *   refusal            400 unless a status is given; the code only when one is given
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 * Run: node tests/crm-followup-input.test.cjs
 * CARD 08-crm/followups
 */
'use strict';
const assert = require('assert');
const input = require('../lib/crm-followup-input');
const KINDS = ['call', 'visit', 'message', 'note'];
let pass = 0;
const check = (what, fn) => {
  fn();
  pass++;
  console.log('  ok  ' + what);
};
const refusedWith = (fn, words) => assert.throws(fn, (e) => e.status === 400 && e.message === words);

check('a call with a direction and a body is taken, the body folded and trimmed', () => {
  const got = input.interactionFields({ kind: 'Call', direction: 'IN', body: '  Asked   for a   quote ', at: '2026-09-01T10:00:00Z' }, KINDS);
  assert.deepStrictEqual([got.kind, got.direction, got.body, got.at.toISOString()], ['call', 'in', 'Asked for a quote', '2026-09-01T10:00:00.000Z']);
});
check('a note has no direction, whatever is sent', () => {
  assert.strictEqual(input.interactionFields({ kind: 'note', direction: 'out', body: 'Prefers mornings' }, KINDS).direction, null);
});
check('a call with no direction, or a wrong one, is refused', () => {
  refusedWith(() => input.interactionFields({ kind: 'call', body: 'x' }, KINDS), 'Direction is in or out.');
  refusedWith(() => input.interactionFields({ kind: 'call', direction: 'sideways', body: 'x' }, KINDS), 'Direction is in or out.');
});
check('a kind outside the list, a blank body, and nothing at all are refused (fail closed)', () => {
  refusedWith(() => input.interactionFields({ kind: 'mail', direction: 'in', body: 'x' }, KINDS), 'Kind is call, visit, message or note.');
  refusedWith(() => input.interactionFields({ kind: 'note', body: '   ' }, KINDS), 'Write one line about it.');
  refusedWith(() => input.interactionFields(undefined, KINDS), 'Kind is call, visit, message or note.');
});
check('a time that is unreadable, or more than a day ahead, is refused', () => {
  refusedWith(() => input.interactionFields({ kind: 'note', body: 'x', at: 'not a time' }, KINDS), 'When did it happen?');
  refusedWith(() => input.interactionFields({ kind: 'note', body: 'x', at: '2099-01-01T00:00:00Z' }, KINDS), 'That is in the future.');
});
check('the sweep counts per person, today and late apart, the Unassigned bucket under the empty key', () => {
  const rows = [
    { assignee_user_id: 'a', followup_id: 1, late: true },
    { assignee_user_id: 'a', followup_id: 2, late: false },
    { assignee_user_id: null, followup_id: 3, late: false }
  ];
  const lookup = input.tallyByAssignee(rows, (row) => row.late);
  assert.deepStrictEqual(lookup.get('a'), { today: 1, late: 1, ids: [1, 2] });
  assert.deepStrictEqual(lookup.get(''), { today: 1, late: 0, ids: [3] });
  assert.strictEqual(input.tallyByAssignee([], () => false).size, 0);
});
check('the stale answer names one follow-up or a count, and is a 409', () => {
  const one = input.staleRefusal(1), many = input.staleRefusal(3);
  assert.ok(/^Someone has moved a follow-up since/.test(one.message) && /^Someone has moved 3 follow-ups since/.test(many.message));
  assert.deepStrictEqual([one.status, one.code], [409, 'STALE_FOLLOWUP']);
});
check('a snooze or a reopen rings again; marking done does not', () => {
  assert.strictEqual(input.ringsAgain(true, {}), true);
  assert.strictEqual(input.ringsAgain(false, { done: false }), true);
  assert.strictEqual(input.ringsAgain(false, { done: true }), false);
  assert.strictEqual(input.ringsAgain(false, { what: 'x' }), false);
});
check('the refusal is 400 unless a status is given, and carries a code only when given', () => {
  const plain = input.refusal('no'), coded = input.refusal('gone', 404, 'NOT_FOUND');
  assert.deepStrictEqual([plain.status, plain.code], [400, undefined]);
  assert.deepStrictEqual([coded.status, coded.code], [404, 'NOT_FOUND']);
});
console.log(pass + ' checks');
