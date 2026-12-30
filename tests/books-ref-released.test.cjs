'use strict';
// @guard
/* "Is this reference still held?" (lib/books-source-gen.released), by hand: held unless the latest entry under it is reversed AND it names a bank line, on a database that has the column. */
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const schema = require(path.join(ROOT, 'lib', 'schema'));
let column = true;
schema.hasColumn = async () => column;
const Gen = require(path.join(ROOT, 'lib', 'books-source-gen'));

const LINE = 'ev:expense:bank:0123456789abcdef01234567-3';
const undone = { entry_id: 'e1', entry_no: 'MJ-000001', reversal_entry_no: 'MJ-000002', tries: 1 };
const live = { entry_id: 'e1', entry_no: 'MJ-000001', reversal_entry_no: null, tries: 1 };
const HAND = [
  ['reversed, a bank line: released', undone, LINE, true, true],
  ['live, a bank line: held', live, LINE, true, false],
  ['reversed, an invoice reference: held', undone, 'pur:INV-7', true, false],
  ['reversed, a payment entry reference: held', undone, 'pay:0b1c', true, false],
  ['nothing stored: nothing to release', null, LINE, true, false],
  ['reversed, a bank line, column not there yet: held', undone, LINE, false, false]
];

(async () => {
  let ran = 0;
  for (const [name, seen, ref, has, want] of HAND) {
    column = has;
    assert.strictEqual(await Gen.released(seen, ref), want, name);
    ran += 1;
  }
  column = true;
  const event = { type: 'expense', source_ref: LINE };
  assert.strictEqual(await Gen.repostable(undone, event), true, 'a released line posts again');
  assert.strictEqual(event.source_gen, 1, 'as the next generation');
  assert.strictEqual(await Gen.repostable(undone, { type: 'reversal', source_ref: LINE }), false, 'a reversal is never a new generation');
  console.log('books-ref-released: ' + (ran + 3) + ' checks');
})().catch((error) => { console.error(error); process.exitCode = 1; });
