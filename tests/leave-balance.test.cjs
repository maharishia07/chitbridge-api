// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/leave
 * OWNER cb-people · RISK privacy
 * tests/leave-balance.test.cjs — lib/leave.js, pure: the one balance on the hand figures, a request judged, who may decide.
 * HAND (plan S13): Ana, three accruals of 351 = 1,053 min (17 h 33 min); one day of 7.6 h = 456 min; 1,053 - 456 = 597 (9 h 57 min).
 */
const assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const leave = require('../lib/leave');
const { suiteOn, flagsFor } = require('../lib/policy-payroll');
let pass = 0;
const it = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const accrual = (day) => ({ kind: 'accrual', minutes: 351, effective_on: day });
const ANA = [accrual('2026-07-10'), accrual('2026-07-24'), accrual('2026-08-07')];
const ASKED = { state: 'pending', type_key: 'annual', from_day: '2026-09-01', to_day: '2026-09-01', minutes: 456 };
const DAY = '2026-08-10';
const TAKEN = { kind: 'taken', minutes: -456, effective_on: DAY };
const body = (change) => Object.assign({ type_key: 'annual', from_day: '2026-09-01', to_day: '2026-09-01', minutes: 456 }, change);

it('HAND: 351 x 3 = 1,053', () => assert.deepStrictEqual(leave.balanceOf(ANA, [], DAY), { minutes: 1053, pending_minutes: 0, after_pending: 1053 }));
it('HAND: a pending day of 456 leaves the balance at 1,053 and shows 597 after it', () => assert.deepStrictEqual(leave.balanceOf(ANA, [ASKED], DAY), { minutes: 1053, pending_minutes: 456, after_pending: 597 }));
it('HAND: approved for a day three weeks off, the balance is 597 on the approval day', () => assert.deepStrictEqual(leave.balanceOf(ANA.concat(TAKEN), [{ ...ASKED, state: 'approved' }], DAY), { minutes: 597, pending_minutes: 0, after_pending: 597 }));
it('cancelled: the reversal brings back 1,053', () => assert.strictEqual(leave.balanceOf(ANA.concat(TAKEN, { kind: 'reversal', minutes: 456, effective_on: DAY }), [{ ...ASKED, state: 'cancelled' }], DAY).minutes, 1053));
it('as of an earlier day, a later row does not count', () => assert.strictEqual(leave.balanceOf(ANA, [], '2026-07-24').minutes, 702));
it('no rows is zero, not nothing', () => assert.strictEqual(leave.balanceOf([], [], DAY).minutes, 0));
it('short: 456 against 455 is short, against 456 is not; a type with no balance is never short', () => {
  const tracked = { tracks_balance: true };
  assert.strictEqual(leave.shortOf(tracked, { minutes: 455 }, ASKED), true);
  assert.strictEqual(leave.shortOf(tracked, { minutes: 456 }, ASKED), false);
  assert.strictEqual(leave.shortOf({ tracks_balance: false }, { minutes: 0 }, ASKED), false);
});
it('overlap: a shared day with pending or approved leave clashes; the next day and declined leave do not', () => {
  const held = { state: 'approved', from_day: '2026-09-01', to_day: '2026-09-03' };
  assert.strictEqual(leave.clashOf([held], body({ from_day: '2026-09-03', to_day: '2026-09-05' })), true);
  assert.strictEqual(leave.clashOf([held], body({ from_day: '2026-09-04', to_day: '2026-09-05' })), false);
  for (const state of ['declined', 'withdrawn', 'cancelled']) assert.strictEqual(leave.clashOf([{ ...held, state }], body()), false, state);
});
it('a request: whole minutes within the days, real days, the right way round, no other key (a reason is not taken)', () => {
  assert.strictEqual(leave.requestOf(body()).value.minutes, 456);
  assert.strictEqual(leave.requestOf(body({ minutes: 1440 })).value.minutes, 1440);
  for (const bad of [{ minutes: 1441 }, { minutes: 0 }, { minutes: 7.6 }, { minutes: '456' }, { to_day: '2026-08-31' }, { from_day: '2026-02-30' }, { to_day: '2027-09-02' }, { reason: 'flu' }]) assert.strictEqual(leave.requestOf(body(bad)).refuse.code, 'LEAVE_INPUT_INVALID', JSON.stringify(bad));
});
it('a type key is a short word; a note is a few real words the database can keep', () => {
  for (const key of ['annual', 'study_leave', 'a1']) assert.strictEqual(leave.isTypeKey(key), true, key);
  for (const key of ['Annual', 'a', '1st', 'a-b', 'a'.repeat(32), '', undefined]) assert.strictEqual(leave.isTypeKey(key), false, String(key));
  assert.strictEqual(leave.isNote('Stocktake'), true);
  for (const note of ['', '   ', 'a\0b', 'x'.repeat(201), 5]) assert.strictEqual(leave.isNote(note), false, JSON.stringify(note));
});
it('an adjustment needs a note and a reference, and is never zero', () => {
  const good = { person_id: 'p', type_key: 'annual', minutes: 1053, effective_on: DAY, note: 'Opening balance', client_ref: 'open-ana-1' };
  assert.strictEqual(leave.adjustmentOf(good).value.minutes, 1053);
  for (const bad of [{ minutes: 0 }, { note: ' ' }, { client_ref: undefined }, { client_ref: 'x' }, { effective_on: 'today' }]) assert.ok(leave.adjustmentOf({ ...good, ...bad }).refuse, JSON.stringify(bad));
});
it('types: the shop\'s change lies over a default, its own type is added, nothing else is lost', () => {
  const types = leave.typesOf([{ type_key: 'annual', label: 'Holiday', enabled: true, tracks_balance: true }, { type_key: 'study', label: 'Study', enabled: true, tracks_balance: false }]);
  assert.deepStrictEqual(types.map((type) => type.type_key + ':' + type.label), ['annual:Holiday', 'personal:Sick and carer leave', 'unpaid:Unpaid leave', 'study:Study']);
});
it('taken is worked out from the day, never a stored state', () => {
  const approved = { ...ASKED, state: 'approved' };
  assert.deepStrictEqual(['2026-09-01', '2026-09-02'].map((day) => leave.stateOn(approved, day)), ['approved', 'taken']);
  assert.strictEqual(leave.stateOn(ASKED, '2026-12-01'), 'pending');
});
it('WHO DECIDES: the owner; not a manager who can edit, and nobody for themself whatever the case of the id', () => {
  assert.strictEqual(leave.mayDecideLeave({ identity: { identity_id: 'o', identity_type: 'entity' } }), true);
  assert.strictEqual(leave.mayDecideLeave({ identity: { identity_id: 'm', identity_type: 'actor', parent_entity_id: 'o', hat: 'manager', access_level: 'editor' } }), false);
  assert.strictEqual(leave.isSelf('AB-1', 'ab-1'), true);
  assert.strictEqual(leave.isSelf('ab-2', 'ab-1'), false);
});
it('MAY: the answer says who may decide, and why not: the owner yes, their own leave no, another seat no', () => {
  const owner = { identity: { identity_id: 'o', identity_type: 'entity' } };
  const manager = { identity: { identity_id: 'm', identity_type: 'actor', parent_entity_id: 'o', hat: 'manager', access_level: 'editor' } };
  assert.deepStrictEqual(leave.mayOf(owner, 'ana'), { decide: { ok: true, why: null } });
  assert.deepStrictEqual(leave.mayOf(owner), { decide: { ok: true, why: null } });
  assert.deepStrictEqual(leave.mayOf(owner, 'O'), { decide: { ok: false, why: leave.WORDS.LEAVE_SELF_APPROVE } });
  assert.deepStrictEqual(leave.mayOf(manager, 'ana'), { decide: { ok: false, why: leave.WORDS.LEAVE_SEAT } });
});
it('FLAG: payroll_suite is off by default, the owner\'s, and on only for an explicit on', () => {
  const flag = flagsFor({ may: 'owner' }).payroll_suite;
  assert.deepStrictEqual([flag.def, flag.may], ['off', 'owner']);
  assert.deepStrictEqual([suiteOn(null), suiteOn({}), suiteOn({ payroll_suite: true }), suiteOn({ payroll_suite: 'on' })], [false, false, false, true]);
});
console.log('\n' + pass + ' passed');
