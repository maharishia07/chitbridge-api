// @guard
/**
 * fw3-statement-closing.test.cjs — Fable walk 22 Dec 2026, FW3-02 and FW3-01c.
 * Held here (pure, no database):
 *   1. a kept statement's LIST row carries its own closing (b922), so the Bank hub compares the next statement's opening with the previous one KEPT: shown() adds closing_minor
 *      only where the column was selected (a number, or null = not sent); the add answer keeps its shape.
 *   2. a payment set against an invoice that is already paid is a question, never a silent advance: the open figure of a named settled bill is 0 (books.openFor), and 0 open
 *      with bills named raises W1 nothing_owed, in the shop's words (books.overpaymentWarnings). The 409 ALREADY_PAID door that asks it is held by books-payments.test.cjs section 2.
 * CARD      16-finance/payments
 */
'use strict';
const assert = require('assert');
const F = require('../lib/bank-statement-file');
const Books = require('../lib/books');

const base = { id: 'f1', account_id: 'a1', period_from: '2026-12-05', period_to: '2026-12-18', currency: 'AUD', name: 's.csv', size: 10, mime: 'text/csv', kind: 'csv', source: 'owner', overlaps: false };
assert.strictEqual(F.shown(Object.assign({}, base, { closing_minor: '1167300' })).closing_minor, 1167300, 'a closing shows as a number');
assert.strictEqual(F.shown(Object.assign({}, base, { closing_minor: null })).closing_minor, null, 'no closing sent shows null, never 0');
assert.strictEqual(F.shown(Object.assign({}, base, { closing_minor: -125000 })).closing_minor, -125000, 'an overdrawn closing keeps its sign');
assert.ok(!('closing_minor' in F.shown(base)), 'a row that did not select the column (the add answer) has no closing_minor key');
assert.strictEqual(typeof F.closingCol, 'function', 'closingCol is exported for both list readers');

const PAID = 'c0000000-0000-4000-8000-00000000000a', OPEN = 'c0000000-0000-4000-8000-00000000000b';
const prop = { currency: 'AUD', open_minor: 110000, outstanding: { by_ref: { [PAID]: { kind: 'bill', outstanding_minor: 0 }, [OPEN]: { kind: 'bill', outstanding_minor: 110000 } } } };
assert.strictEqual(Books.openFor({ allocations: [{ against_ref: PAID, amount_minor: 55000 }] }, prop), 0, 'the named bill is paid: nothing is open on it, though the party owes 1,100.00 on another');
assert.strictEqual(Books.openFor({ allocations: [{ against_ref: OPEN, amount_minor: 55000 }] }, prop), 110000, 'the named bill is open: its own open figure');
const ask = Books.overpaymentWarnings({ allocations: [{ against_ref: PAID, amount_minor: 55000 }] }, 0, { amount_minor: 55000, currency: 'AUD', dir: 'in', displayName: 'Harbour Cafe Pty Ltd' });
assert.deepStrictEqual(ask.map((one) => one.code), ['nothing_owed'], 'a payment against the paid bill asks, in words');
assert.ok(/Nothing is owed by Harbour Cafe Pty Ltd/.test(ask[0].words), 'the words name the party');
assert.deepStrictEqual(Books.overpaymentWarnings({ allocations: [{ against_ref: OPEN, amount_minor: 55000 }] }, 110000, { amount_minor: 55000, currency: 'AUD', dir: 'in', displayName: 'Harbour Cafe Pty Ltd' }), [], 'against an open bill for less than is open: no question');
console.log('ok  fw3-statement-closing: 10 checks');
