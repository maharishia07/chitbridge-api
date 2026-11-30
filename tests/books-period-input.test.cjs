// @guard
/**
 * tests/books-period-input.test.cjs — the readers of what the person typed at a period-end route (lib/books-period-input.js, split out of books-period.js).
 * OWNS      each rule once, no DB: a plain question is a 400 (never a 500), a refusal is marked refused, a typed amount is a whole positive minor-unit number, a day is a real calendar day
 *           in a year the books hold and a date-time is refused (never cut), a month is YYYY-MM of a real month, a client reference over 80 is refused (never cut).
 * CALLED BY scripts/guards.cjs (discovered by the marker above) · CI
 * FLOW      typed value ──▶ the reader ──▶ a value, or a thrown question / refusal; books-period re-exports the same functions (one definition)
 * CARD      16-finance/month-and-year-end
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Input = require('../lib/books-period-input');
const Period = require('../lib/books-period');

test('the period module re-exports the same readers: one definition, never a copy', () => {
  for (const name of ['refuse', 'amountOf', 'isCalendarDay', 'dateGiven', 'monthGiven', 'dateOf', 'refOf']) assert.equal(Period[name], Input[name], name);
  assert.equal(Period.ask, Input.ask);
});
test('a plain question is a 400 and a refusal is marked refused', () => {
  const question = Input.ask('Which date?');
  assert.equal(question.status, 400);
  assert.equal(question.code, 'BOOKS_BAD_REQUEST');
  const refusal = Input.refuse('Not allowed.', 'BOOKS_X');
  assert.equal(refusal.refused, true);
  assert.equal(refusal.code, 'BOOKS_X');
  assert.equal(Input.refuse('x').code, 'BOOKS_REFUSED');
});
test('an amount: minor units win, rupees convert, zero and non-whole numbers are refused', () => {
  assert.equal(Input.amountOf({ cost_minor: 12345 }, 'cost', 'INR'), 12345);
  assert.equal(Input.amountOf({ cost: 123.45 }, 'cost', 'INR'), 12345);
  assert.equal(Input.amountOf({}, 'cost', 'INR', { optional: true }), null);
  assert.equal(Input.amountOf({ cost_minor: 0 }, 'cost', 'INR', { zero: true }), 0);
  assert.throws(() => Input.amountOf({}, 'cost', 'INR', { ask: 'What did it cost?' }), /What did it cost\?/);
  assert.throws(() => Input.amountOf({ cost_minor: 0 }, 'cost', 'INR'), (e) => e.status === 400);
  assert.throws(() => Input.amountOf({ cost_minor: 100.5 }, 'cost', 'INR'), (e) => e.status === 400); /* never rounded */
  assert.throws(() => Input.amountOf({ cost_minor: '1e3' }, 'cost', 'INR'), (e) => e.status === 400); /* a string is a question, never 1000 */
});
test('a day: a real calendar day in a year the books hold; a date-time is refused, never cut', () => {
  assert.equal(Input.isCalendarDay('2024-02-29'), true);
  assert.equal(Input.isCalendarDay('2025-02-30'), false);
  assert.equal(Input.isCalendarDay('0001-01-01'), false);
  assert.equal(Input.isCalendarDay('9999-12-31'), false);
  assert.equal(Input.dateGiven('2026-10-01', 'date', 'fallback'), '2026-10-01');
  assert.equal(Input.dateGiven('', 'date', 'fallback'), 'fallback');
  assert.throws(() => Input.dateGiven('2026-10-01T23:59:00Z', 'date', null), (e) => e.code === 'DATE_INVALID' && /date only/.test(e.message));
  assert.throws(() => Input.dateGiven('03/10/2026', 'date', null), (e) => e.code === 'DATE_INVALID' && e.field === 'date');
  assert.throws(() => Input.dateOf({ date: '' }, 'date', '2026-10-01'), (e) => e.code === 'DATE_INVALID'); /* sent but empty: never the fallback */
  assert.equal(Input.dateOf({}, 'date', '2026-10-01'), '2026-10-01');
});
test('a month is YYYY-MM of a real month; anything else is refused, never the fallback', () => {
  assert.equal(Input.monthGiven('2026-10', 'month', null), '2026-10');
  assert.equal(Input.monthGiven(undefined, 'month', '2026-01'), '2026-01');
  for (const bad of ['abc', '2026-13', '9999-12']) assert.throws(() => Input.monthGiven(bad, 'month', '2026-01'), (e) => e.code === 'DATE_INVALID', bad);
});
test('a client reference over 80 characters is refused, never cut', () => {
  assert.equal(Input.refOf({ client_ref: 'MAR-2026' }), 'MAR-2026');
  assert.throws(() => Input.refOf({ client_ref: 'x'.repeat(81) }));
});
