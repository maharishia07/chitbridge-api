/**
 * tests/bank-rule-conditions.test.cjs — lib/bank-rule-conditions.js, requirement 10: what a written rule may hold, what it is refused for, and that it is closed when off.
 * No database: the switch is off, so read and write stop before any query. The kept path is tests/bank-rule-conditions.realstack.cjs.
 */
// @guard
'use strict';
const assert = require('./support/counted-assert.cjs');
delete process.env.BOOKS_BANK_CONDITIONS;
const Conditions = require('../lib/bank-rule-conditions');

const ID = '11111111-2222-3333-4444-555555555555';
const has = (value) => ({ field: 'description', op: 'has', value });
const refused = (make, words) => assert.throws(make, (failure) => words.test(String(failure.message)), String(words));

(async () => {
  /* unit: each rule of what may be held */
  const kept = Conditions.conditionsOf({ match: 'any', text: [has(' sms alert ')], amount_from: 100, amount_to: 5000, day_from: 1, day_to: 5, account: '1500' });
  assert.deepStrictEqual(kept, { match: 'any', text: [has('sms alert')], amount_from: 100, amount_to: 5000, day_from: 1, day_to: 5, account: '1500' });
  assert.strictEqual(Conditions.conditionsOf({ amount_to: 5000 }).match, 'all');
  assert.deepStrictEqual(Conditions.itemOf({ act: 'forget', id: ID }), { act: 'forget', id: ID });

  /* refusal path: each refusal is said in words */
  refused(() => Conditions.conditionsOf({ text: [has('a'), has('b'), has('c'), has('d')] }), /At most 3/);
  refused(() => Conditions.conditionsOf({ text: [has('x'.repeat(61))] }), /1 to 60/);
  refused(() => Conditions.conditionsOf({ text: [{ field: 'balance', op: 'has', value: 'a' }] }), /A text condition reads/);
  refused(() => Conditions.conditionsOf({ text: [{ field: 'description', op: 'has not', value: 'a' }] }), /A text condition reads/);
  refused(() => Conditions.conditionsOf({ text: [{ field: 'description', op: 'not', value: 'fee' }] }), /almost every line/);
  refused(() => Conditions.conditionsOf({}), /almost every line/);
  refused(() => Conditions.conditionsOf({ amount_from: 500, amount_to: 100 }), /not above/);
  refused(() => Conditions.conditionsOf({ day_from: 0 }), /1 to 31/);
  refused(() => Conditions.conditionsOf({ amount_to: 5, match: 'some' }), /all or any/);
  refused(() => Conditions.conditionsOf({ amount_to: 5, account: 'two words' }), /bank account/);
  refused(() => Conditions.conditionsOf({ amount_to: 5, payee: 'x' }), /and nothing else/);
  refused(() => Conditions.itemOf({ act: 'run', id: ID }), /names its act/);
  refused(() => Conditions.itemOf({ act: 'save', id: ID, side: 'both' }), /in or out/);
  /* an account or card number is never kept, and the refusal does not repeat the phrase */
  assert.throws(() => Conditions.conditionsOf({ text: [has('card 123456')] }), (failure) => /never kept/.test(failure.message) && !/123456/.test(failure.message));

  /* fail closed: with the switch off nothing is read and nothing is written */
  assert.deepStrictEqual(await Conditions.read(null, 'e'), { kept: false, conditions: [] });
  await assert.rejects(Conditions.write(null, 'e', [{ act: 'forget', id: ID }], 'me', null), (failure) => failure.code === 'BOOKS_NOT_MIGRATED');

  console.log('bank-rule-conditions: all cases passed');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
