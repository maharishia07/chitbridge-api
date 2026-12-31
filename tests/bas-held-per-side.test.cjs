/**
 * bas-held-per-side.test.cjs - a held sale and a held purchase are two sentences, never one sum.
 * Hand figures: an invoice and a bill of A$330.55 each, the same reason: "1 invoice, A$330.55" and "1 bill, A$330.55", never "2 documents, A$661.10".
 * Run: node tests/bas-held-per-side.test.cjs
 * CARD      14-accounting/README
 */
'use strict';
// @guard
const assert = require('assert');
const { heldNotes } = require('../lib/books-return-tax-basis');
const held = (ref) => ({ ref, code: 'mixed_part_paid', words: 'Why.', amount_minor: 33055 });
const said = heldNotes({ items: [held('S1'), held('B1')] }, 'AUD', [{ ref: 'S1', kind: 'sale' }, { ref: 'B1', kind: 'purchase' }]);
assert.strictEqual(said.length, 2, said.join(' | '));
assert.ok(/: 1 invoice, .*330\.55 tax included\. Why\./.test(said[0]), said[0]);
assert.ok(/: 1 bill, .*330\.55 tax included\. Why\./.test(said[1]), said[1]);
assert.ok(!said.join(' ').includes('661.10'), said.join(' | '));
console.log('bas-held-per-side: 4 passed');
