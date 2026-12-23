// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/leave
 * OWNER cb-people · RISK privacy
 * tests/presence.test.cjs — lib/presence.js and its readers, no database: who is on approved leave today, what a colleague is told, and that the auto-assign door and the suggestion skip them (PAY-SUITE S13b).
 */
const assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const clock = require('../lib/shop-clock');
const presence = require('../lib/presence');
const people = require('../lib/people');
const { suggestAmong } = require('../lib/assign-people');
const { pickAutoAssignTarget, resolveDelegateTarget } = require('../lib/auto-assign');
let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const SYDNEY = { policy_flags: { payroll_suite: 'on' }, timezone: 'Australia/Sydney', country: 'AU' };
const row = (id, from, to, state) => ({ person_id: id, state: state || 'approved', from_day: from, to_day: to });
/** the ids away when the clock stands at `at` */
const awayAt = (at, shop, rows) => { clock.set(at); try { return [...presence.onLeaveToday(shop, rows)]; } finally { clock.reset(); } };
const person = (id, more) => ({ identity_id: id, display_name: id, hat: 'act', access_level: 'editor', break_status: 'active', identity_type: 'actor', ...more });

(async () => {
  const WEEK = [row('ana', '2026-12-14', '2026-12-18')];
  await it('the day before is at work, the first and the last day are away, the day after is at work', () => {
    const days = ['2026-12-13', '2026-12-14', '2026-12-18', '2026-12-19'].map((day) => awayAt(day + 'T01:00:00Z', SYDNEY, WEEK).length);
    assert.deepStrictEqual(days, [0, 1, 1, 0]);
  });
  await it("the shop's own day, not UTC's: at 20:00 UTC on the 13th it is already the 14th in Sydney", () => {
    assert.deepStrictEqual(awayAt('2026-12-13T20:00:00Z', SYDNEY, WEEK), ['ana']);
    assert.deepStrictEqual(awayAt('2026-12-13T20:00:00Z', { ...SYDNEY, timezone: 'UTC' }, WEEK), []);
  });
  await it('only approved leave counts, and nobody is away while the switch is off or the shop is unknown', () => {
    const at = '2026-12-15T01:00:00Z';
    for (const state of ['pending', 'declined', 'withdrawn', 'cancelled']) assert.deepStrictEqual(awayAt(at, SYDNEY, [row('ana', '2026-12-14', '2026-12-18', state)]), [], state);
    for (const shop of [null, {}, { ...SYDNEY, policy_flags: {} }, { ...SYDNEY, policy_flags: { payroll_suite: 'off' } }]) assert.deepStrictEqual(awayAt(at, shop, WEEK), []);
  });
  await it('the switch off, or before b968, sends no statement; on, one statement that names no type and no note', async () => {
    const sent = [];
    const run = async (text, params) => { sent.push({ text, params }); return { rows: [] }; };
    await presence.onLeaveIn(run, 'shop', { ...SYDNEY, leave_there: true, policy_flags: {} });
    await presence.onLeaveIn(run, 'shop', { ...SYDNEY, leave_there: false });
    assert.strictEqual(sent.length, 0);
    await presence.onLeaveIn(run, 'shop', { ...SYDNEY, leave_there: true });
    assert.strictEqual(sent.length, 1);
    assert.ok(!/type_key|note|minutes/.test(sent[0].text) && sent[0].params[0] === 'shop');
  });

  await it('FAIL CLOSED: with the switch on, a leave read that fails is an error, never "everyone is at work"', async () => {
    const broken = async () => { throw new Error('leave_request is locked'); };
    await assert.rejects(() => presence.onLeaveIn(broken, 'shop', { ...SYDNEY, leave_there: true }), /locked/);
    await assert.doesNotReject(() => presence.onLeaveIn(broken, 'shop', { ...SYDNEY, leave_there: true, policy_flags: {} }), 'switched off, it is never sent');
  });

  const rows = [person('ana'), person('bo', { break_status: 'short_break' }), person('cy'), person('dee', { break_status: 'deactivated' })];
  const viewFor = (owner, onLeave) => people.view(rows, { owner, country: 'AU', onLeave: new Set(onLeave) });
  const named = (view, id) => view.people.find((item) => item.id === id);
  await it('a colleague sees away and nothing about leave; the counts say away', () => {
    const view = viewFor(false, ['ana']);
    const ana = named(view, 'ana');
    assert.deepStrictEqual([ana.state, ana.away, ana.may.away.why], ['away', null, people.OWNER_ONLY]);
    assert.ok(!/leave|annual|sick/i.test(JSON.stringify(ana)), JSON.stringify(ana));
    assert.strictEqual(view.counts.away, 2);
    assert.strictEqual(named(view, 'cy').state, 'on');
  });
  await it('REFUSED in words: the owner is told how to bring them back, and gets no button that would not work', () => {
    const { away } = named(viewFor(true, ['ana']), 'ana').may;
    assert.deepStrictEqual([away.ok, away.to], [false, null]);
    assert.ok(/call off the leave, then enter the days they took/.test(away.why));
  });
  await it('a break set by hand wins while it lasts, and a switched-off person stays off', () => {
    const both = viewFor(true, ['bo', 'dee']);
    assert.deepStrictEqual([named(both, 'bo').state, named(both, 'bo').away, named(both, 'bo').may.away.ok], ['away', 'short_break', true]);
    assert.strictEqual(named(both, 'dee').state, 'off');
  });

  await it('the suggestion skips them; nobody left means nobody suggested', () => {
    const two = [person('ana'), person('cy')];
    const loads = new Map();
    const first = suggestAmong(two, loads, 'task', null);
    const other = first === 'ana' ? 'cy' : 'ana';
    assert.strictEqual(suggestAmong(two, loads, 'task', null, new Set([first])), other);
    assert.strictEqual(suggestAmong(two, loads, 'task', null, new Set(['ana', 'cy'])), null);
  });

  /** a shop of people for the auto door: `rows` answer the walk by id, the pick is recorded */
  const door = (staff, sent = []) => ({ sent, query: async (text, params) => {
    sent.push({ text, params });
    if (/LIMIT 10/.test(text)) return { rows: staff.filter((one) => !(/NOT \(identity_id = ANY\(\$2/.test(text) && params[1].includes(one.identity_id))).slice(0, 10).map((one) => ({ ...one, max_tasks: 5, current_task_count: 0, open_held: 0 })) };
    return { rows: staff.filter((one) => one.identity_id === params[0]) };
  } });
  await it('least loaded: with ten people on leave ranked first, the eleventh is picked (left out before the first ten are taken)', async () => {
    const staff = Array.from({ length: 11 }, (_, at) => person('p' + at));
    const away = new Set(staff.slice(0, 10).map((one) => one.identity_id));
    assert.strictEqual(await pickAutoAssignTarget(door(staff), 'shop', 'least_loaded', {}, away), 'p10');
  });
  await it('nobody on leave: the pick is sent exactly as before', async () => {
    const client = door([person('p0')]);
    await pickAutoAssignTarget(client, 'shop', 'least_loaded', {}, new Set());
    assert.ok(!/ANY\(/.test(client.sent[0].text) && client.sent[0].params.length === 1);
  });
  await it("on leave: their cover, then the cover's cover, else nobody (the work stays in the pool)", async () => {
    const chain = [person('ana', { delegate_actor_id: 'bo' }), person('bo', { delegate_actor_id: 'cy' }), person('cy')];
    const to = (away) => resolveDelegateTarget(door(chain), 'shop', 'ana', new Set(away));
    assert.deepStrictEqual([await to([]), await to(['ana']), await to(['ana', 'bo']), await to(['ana', 'bo', 'cy'])], ['ana', 'bo', 'cy', null]);
    const pair = [person('ana', { delegate_actor_id: 'bo' }), person('bo', { delegate_actor_id: 'ana' })];
    assert.strictEqual(await resolveDelegateTarget(door(pair), 'shop', 'ana', new Set(['ana', 'bo'])), null);
  });
  console.log('\n' + pass + ' passed');
})();
