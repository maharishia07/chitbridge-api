// @guard
'use strict';
/**
 * CARD  23-connectors-and-integrations/tally-connector
 * OWNER cb-connect
 * tests/profile-import.test.cjs — what an import leaves the profile holding (lib/profile-import): one case per rule, the refusal path, and fail-closed. No DB, no network.
 */
const assert = require('./support/counted-assert.cjs');
const { settled } = require('../lib/profile-import');

const WHEN = '2026-12-31T00:00:00.000Z';
const sent = (key, value) => ({ key, value, source: 'tally', as_of: WHEN, rung: 'copied' });

/* unit per rule: a tax number with a good check digit earns 'checked', and the state it carries is derived */
const taken = settled({}, [sent('gstin', '27AAPFU0939F1ZV')], WHEN);
assert.deepStrictEqual(taken.written, ['gstin']);
assert.strictEqual(taken.values.gstin.rung, 'checked', 'the rung the checks give is kept');
assert.strictEqual(taken.values.state && taken.values.state.as_of, WHEN, 'the state is worked out from the number');
console.log('  ok  unit per rule: raised and derived');

/* refusal path: a value held on a higher rung is not replaced by a copied one, and the answer says it was kept */
const kept = settled({ city: { value: 'Pune', source: 'owner', rung: 'verified' } }, [sent('city', 'Nagpur')], WHEN);
assert.strictEqual(kept.values.city.value, 'Pune');
assert.deepStrictEqual(kept.written, []);
assert.deepStrictEqual(kept.kept.map((one) => one.key), ['city']);
console.log('  ok  refusal path: the held value stays');

/* fail closed: a bad check digit earns nothing, and nothing sent changes nothing */
assert.strictEqual(settled({}, [sent('gstin', '27AAPFU0939F1ZZ')], WHEN).values.gstin.rung, 'copied', 'fail closed: no rung it did not earn');
assert.deepStrictEqual(settled({}, [], WHEN).written, []);
console.log('  ok  fail closed');
