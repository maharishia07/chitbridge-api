/**
 * state-of-gstin-one-home.test.cjs — ONE reader of the state a GSTIN opens with (STD 2b, "same value, same helper", the owner 4 Dec 2026).
 * HAND FIGURES: '27AAAAA0000A1Z5' opens with state 27; '99', 'XX', '', null and a number with letters where the digits belong give 27/99/null as the fixture
 * says (tests/fixtures/state-of-gstin-old-answers.json, recorded from the old copies before they were deleted: all 100 two-digit prefixes plus junk).
 * Two parts: (1) lib/buyer-state.stateOfGstin answers every fixture row as the old copies did, and lib/tax-lines re-exports that same function, and the adopted
 * profile-map copy (engines own it, the browser reads it) still agrees; (2) no file in lib/, routes/ or middleware/ defines a second reader: a `function stateOfGstin`,
 * or the inline  /^\d{2}/.test(x) ? x.slice(0, 2)  shape, outside buyer-state.js and the files adopted from the engines (first line "ADOPTED").
 * Run: node tests/state-of-gstin-one-home.test.cjs (pure; no database)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/buyer-state.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const buyerState = require('../lib/buyer-state');
const taxLines = require('../lib/tax-lines');
const profileMap = require('../lib/profile-map');

const FIXTURE = require('./fixtures/state-of-gstin-old-answers.json');
const INPUT_OF = { undefined: () => undefined, null: () => null, object: () => ({}), number: (text) => Number(text), string: (text) => text };

/* (1) the same answers as the old copies, row by row */
let rows = 0;
for (const row of FIXTURE.rows) {
  const input = row.kind === 'undefined' ? undefined : row.kind === 'null' ? null : row.kind === 'object' ? {} : INPUT_OF[row.kind](row.input);
  assert.strictEqual(buyerState.stateOfGstin(input), row.expected, 'one helper, row ' + JSON.stringify(row.input) + ' (' + row.kind + ')');
  assert.strictEqual(profileMap.stateOfGstin(input), row.expected, 'the adopted profile-map copy agrees, row ' + JSON.stringify(row.input));
  rows++;
}
assert.ok(rows >= 100, 'the fixture holds the 100 prefixes and the junk: ' + rows);
assert.strictEqual(taxLines.stateOfGstin, buyerState.stateOfGstin, 'tax-lines re-exports the one helper, it does not define its own');
assert.strictEqual(buyerState.stateOfGstin('27AAAAA0000A1Z5'), '27', 'hand figure: Maharashtra');
assert.strictEqual(buyerState.stateOfGstin('AB27AAAAA0000A1Z5'), null, 'letters where the digits belong: no state');
for (const code of Object.keys(profileMap.STATE_NAMES)) assert.strictEqual(buyerState.stateOfGstin(code + 'AAAAA0000A1Z5'), code, 'every state in STATE_NAMES reads back: ' + code);

/* (2) no fourth copy */
/* the UNCHECKED look-alike: the first two characters of a gstin-named value taken with no digit test, so 'AB..' reads as state 'AB' (13 Dec: gst-returns, books-tally and the till had it) */
const UNCHECKED_SLICE = /gstin\w*\)?\s*(?:\|\|\s*(?:''|""))?\)?\s*\.(?:slice|substring|substr)\(\s*0\s*,\s*2\s*\)/i;
const SECOND_DEFINITION = [UNCHECKED_SLICE, /function\s+stateOfGstin\s*\(/, /\bstateOfGstin\s*=\s*(?:\(|function|[a-z_]+\s*=>)/, /\/\^\\d\{2\}\/\.test\(\s*([\w.]+)\s*\)\s*\?\s*\1\.slice\(0,\s*2\)/];
function copiesIn(source) { return SECOND_DEFINITION.filter((shape) => shape.test(source)).length; }
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : entry.name.endsWith('.js') ? [path.join(dir, entry.name)] : []));
}
const root = path.join(__dirname, '..');
const found = [];
for (const dir of ['lib', 'routes', 'middleware']) {
  if (!fs.existsSync(path.join(root, dir))) continue;
  for (const file of walk(path.join(root, dir))) {
    const text = fs.readFileSync(file, 'utf8');
    const adopted = /^\/\* ADOPTED/.test(text);
    if (path.basename(file) !== 'buyer-state.js' && !adopted && copiesIn(text)) found.push(path.relative(root, file).replace(/\\/g, '/'));
  }
}
assert.deepStrictEqual(found, [], 'a second reader of the GSTIN state: use lib/buyer-state.stateOfGstin: ' + found.join(', '));

/* the guard itself bites: a planted copy of each shape is seen, the real home is not mistaken */
assert.strictEqual(copiesIn('function stateOfGstin(g) { return null; }'), 1, 'planted named copy is seen');
assert.strictEqual(copiesIn('const stateOfGstin = (g) => g;'), 1, 'planted arrow copy is seen');
assert.strictEqual(copiesIn("const s = /^\\d{2}/.test(gstin) ? gstin.slice(0, 2) : null;"), 2, 'planted inline copy is seen, by the inline shape and by the gstin-slice shape');
for (const planted of ["state: String(options.gstin).slice(0, 2)", "String(party.gstin || '').substring(0, 2)", "b.Gstin.substr(0,2)", "(gstin).slice(0, 2)"]) assert.strictEqual(copiesIn(planted), 1, 'planted unchecked slice is seen: ' + planted);
assert.strictEqual(copiesIn('const prefix = String(period).slice(0, 2);'), 0, 'a slice of something else is not a copy');
assert.strictEqual(copiesIn("const { stateOfGstin } = require('./buyer-state');"), 0, 'importing the helper is not a copy');
console.log('state-of-gstin-one-home: ' + rows + ' fixture rows, ' + Object.keys(profileMap.STATE_NAMES).length + ' states, no second reader · ' + (2 * rows + Object.keys(profileMap.STATE_NAMES).length + 9) + ' checks');
