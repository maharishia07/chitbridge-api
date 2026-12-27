'use strict';
/**
 * tests/books-vat-periods.test.cjs — the UAE VAT201 period table (lib/books-vat-periods.vatPeriods): one case per rule, the refusal and the fail-closed path. No database.
 * Run: node tests/books-vat-periods.test.cjs
 */
// @guard
const assert = require('assert');
const path = require('path');
const { vatPeriods } = require(path.join(__dirname, '..', 'lib', 'books-vat-periods'));
const pack = require(path.join(__dirname, '..', 'lib', 'regulation')).packFor('AE');

const refused = [];
const refuse = (why) => {
  refused.push(why);
  return Object.assign(new Error(why), { refused: true });
};

/* rule: with a stagger the table is last year's and this year's periods, in that order, and the stagger is answered back as a number */
const asked = vatPeriods(pack, { stagger: '1' }, '2026-08-15', refuse);
assert.strictEqual(asked.asked.stagger, 1);
assert.ok(asked.periods.length >= 8, 'two years of quarters: ' + asked.periods.length);
assert.ok(asked.periods[0].start.startsWith('2025') && asked.periods[asked.periods.length - 1].start.startsWith('2026'), 'last year first, this year last');
assert.ok(asked.periods.every((row) => row.period && row.start && row.end && row.due), 'each period carries its days and its due date');

/* rule: a word stagger is answered as the word */
assert.strictEqual(vatPeriods(pack, { stagger: 'Monthly' }, '2026-08-15', refuse).asked.stagger, 'monthly');

/* fail-closed: no stagger is never guessed: no period, and the question is named */
for (const query of [{}, { stagger: '' }]) {
  const none = vatPeriods(pack, query, '2026-08-15', refuse);
  assert.deepStrictEqual(none.periods, []);
  assert.strictEqual(none.needs, 'stagger');
  assert.ok(none.why, 'the question is said in words');
}

/* refusal path: a stagger the table does not know is refused with the caller's own refusal, never an empty or a partial table */
assert.throws(() => vatPeriods(pack, { stagger: '9' }, '2026-08-15', refuse), (error) => error.refused === true);
assert.strictEqual(refused.length, 1);

console.log('books-vat-periods: all cases pass');
