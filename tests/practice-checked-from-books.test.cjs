'use strict';
// @guard
// tests/practice-checked-from-books.test.cjs - FW4-09 (Fable walk 22 Dec 2026, round 4): the practice list's "checked" quarter starts where the client's books do.
// A client whose books begin 1 Oct 2026 was headed "FY27 Q1 (Jul-Sep 2026)". checkedFromOf is the ONE start of the label and of the window: the later of the row's quarter start and the day the books are owed from.
// The owed-from day is books-start.owedFromIn (the owner's To do reads it too); it is stubbed here so the test needs no database.
const assert = require('assert');
const books = require('../lib/books-start');
const practice = require('../lib/books-practice');

let owed = '2026-10-01';
books.owedFromIn = () => ({ day: owed });
const row = (quarterStart) => ({ quarter_start: quarterStart, setting: { country: 'AU' }, identity: {}, books_start: '2026-10', gov: {} });

assert.strictEqual(practice.checkedFromOf(row('2026-07-01')), '2026-10-01', 'books begin 1 Oct: the quarter starts 1 Oct, not 1 Jul');
owed = '2026-03-01';
assert.strictEqual(practice.checkedFromOf(row('2026-07-01')), '2026-07-01', 'books older than the quarter: the quarter start stands');
owed = null;
assert.strictEqual(practice.checkedFromOf(row('2026-07-01')), '2026-07-01', 'no owed-from day: the quarter start stands');
assert.strictEqual(practice.checkedFromOf(row(null)), null, 'no quarter yet stays none');
console.log('practice-checked-from-books: ok');
