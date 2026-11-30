// @guard
/**
 * books-due-units.test.cjs — the ONE due-date reader and the overdue-tax cash item (lib/books-due.js, ACC-412). Offline, no database.
 * Unit per rule · the refusal path (no due date and no days: no invented date) · fail closed (no terms is flagged, never "not yet due"). Run: node tests/books-due-units.test.cjs
 * CARD 16-finance/receivables-and-payables
 */
'use strict';
const path = require('path');
const { dueOf, taxItems } = require(path.join(__dirname, '..', 'lib', 'books-due'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const plus = (o) => '2026-10-' + String(1 + o.credit_days).padStart(2, '0');

ok('its own due date wins, with terms', JSON.stringify(dueOf({ date: '2026-10-01', due_date: '2026-10-20' }, 30, plus)) === '{"due_date":"2026-10-20","no_terms":false}');
ok('no due date: bill date + the credit days', JSON.stringify(dueOf({ date: '2026-10-01' }, 9, plus)) === '{"due_date":"2026-10-10","no_terms":false}');
ok('a due date equal to the bill date and no days anywhere is no_terms', dueOf({ date: '2026-10-01', due_date: '2026-10-01' }, null, plus).no_terms === true);
ok('refusal: no due date and no days gives the bill date, never an invented one', dueOf({ date: '2026-10-01' }, undefined, plus).due_date === '2026-10-01');
ok('fail closed: no terms is flagged, never not-yet-due forever', dueOf({ date: '2026-10-01' }, null, plus).no_terms === true);
ok('no date at all stays null, flagged', JSON.stringify(dueOf({}, null, plus)) === '{"due_date":null,"no_terms":true}');

const dayOf = (n) => 'D' + n;
ok('no tax line: no items', taxItems({ item: null, line: null }, null, 5, dayOf).length === 0);
const own = { id: 1 };
ok('the period item is kept first', taxItems({ item: own, line: null }, null, 5, dayOf)[0] === own);
const early = { overdue_minor: 700 };
const got = taxItems({ item: null, line: { earlier: early } }, { short: 'BAS' }, 5, dayOf);
ok('an overdue earlier tax is one item counted today, named for the return', got.length === 1 && got[0].amount_minor === 700 && got[0].date === 'D5' && got[0].name === 'BAS' && got[0].overdue === true);
ok('and the line says what it counted', early.counted_minor === 700);
ok('refusal: nothing overdue adds no item and counts nothing', taxItems({ item: null, line: { earlier: { overdue_minor: 0 } } }, null, 5, dayOf).length === 0);
console.log(pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
