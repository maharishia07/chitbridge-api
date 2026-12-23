// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK privacy
 * tests/pay-facts.test.cjs — employment facts and the change history of pay details (b962; Fair Work reg 3.32(c)-(f), 3.37, 3.44). No database, no network.
 *  · FACTS: hours_basis full_time|part_time, engagement permanent|temporary|casual (two questions, as the regs ask), ordinary_week_minutes whole minutes 0..10080 or null, fund_chosen_on a day; anything else is refused; a casual who is full-time is refused (in one body and against what is stored).
 *  · HISTORY: one row per changed field, old and new as text; the bank is the field name with NO value; nothing is written for an unchanged save; a note rides on each row.
 *  · BEFORE b962: a body WITHOUT a fact saves as before and writes no history; a body WITH a fact is refused in words (unavailable), never a 500.
 *  · MUTANT: with the casual check removed the conflict case fails; with the bank value logged the "no value" case fails.
 */
const assert = require('assert');
const path = require('path');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const dbFile = require.resolve('../db');
const stub = { query: async () => { throw new Error('no database'); }, readBatch: async () => [{ rows: [] }], withEntity: async () => { throw new Error('no database'); }, withTransaction: async () => {}, queryAs: async () => {}, queryFor: async () => {} };
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: stub };
const schema = require('../lib/schema');
const details = require('../lib/pay-details');
const change = require('../lib/pay-change');
const facts = require('../lib/pay-facts-store');

let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const GOOD = { pay_basis: 'hourly', rate_minor: 3200, rate_currency: 'AUD', frequency: 'weekly', start_date: '2026-07-01' };
const checked = (more) => details.check(Object.assign({}, GOOD, more), 'AU');

/** a stand-in for the database for the facts store: whether b962 ran, the stored facts, and the statements sent */
function world(ran, stored) {
  const sent = [];
  schema.hasColumns = async (table, columns) => Object.fromEntries(columns.map((key) => [key, ran]));
  schema.hasTables = async () => ({ employee_pay_change: ran });
  const client = { sent, query: async (text, params) => { sent.push({ text, params }); return /^SELECT/.test(text) ? { rows: stored ? [stored] : [] } : { rows: [], rowCount: 1 }; } };
  return client;
}
const NONE = { hours_basis: null, engagement: null, ordinary_week_minutes: null, fund_chosen_on: null };

(async () => {
  await it('FACTS accepted: part_time + permanent + 2280 minutes + a day; null clears each', () => {
    assert.ok(checked({ hours_basis: 'part_time', engagement: 'permanent', ordinary_week_minutes: 2280, fund_chosen_on: '2026-07-01' }).value);
    assert.ok(checked({ hours_basis: null, engagement: null, ordinary_week_minutes: null, fund_chosen_on: null }).value);
    assert.ok(checked({ change_note: 'Entered the wrong rate' }).value);
  });
  await it('FACTS refused: a basis or engagement outside the list (full/part/casual in ONE field is not a thing), minutes as text, fractions, past a week, a bad day', () => {
    [{ hours_basis: 'casual' }, { engagement: 'full_time' }, { engagement: 'Casual' }, { ordinary_week_minutes: '2280' }, { ordinary_week_minutes: 38.5 }, { ordinary_week_minutes: 10081 }, { ordinary_week_minutes: -1 }, { fund_chosen_on: '15/07/2026' }].forEach((more) => assert.ok(checked(more).refuse, JSON.stringify(more)));
  });
  await it('a casual who is full-time is refused, in one body and against the stored facts', async () => {
    assert.ok(checked({ engagement: 'casual', hours_basis: 'full_time' }).refuse);
    assert.ok(checked({ engagement: 'casual', hours_basis: 'part_time' }).value);
    const client = world(true, { ...NONE, hours_basis: 'full_time' });
    const made = await facts.plan(client, 'e1', 'p1', { engagement: 'casual' });
    assert.strictEqual(made.conflict.code, 'PAY_DETAILS_INVALID');
  });
  await it('HISTORY rows: a rate change and a pack key are one row each, old and new as text; an unchanged save is none', () => {
    const before = { pay_basis: 'hourly', rate_minor: 3200, frequency: 'weekly', pack: { tax_free_threshold: true } };
    const after = { pay_basis: 'hourly', rate_minor: 3300, frequency: 'weekly', pack: { tax_free_threshold: false } };
    assert.deepStrictEqual(change.changesOf(before, after, false), [{ field: 'rate_minor', old_value: '3200', new_value: '3300' }, { field: 'pack.tax_free_threshold', old_value: 'true', new_value: 'false' }]);
    assert.deepStrictEqual(change.changesOf(before, before, false), []);
  });
  await it('HISTORY: the bank is the field name with NO value, ever', () => {
    const rows = change.changesOf({ pay_basis: 'hourly' }, { pay_basis: 'hourly' }, true);
    assert.deepStrictEqual(rows, [{ field: 'bank', old_value: null, new_value: null }]);
  });
  await it('APPLY after b962: the facts are updated, ONE insert-only history statement carries the rows and the note and the actor', async () => {
    const client = world(true, NONE);
    const made = await facts.plan(client, 'e1', 'p1', { engagement: 'casual', ordinary_week_minutes: 0 });
    assert.ok(made.sent.length === 2 && !made.off);
    const now = await facts.apply(client, { entity: 'e1', identity: 'boss', personId: 'p1', note: 'First entry' }, made, { rate_minor: 3200 }, { rate_minor: 3300 }, false);
    assert.strictEqual(now.engagement, 'casual');
    const update = client.sent.find((call) => /^UPDATE employee_pay SET/.test(call.text));
    assert.ok(/engagement = \$3/.test(update.text) && /ordinary_week_minutes = \$4/.test(update.text));
    const insert = client.sent.find((call) => /INSERT INTO employee_pay_change/.test(call.text));
    assert.deepStrictEqual(insert.params[4].sort(), ['engagement', 'ordinary_week_minutes', 'rate_minor']);
    assert.strictEqual(insert.params[2], 'First entry');
    assert.strictEqual(insert.params[3], 'boss');
    assert.ok(!client.sent.some((call) => /DELETE|UPDATE employee_pay_change/.test(call.text)));
  });
  await it('BEFORE b962: no fact = saves as before, no history, no write; a fact = unavailable in words, nothing written', async () => {
    const client = world(false, null);
    const plain = await facts.plan(client, 'e1', 'p1', { rate_minor: 5 });
    assert.ok(plain.off);
    assert.deepStrictEqual(await facts.apply(client, { entity: 'e1', personId: 'p1' }, plain, {}, { rate_minor: 5 }, false), {});
    assert.strictEqual(client.sent.length, 0);
    assert.strictEqual((await facts.plan(client, 'e1', 'p1', { engagement: 'casual' })).unavailable, true);
    assert.deepStrictEqual(await facts.readOf('e1', 'i1', 'p1'), {});
  });
  console.log(pass + ' passed');
})();
