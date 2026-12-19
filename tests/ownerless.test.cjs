// @type: unit
// @guard
'use strict';
/* tests/ownerless.test.cjs — the one "ownerless seed" answer and the two refusals that use it (b954).
   CARD  28-platform-and-operations/rls-census
   A platform seed has no owner: the api refuses it for every caller, the root included, and an absent row is never mistaken for one. */
const assert = require('assert');
const { ownerless } = require('../lib/ownerless');
const { sourceRefusal } = require('../lib/assist-parts');
let passed = 0;
const it = (name, fn) => { fn(); passed++; console.log('  ok  ' + name); };

it('a row with no owner is ownerless (null, empty, undefined)', () => {
  assert.strictEqual(ownerless({ owner_entity_id: null }), true);
  assert.strictEqual(ownerless({ owner_entity_id: '' }), true);
  assert.strictEqual(ownerless({}), true);
});
it('a row with an owner is not ownerless', () => assert.strictEqual(ownerless({ owner_entity_id: 'a' }), false));
it('an absent row is not ownerless: it is absent (fail closed is the route\'s job, not this answer)', () => {
  assert.strictEqual(ownerless(null), false);
  assert.strictEqual(ownerless(undefined), false);
});
it('the catalogue source write is refused for an ownerless row, whoever asks (never claimed through the api)', () => {
  assert.ok(sourceRefusal({ owner_entity_id: null }, 'any-shop'));
  assert.ok(sourceRefusal({ owner_entity_id: null }, 'the-root'));
});
it('the owner still writes its own source, and another brand cannot', () => {
  assert.strictEqual(sourceRefusal({ owner_entity_id: 'a' }, 'a'), null);
  assert.ok(sourceRefusal({ owner_entity_id: 'a' }, 'b'));
});
it('no row yet means nothing to refuse', () => assert.strictEqual(sourceRefusal(null, 'a'), null));
console.log('\n  ' + passed + ' passed');
