// @guard
'use strict';
/**
 * tests/books-return-notes.test.cjs — UNIT tests of lib/books-return-notes.js (split out of books-period.js, no behaviour change): the return answer's notes, the VAT201 pickers and the
 * refusal for a pack with no return of its own. Offline; pure functions.
 * OWNS      settledNoteOf · notesOf (the basis line for a BAS, then the engine's notes, then the left-out sentence) · withPickers (VAT201 only) · noReturnRefusal (India reads its returns from the rail, a country with no return is refused, never guessed)
 */
const assert = require('assert');
const N = require('../lib/books-return-notes');
let pass = 0;
const it = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

it('settledNoteOf: nothing left out says nothing; entries left out say how many', () => {
  assert.deepStrictEqual(N.settledNoteOf({ leftOut: 0 }), []);
  assert.ok(/\(2\) are left out of the boxes/.test(N.settledNoteOf({ leftOut: 2 })[0]));
});
it('notesOf: a BAS carries its basis line first, any other form does not; the engine notes follow, then the left-out sentence', () => {
  const bas = N.notesOf({ tax_basis: 'cash', notes: ['engine note'] }, { leftOut: 1 }, 'BAS');
  assert.strictEqual(bas.length, 3);
  assert.ok(/cash/i.test(bas[0]));
  assert.strictEqual(bas[1], 'engine note');
  const other = N.notesOf({ notes: ['engine note'] }, { leftOut: 0 }, 'VAT201');
  assert.deepStrictEqual(other, ['engine note']);
});
it('notesOf: an answer with no notes and no left-out entry on a non-BAS form has no note (edge: empty)', () => {
  assert.deepStrictEqual(N.notesOf({}, { leftOut: 0 }, 'GSTR3B'), []);
});
it('withPickers: VAT201 gets the pack tables, every other form is returned as it came', () => {
  const vat = N.withPickers({ a: 1 }, { id: 'VAT201', emirates: ['Dubai'], staggers: { A: 1 } });
  assert.deepStrictEqual(vat.emirates, ['Dubai']);
  assert.deepStrictEqual(vat.staggers, { A: 1 });
  const plain = { a: 1 };
  assert.strictEqual(N.withPickers(plain, { id: 'BAS' }), plain);
  assert.strictEqual(plain.emirates, undefined);
});
it('noReturnRefusal: India is refused with the rail sentence, another pack with no return is refused by name (never a guess), both carry the pack id', () => {
  const india = N.noReturnRefusal({ id: 'IN' });
  assert.ok(/on the rail/.test(india.message));
  assert.strictEqual(india.pack, 'IN');
  const other = N.noReturnRefusal({ id: 'ZZ' });
  assert.ok(/No return is built for the ZZ pack/.test(other.message));
  assert.strictEqual(other.pack, 'ZZ');
});
console.log('\n' + pass + ' passed');
