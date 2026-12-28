'use strict';
/**
 * req21-one-branch.test.cjs — requirement 21: a business with no branch under it is one whole business (lib/owner.wholeBusiness), decided once.
 * HAND: a manager who may edit and has no whole-business flag reads and posts where there is no branch; a viewer does not; with branches under the business and no flag they are refused in a sentence that names
 * the way (People); with the flag they are in. Where the reach of the row is not known (no no_branch), the flag alone decides.
 * Offline. Run: node tests/req21-one-branch.test.cjs
 */
// @guard
const assert = require('assert');
const owner = require('../lib/owner');
const { readers, mayReadBooks } = require('../lib/books-readers');

let count = 0;
const check = (name, run) => { run(); count++; console.log('  ok  ' + name); };
const person = (extra) => ({ identity: Object.assign({ identity_id: 'p', identity_type: 'actor', parent_entity_id: 'shop', hat: 'manager', access_level: 'editor', whole_entity: false }, extra) });
const refusalOf = (req) => {
  let said = null;
  const { moneyReader } = readers({ roleGate: (_tag, gate) => gate, problem: (_req, _res, given) => { said = given; }, refusalOf: (error) => ({ status: 500, detail: error.message }) });
  return Promise.resolve(moneyReader(req, {}, () => {})).then(() => said);
};

check('one branch: a manager who may edit, with no flag, reads and posts as before', () => {
  const req = person({ no_branch: true });
  assert.strictEqual(owner.isInHouseAccountant(req), true);
  assert.strictEqual(mayReadBooks(req, 'book'), true);
});
check('one branch: a view-only person does not', () => {
  const req = person({ no_branch: true, hat: 'act', access_level: 'viewer' });
  assert.strictEqual(owner.isInHouseAccountant(req), false);
  assert.strictEqual(mayReadBooks(req, 'book'), false);
});
check('branches under the business, no flag: not the accountant', () => {
  const req = person({ no_branch: false });
  assert.strictEqual(owner.isInHouseAccountant(req), false);
  assert.strictEqual(mayReadBooks(req, 'book'), false);
  assert.strictEqual(owner.branchOnly(req), true);
});
check('branches under the business, with the flag: in', () => {
  const req = person({ no_branch: false, whole_entity: true });
  assert.strictEqual(owner.isInHouseAccountant(req), true);
  assert.strictEqual(mayReadBooks(req, 'book'), true);
});
check('one branch gains nobody a new reader: comment level with costs needs the flag itself', () => {
  const looks = person({ no_branch: true, hat: 'audit', access_level: 'commenter', can_see_costs: true });
  assert.strictEqual(mayReadBooks(looks, 'book'), false);
  assert.strictEqual(mayReadBooks(person({ no_branch: true, hat: 'audit', access_level: 'commenter', can_see_costs: true, whole_entity: true }), 'book'), true);
  assert.strictEqual(owner.asksNoBranch(looks.identity), false);
  assert.strictEqual(owner.asksNoBranch(person({}).identity), true);
  assert.strictEqual(owner.asksNoBranch(person({ whole_entity: true }).identity), false);
});
check('reach not known: the flag alone decides', () => {
  assert.strictEqual(owner.isInHouseAccountant(person({})), false);
  assert.strictEqual(owner.isInHouseAccountant(person({ whole_entity: true })), true);
});
(async () => {
  const branch = await refusalOf(person({ no_branch: false }));
  const counter = await refusalOf(person({ no_branch: true, hat: 'act' }));
  check('the refusal tells a one-branch manager the way, and no one else', () => {
    assert.strictEqual(branch.detail, owner.BRANCH_ONLY_WORDS);
    assert.ok(/under People/.test(branch.detail));
    assert.notStrictEqual(counter.detail, owner.BRANCH_ONLY_WORDS);
  });
  console.log(count + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
