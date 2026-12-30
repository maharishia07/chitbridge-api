/* own-transfer-pairs.test.cjs - the other side of a move between own accounts, found: hand-counted pairs.
 * HAND  2,500.00 left on 3 Nov and arrived on 5 Nov; two moves of 900.00 on one day pair in statement order; a line 15 days later, one in other money and one that arrived before it left stay alone.
 * CARD  14-accounting/books-posting */
'use strict';
// @guard
const assert = require('assert');
const path = require('path');
const { pairsOf } = require(path.join(__dirname, '..', 'lib', 'own-transfer.js'));

const line = (ref, date, amount, currency) => ({ ref, date, amount_minor: amount, currency: currency || 'AUD' });
const names = (found) => [found.pairs.map((pair) => pair.out.ref + '>' + pair.in.ref + '+' + pair.days), found.left_only.map((one) => one.ref), found.arrived_only.map((one) => one.ref)];

assert.deepStrictEqual(names(pairsOf([line('o1', '2026-11-03', 250000)], [line('i1', '2026-11-05', 250000)])), [['o1>i1+2'], [], []]);
assert.deepStrictEqual(names(pairsOf([line('o1', '2026-11-10', 90000), line('o2', '2026-11-10', 90000)], [line('i1', '2026-11-10', 90000), line('i2', '2026-11-10', 90000)])), [['o1>i1+0', 'o2>i2+0'], [], []]);
assert.deepStrictEqual(names(pairsOf([line('o1', '2026-10-31', 100)], [line('i1', '2026-11-01', 100)])), [['o1>i1+1'], [], []], 'over a month end');
assert.deepStrictEqual(names(pairsOf([line('o1', '2026-11-03', 100)], [line('late', '2026-11-18', 100), line('before', '2026-11-02', 100), line('rupees', '2026-11-03', 100, 'INR'), line('less', '2026-11-03', 99)])), [[], ['o1'], ['late', 'before', 'rupees', 'less']]);
assert.deepStrictEqual(names(pairsOf([line('o1', '2026-11-03', 100)], [line('last', '2026-11-17', 100)])), [['o1>last+14'], [], []], 'the fourteenth day is still in');
console.log('own transfer pairs: 5 passed');
