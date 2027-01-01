'use strict';
// @guard
/**
 * tests/bas-reply-keys.test.cjs - GET /returns sends an allow-list of keys (books-box-rows.returnReply). A key the reader makes and the list does not name was dropped with no word (tax_basis and cash_waiting, 6 to 31 Dec 2026).
 * Every `out.<key> =` in the places that build the answer, and every key of the objects merged into it, must come through. A new key: name it in returnReply.
 * Run: node tests/bas-reply-keys.test.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const lib = (name) => path.join(__dirname, '..', 'lib', name);
const { returnReply } = require('../lib/books-box-rows');

const source = (name) => fs.readFileSync(lib(name), 'utf8');
const assigned = (text) => Array.from(text.matchAll(/\bout\.([a-z_]+) =[^=]/g), (match) => match[1]);
/* the reader's own part of books-period.js: other functions of that file have an `out` of their own */
const period = source('books-period.js'), from = period.indexOf('async function withOptionalKeys'), to = period.indexOf('module.exports');
assert.ok(from > 0 && to > from, 'the reader of the return was not found in books-period.js');
const made = assigned(period.slice(from, to))
  .concat(assigned(source('books-return-tax-basis.js')), assigned(source('books-return-notes.js')))
  .concat(['credit_waiting', 'tax_basis', 'cash_waiting', 'links_waiting', 'reconciliation']); /* merged in by Object.assign: answerKey, answerKeys, flagLinksWaiting, bridgeOf */
assert.ok(made.includes('late_empty') && made.includes('closed_state'), 'the scan reads the reader: ' + made.join(' '));

const reply = returnReply(Object.fromEntries(made.map((key) => [key, 'x'])));
const dropped = Array.from(new Set(made)).filter((key) => reply[key] !== 'x');
assert.deepStrictEqual(dropped, [], 'made by the reader and dropped by returnReply: ' + dropped.join(', '));
console.log('bas-reply-keys: ' + new Set(made).size + ' keys, 3 checks');
