// @guard
'use strict';
/**
 * CARD  16-finance/bank-reconciliation-and-bank-rail
 * OWNER cb-settings · RISK money
 * tests/bank-limit.test.cjs — an agreed limit, figures by hand (cents). No DB, no network.
 */
const assert = require('./support/counted-assert.cjs');
const { state } = require('../lib/bank-limit');
const at = (balance_minor, extra) => state(Object.assign({ limit_minor: 500000, limit_until: '2027-06-30', balance_minor, today: '2026-12-31' }, extra || {}));
const figures = (s) => [s.drawn_minor, s.left_minor, s.past_minor, s.ended];

assert.deepStrictEqual(figures(at(-120000)), [120000, 380000, 0, false], '5,000.00 limit, 1,200.00 overdrawn: 3,800.00 left');
assert.deepStrictEqual(figures(at(-500000)), [500000, 0, 0, false], 'exactly at the limit');
assert.deepStrictEqual(figures(at(-512000)), [512000, 0, 12000, false], 'past by 120.00');
assert.deepStrictEqual(figures(at(70000)), [0, 500000, 0, false], 'in credit: nothing drawn, money held does not add to the limit');
assert.deepStrictEqual(figures(at(-120000, { limit_until: '2026-12-30' })), [120000, 0, 120000, true], 'ended yesterday');
assert.deepStrictEqual(figures(at(-120000, { limit_until: '2026-12-31' })), [120000, 380000, 0, false], 'its last day still counts');
assert.strictEqual(state({ limit_minor: 0, balance_minor: -1, today: '2026-12-31' }), null, 'no limit, nothing said');
/* refused: a limit that is not a whole number of cents above zero gives no state, so nothing is offered to draw on */
for (const limit of [-500000, 1500.5, '500000', undefined]) assert.strictEqual(at(-1, { limit_minor: limit }), null, 'a limit refused: ' + String(limit));
/* fail closed: once the limit has ended it is closed: nothing is left to draw, even with the account in credit */
assert.strictEqual(at(70000, { limit_until: '2026-12-30' }).left_minor, 0, 'an ended limit leaves nothing');
console.log('  ok  an agreed limit');
