// @guard
/**
 * tests/fable-1130-14-todo-receipt-word.test.cjs — FABLE-1130-14: To do said "3 with no source" where the Day book (CBEvidence.words.nodoc) says "3 no receipt" for the
 * same entries. One word: "receipt". Hand figure: no_source 3 -> "3 with no receipt".
 */
'use strict';
const assert = require('assert');
const { evidenceWords } = require('../lib/books-todo');
const line = evidenceWords({ no_tax_invoice: 0, no_file: 0, no_source: 3, open_queries: 0 });
assert.ok(/3 with no receipt/.test(line), line);
assert.ok(!/no source/.test(line), 'the old word is gone: ' + line);
console.log('fable-1130-14-todo-receipt-word: ok');
console.log('2 passed, 0 failed');
