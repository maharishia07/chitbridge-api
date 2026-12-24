'use strict';
// @type: unit
// @guard
/**
 * CARD  17-people-employees-hr-and-payroll/leave
 * OWNER cb-people · RISK privacy
 * tests/leave-store.test.cjs — lib/leave-store.js against a scripted stand-in for the database: what it asks, in which order, and what it never writes.
 *  · ORDER: the person's lock comes before the request is re-read FOR UPDATE and before anything is judged (the real races are in tests/people-leave.realstack.cjs).
 *  · REFUSALS write nothing: a short balance, your own request, one already decided, an overlap, a type not used, a reference used for another change.
 *  · FAIL CLOSED: a person or request the shop does not have is unknown and nothing is written; tables not there reads not ready.
 *  · APPROVE writes the taken row (minus the minutes asked) before the request turns approved; a type with no balance writes none.
 */
const assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';

let client = null;
const noDatabase = async () => { throw new Error('no database'); };
const dbFile = require.resolve('../db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { query: noDatabase, queryAs: noDatabase, queryFor: noDatabase, withTransaction: noDatabase, withEntity: async (entity, work) => work(client), readBatch: noDatabase } };
const schema = require('../lib/schema');
require('../lib/assign-holds').holdsOf = async () => new Map();
const store = require('../lib/leave-store');
const clock = require('../lib/shop-clock');

let passed = 0;
const it = async (what, prove) => { try { await prove(); passed++; console.log('  ok  ' + what); } catch (error) { console.log('  FAIL ' + what + '\n      ' + error.message); process.exitCode = 1; } };

const SHOP = '66666666-6666-4666-8666-000000000001';
const ANA = '66666666-6666-4666-8666-00000000000a';
const REQUEST = '66666666-6666-4666-8666-0000000000c1';
const held = (more) => ({ id: REQUEST, person_id: ANA, type_key: 'annual', from_day: '2027-03-01', to_day: '2027-03-01', minutes: 456, state: 'pending', ...more });
const accrued = (minutes) => [{ type_key: 'annual', kind: 'accrual', minutes, effective_on: '2026-01-01' }];

/** a shop that answers the store's statements by their text and keeps every one it was sent */
function shop({ person = true, request = held(), entries = accrued(1053), requests = [], types = [], before = null }) {
  const sent = [];
  client = { async query(text, params) {
    sent.push({ text, params });
    const answers = [
      [/advisory/, []], [/SELECT timezone/, [{ timezone: 'Australia/Sydney', country: 'AU' }]], [/JOIN identities|identities e|FROM identities i/, person ? [{ identity_id: ANA, timezone: 'Australia/Sydney', country: 'AU' }] : []],
      [/INSERT INTO leave_entry/, before ? [] : [{ minutes: 456 }]], [/client_ref = \$2/, before ? [before] : []], [/INSERT INTO leave_request/, [held()]], [/UPDATE leave_request/, [held({ state: params && params[2] })]],
      [/FROM leave_type/, types], [/SELECT person_id FROM leave_request|FOR UPDATE/, request ? [request] : []], [/FROM leave_request/, requests], [/FROM leave_entry/, entries]
    ];
    const found = answers.find(([pattern]) => pattern.test(text));
    if (!found) throw new Error('unexpected statement: ' + text.slice(0, 80));
    return { rows: found[1], rowCount: found[1].length };
  } };
  return sent;
}
const at = (sent, pattern) => sent.findIndex((one) => pattern.test(one.text));
const writes = (sent) => sent.filter((one) => /^(INSERT|UPDATE|DELETE)/.test(one.text));
const refusedAs = (done, sent, code) => { assert.strictEqual(done.refused && done.refused.code, code); assert.strictEqual(writes(sent).length, 0, 'a refusal wrote something'); };
const approve = (acceptShort) => store.decide(SHOP, SHOP, REQUEST, { approve: true, acceptShort });
const ASKED = { person_id: ANA, type_key: 'annual', from_day: '2027-03-01', to_day: '2027-03-01', minutes: 456 };
const CHANGE = { person_id: ANA, type_key: 'annual', minutes: 1053, effective_on: '2026-12-15', note: 'Opening balance', client_ref: 'opening-ana' };

(async () => {
  await it('every decision locks the person, then re-reads the request FOR UPDATE, then judges and writes', async () => {
    for (const work of [approve, () => store.cancel(SHOP, SHOP, REQUEST), () => store.withdraw(SHOP, ANA, REQUEST)]) {
      const sent = shop({ request: held({ state: work === approve ? 'pending' : 'approved' }) });
      await work();
      assert.ok(at(sent, /advisory/) >= 0 && at(sent, /advisory/) < at(sent, /FOR UPDATE/), 'lock, then re-read');
      assert.ok(writes(sent).every((one) => sent.indexOf(one) > at(sent, /FOR UPDATE/)), 'a write came before the re-read');
    }
  });
  await it('approve writes the taken row, minus the minutes asked, before the request turns approved', async () => {
    const sent = shop({});
    await approve();
    const [taken, moved] = writes(sent);
    assert.ok(/'taken'/.test(taken.text) && taken.params.includes(-456) && taken.params.includes(REQUEST));
    assert.ok(/^UPDATE leave_request/.test(moved.text) && moved.params.includes('approved'));
  });
  await it('a balance of 456 covers 456; 455 is refused and nothing is written, unless accepted in words', async () => {
    shop({ entries: accrued(456) }); assert.ok((await approve()).request);
    const sent = shop({ entries: accrued(455) }); refusedAs(await approve(), sent, 'LEAVE_BALANCE_SHORT');
    refusedAs(await approve('yes'), sent, 'LEAVE_BALANCE_SHORT');
    shop({ entries: accrued(455) }); assert.ok((await approve(true)).request);
  });
  await it('a type with no balance records what was taken, shows no balance and is never short', async () => {
    const sent = shop({ request: held({ type_key: 'unpaid' }), entries: [] });
    assert.strictEqual((await approve()).balance_minutes, null);
    assert.strictEqual(writes(sent).length, 2, 'the taken row (so a balance switched on later is right) and the decision');
  });
  await it('your own leave, one already decided, one still waiting: refused, nothing written', async () => {
    let sent = shop({ request: held({ person_id: SHOP }) });
    refusedAs(await approve(), sent, 'LEAVE_SELF_APPROVE'); refusedAs(await store.cancel(SHOP, SHOP, REQUEST), sent, 'LEAVE_SELF_APPROVE'); refusedAs(await store.adjust(SHOP, ANA, CHANGE), sent, 'LEAVE_SELF_APPROVE');
    for (const state of ['approved', 'declined', 'withdrawn', 'cancelled']) { sent = shop({ request: held({ state }) }); refusedAs(await approve(), sent, 'LEAVE_ALREADY_DECIDED'); refusedAs(await store.withdraw(SHOP, ANA, REQUEST), sent, 'LEAVE_ALREADY_DECIDED'); }
    sent = shop({}); refusedAs(await store.cancel(SHOP, SHOP, REQUEST), sent, 'LEAVE_STILL_WAITING');
  });
  await it('an overlap, a type switched off or unknown: refused, nothing written', async () => {
    let sent = shop({ requests: [held({ state: 'approved' })] }); refusedAs(await store.askLeave(SHOP, ANA, ASKED), sent, 'LEAVE_OVERLAP');
    sent = shop({ types: [{ type_key: 'annual', label: 'Annual', enabled: false, tracks_balance: true }] }); refusedAs(await store.askLeave(SHOP, ANA, ASKED), sent, 'LEAVE_TYPE_UNKNOWN');
    sent = shop({}); refusedAs(await store.askLeave(SHOP, ANA, { ...ASKED, type_key: 'moving' }), sent, 'LEAVE_TYPE_UNKNOWN');
  });
  await it('a reference sent again is a repeat only when the change is the same; otherwise the shop is told nothing was saved', async () => {
    const { client_ref, ...same } = CHANGE;
    shop({ before: same }); assert.strictEqual((await store.adjust(SHOP, SHOP, CHANGE)).refused.code, 'LEAVE_ADJUST_REPEAT');
    for (const other of [{ minutes: 60 }, { type_key: 'personal' }, { person_id: SHOP }, { effective_on: '2026-12-16' }, { note: 'x' }]) { shop({ before: { ...same, ...other } }); assert.strictEqual((await store.adjust(SHOP, SHOP, CHANGE)).refused.code, 'LEAVE_REF_USED', JSON.stringify(other)); }
  });
  await it("a removed person's request is still decided on the shop's own day, not UTC's (20:00 UTC is already tomorrow in Sydney)", async () => {
    clock.set('2026-12-23T20:00:00Z');
    try {
      const sent = shop({ person: false });
      await approve();
      assert.ok(writes(sent)[0].params.includes('2026-12-24'), JSON.stringify(writes(sent)[0].params));
    } finally { clock.reset(); }
  });
  await it('FAIL CLOSED: an unknown person or request writes nothing; tables that are not there are not ready', async () => {
    let sent = shop({ person: false });
    for (const work of [() => store.askLeave(SHOP, ANA, ASKED), () => store.adjust(SHOP, SHOP, CHANGE)]) assert.strictEqual((await work()).known, false);
    assert.strictEqual(writes(sent).length, 0);
    sent = shop({ request: null });
    for (const work of [approve, () => store.cancel(SHOP, SHOP, REQUEST), () => store.withdraw(SHOP, ANA, REQUEST)]) assert.strictEqual((await work()).known, false);
    assert.strictEqual(writes(sent).length, 0);
    schema.hasTables = async () => ({ leave_type: true, leave_request: true }); assert.strictEqual(await store.ready(), false);
    schema.hasTables = async () => ({ leave_type: true, leave_request: true, leave_entry: true }); assert.strictEqual(await store.ready(), true);
  });
  console.log('\n' + passed + ' passed');
})();
