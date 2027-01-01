#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/basowed-1224-closed-unpaid.test.cjs — basowed-1224 (rehearse-1224 R01, critic C01): A CLOSE IS NOT A PAYMENT. A return period closed in the books and never paid stays owed on every
 * screen (the Dashboard's tax line, the Cash view, the return page's closed state, the To do) until a payment naming it is recorded; all of them read ONE list (lib/books-still-owed returnsStillToPay).
 * Hand figures (AUD minor, the demo cafe of toolset/demo5 with a withholding on its first return so both parts are exercised; today 25 Dec 2026):
 *   FY27 Q1 (Jul-Sep), CLOSED, nothing paid: GST 830.00 (the close's carried figure) + PAYG withheld 1,500.00 (its form's W2 less payments naming it) = 2,330.00, due 28 Oct 2026 (passed)
 *   FY27 Q2 (Oct-Dec), open, holds today: GST 616.00 + PAYG withheld 1,000.00 = 1,616.00, due 28 Feb 2027
 *   the ledgers owe for tax in all (books-period gstPayableAt): 3,946.00. Two CARRIED totals must agree: 2,330.00 (the list) + 1,616.00 (the return page) = 3,946.00 (the ledger).
 *   After the Q1 payment (830.00 + 1,500.00 naming 2026-Q1): Q1 owes 0, the ledger 1,616.00: the total drops by exactly 2,330.00.
 * Stand-ins replace the readers of the books (the period table, the closed set, each period's figure, the close's carried figure for the closed card) so the test pins the RULE, not the SQL.
 * OWNS      the offline guard of lib/books-still-owed.js (returnsStillToPay · closedStillOf · boundByLedger), the tax line's owed_total_minor, the closed state's still_total_minor, the To do row of a BAS-type pack
 * OWNER     cb-accounting   CALLED BY scripts/guards.cjs (discovered)   CARD 16-finance/books-todo
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Still = require('../lib/books-still-owed');
const Cash = require('../lib/books-cashflow');
const CashReturn = require('../lib/books-cashflow-return');
const Periods = require('../lib/books-period');
const Start = require('../lib/books-start');
const Closed = require('../lib/books-closed-state');
const Todo = require('../lib/books-todo-return-owed');

const TODAY = '2026-12-25';
const Q1 = { period: '2026-Q1', label: 'FY27 Q1 (Jul-Sept 2026)', start: '2026-07-01', end: '2026-09-30', due: '2026-10-28' };
const Q2 = { period: '2026-Q2', label: 'FY27 Q2 (Oct-Dec 2026)', start: '2026-10-01', end: '2026-12-31', due: '2027-02-28' };
const AU = { id: 'AU', currency: 'AUD', payHeads: ['gst'], remitHeads: ['payg_withholding'], taxLedgers: { gst: { output: 'gst_output' }, payg_withholding: { output: 'payg_withholding_payable' } }, returns: { id: 'BAS', short: 'BAS' } };
const SHOP = { country: 'AU', currency: 'AUD' };
/* the books, as the stand-ins answer them: what Q1's own close carried, what was paid naming Q1, how Q1 is closed, what the ledgers owe in all */
const books = { carriedTax: 83000, paygOwed: 150000, ownClose: true, ledger: 394600, closedSet: ['2026-Q1'] };
CashReturn.heldQuery = async () => ({});
CashReturn.returnPeriodsAround = () => ({ ok: true, periods: [Q1, Q2] });
CashReturn.closedReturnsOf = async () => new Set(books.closedSet);
/* ACC-626: each period's own figure (the return less the payments naming it): Q1 what is left of its GST and withholding, any later day Q2 */
const ownFigure = async (db, entity, settings, asOf) =>
  asOf === Q1.start ? { payable_minor: books.carriedTax + books.paygOwed, still: { gst_minor: books.carriedTax, payg_minor: books.paygOwed }, start: Q1.start } : { payable_minor: 161600, start: Q2.start };
CashReturn.returnPeriodFigure = ownFigure;
Start.owedFromOf = async () => ({ day: '2026-07-01' });
Periods.closeSpan = (shop, body) => ({ key: 'BAS:' + body.period });
Periods.gstStillOwed = async () => ({ still_minor: books.carriedTax, closed: books.ownClose });
Periods.gstPayableAt = async () => ({ payable_minor: books.ledger, why: null });

let pass = 0;
const it = async (name, run) => { await run(); pass++; console.log('  ok   ' + name); };
const taxLine = (list) => Cash.gstLine({ payable_minor: books.ledger, period_minor: 161600, period_start: Q2.start, period_label: Q2.label, due_date: Q2.due, form: 'BAS', short: 'BAS', why: null, earlier_returns: list }, Cash.day(TODAY), Cash.day('2027-01-24'), 'AUD').line;
const todoRow = async (pack, shop) => { const rows = []; Todo.addReturnOwed((kind, count, words, action, items) => rows.push({ kind, count, words, action, items }), await Todo.returnOwedLine({}, 'e1', shop, pack, { fy: '2026-27', period: 5, start: '2026-11-01', end: '2026-11-30' }, TODAY)); return rows[0] || null; };

(async () => {
  let listed;
  await it('the list: Q1 is CLOSED and never paid, so it is still in it: 830.00 + 1,500.00 = 2,330.00, due 28 Oct, overdue (develop dropped every closed period)', async () => {
    listed = await CashReturn.earlierReturns({}, 'e1', SHOP, AU, TODAY, Q2.start);
    assert.deepStrictEqual(listed, [{ period: '2026-Q1', label: Q1.label, due_date: '2026-10-28', overdue: true, closed: true, payable_minor: 233000, gst_minor: 83000, payg_minor: 150000 }]);
  });
  await it('the Dashboard and Cash line: this period 1,616.00, earlier 2,330.00 named as Q1, and the total the ledgers owe 3,946.00 carried beside them', async () => {
    const line = taxLine(listed);
    assert.strictEqual(line.payable_minor, 161600);
    assert.strictEqual(line.owed_total_minor, 394600);
    assert.strictEqual(line.period_label, Q2.label);
    assert.deepStrictEqual(line.earlier.returns, [{ period: '2026-Q1', label: Q1.label, due_date: '2026-10-28', payable_minor: 233000, overdue: true }]);
    assert.strictEqual(line.earlier.other_minor, 0);
  });
  await it('two carried totals agree: the list (2,330.00) and the return page (1,616.00) come to what the ledgers owe (3,946.00); none is worked out from the other', async () => {
    const line = taxLine(listed);
    assert.strictEqual(listed[0].payable_minor + line.payable_minor, line.owed_total_minor); /* sum-ok: the test's own comparison of carried figures */
  });
  await it('the return page of the closed Q1 says the same 2,330.00 still to pay, by part (closed_state.still_total_minor, still_payg_minor)', async () => {
    const deps = { closeSpan: () => ({ key: 'BAS:2026-Q1' }), namedPayments: async () => ({ ok: true, output: {}, rcm: {}, lastDate: null }), gstStillOwed: async () => ({ still_minor: 83000, closed: true }), today: () => TODAY };
    const form = { payable_minor: 83000, payg_payable_minor: 150000, total_payable_minor: 233000 };
    const state = await Closed.closedStateOf(deps, { query: async () => ({ rows: [] }) /* no close record to read back */ }, 'e1', Object.assign({ country: 'AU' }, SHOP), {}, { state: 'set_off', period: '2026-Q1', start: Q1.start }, form);
    assert.strictEqual(state.still_to_pay_minor, 83000);
    assert.strictEqual(state.still_payg_minor, 150000);
    assert.strictEqual(state.still_total_minor, listed[0].payable_minor);
  });
  await it('the To do of a BAS-type pack names the period closed and not paid (count 1, its due day, the same 2,330.00 on the item, no amount in the sentence)', async () => {
    const row = await todoRow(AU, SHOP);
    assert.ok(row && row.kind === 'gst_due' && row.count === 1, JSON.stringify(row));
    assert.strictEqual(row.words, 'BAS ' + Q1.label + ' is closed but not paid, due by 28 Oct — that day has passed.');
    assert.strictEqual(row.action.label, 'Record payment');
    assert.deepStrictEqual(row.items, [{ period: '2026-Q1', name: Q1.label, due: '2026-10-28', overdue: true, owed_minor: 233000, currency: 'AUD' }]);
    assert.strictEqual(row.items[0].owed_minor, listed[0].payable_minor);
    assert.ok(!/\d,\d{3}|\$/.test(row.words), 'a cost-blind seat reads the sentence: it holds no amount');
  });
  await it('a payment naming Q1 (830.00 + 1,500.00) clears it everywhere: the list is empty, the total drops by exactly 2,330.00 to 1,616.00, no To do row', async () => {
    const before = taxLine(listed).owed_total_minor;
    Object.assign(books, { carriedTax: 0, paygOwed: 0, ledger: 161600 });
    const after = await CashReturn.earlierReturns({}, 'e1', SHOP, AU, TODAY, Q2.start), line = taxLine(after);
    assert.deepStrictEqual(after, []);
    assert.strictEqual(line.owed_total_minor, 161600);
    assert.strictEqual(before - line.owed_total_minor, 233000); /* sum-ok: the test's own comparison */
    assert.strictEqual(line.earlier, undefined);
    assert.strictEqual(await todoRow(AU, SHOP), null);
  });
  await it('paid in part (the GST 830.00 only): the 1,500.00 withheld is still named, on the list, the To do and the total', async () => {
    Object.assign(books, { carriedTax: 0, paygOwed: 150000, ledger: 161600 + 150000 });
    const part = await CashReturn.earlierReturns({}, 'e1', SHOP, AU, TODAY, Q2.start);
    assert.strictEqual(part[0].payable_minor, 150000);
    assert.strictEqual(taxLine(part).owed_total_minor, 311600);
    assert.strictEqual((await todoRow(AU, SHOP)).items[0].owed_minor, 150000);
  });
  await it('never more than the ledger owes: a closed period paid by a payment that names NO period is not shown as owing (the To do row is gone, the Cash line cuts it)', async () => {
    Object.assign(books, { carriedTax: 83000, paygOwed: 150000, ledger: 0 });
    assert.strictEqual(await todoRow(AU, SHOP), null);
    assert.deepStrictEqual(Still.boundByLedger([{ period: 'a', payable_minor: 500 }, { period: 'b', payable_minor: 700 }], 800, 'AUD'), { rows: [{ period: 'a', payable_minor: 100 }, { period: 'b', payable_minor: 700 }], left: 0 }); /* ACC-626: the oldest is paid first */
  });
  await it('a closed period is its own return figure, never the close carried running balance (ACC-626)', async () => {
    Object.assign(books, { carriedTax: 83000, paygOwed: 150000, ledger: 394600 });
    const carried = Periods.gstStillOwed;
    Periods.gstStillOwed = async () => ({ still_minor: 999999, closed: true });
    assert.strictEqual((await CashReturn.earlierReturns({}, 'e1', SHOP, AU, TODAY, Q2.start))[0].payable_minor, 233000);
    Periods.gstStillOwed = carried;
  });
  await it('an OPEN finished period reads the return page figure, as before (no change to what an unclosed return shows)', async () => {
    books.closedSet = [];
    CashReturn.returnPeriodFigure = async () => ({ payable_minor: 90000, start: Q1.start });
    assert.deepStrictEqual(await CashReturn.earlierReturns({}, 'e1', SHOP, AU, TODAY, Q2.start), [{ period: '2026-Q1', label: Q1.label, due_date: '2026-10-28', overdue: true, closed: false, payable_minor: 90000 }]);
    books.closedSet = ['2026-Q1'];
    CashReturn.returnPeriodFigure = ownFigure;
  });
  await it('another country, same list: a UAE VAT period closed and not paid is named with its own figure and no withholding (the pack has none)', async () => {
    const AE = { id: 'AE', currency: 'AED', payHeads: ['vat'], taxLedgers: { vat: { output: 'vat_output' } }, returns: { id: 'VAT201', short: 'VAT return' } };
    Object.assign(books, { carriedTax: 235000, paygOwed: 0, ledger: 235000 });
    const got = await CashReturn.earlierReturns({}, 'e2', { country: 'AE', currency: 'AED' }, AE, TODAY, Q2.start);
    assert.strictEqual(got.length, 1);
    assert.deepStrictEqual([got[0].payable_minor, got[0].gst_minor, got[0].payg_minor, got[0].closed], [235000, 235000, 0, true]);
  });
  await it('another country, its To do: the UAE shop keeps its own month row (VAT for November, the ONE month figure) and gets no second row', async () => {
    const AE = { id: 'AE', returns: { id: 'VAT201', short: 'VAT return' } };
    const realStill = Still.gstStillToPay, State = require('../lib/books-period-state'), realHeld = State.registrationHeld, realDue = CashReturn.returnDueFor;
    Still.gstStillToPay = async () => 12500; State.registrationHeld = async () => 'regular'; CashReturn.returnDueFor = () => ({ due_date: '2026-12-28', why: null });
    const row = await todoRow(AE, { country: 'AE' });
    Still.gstStillToPay = realStill; State.registrationHeld = realHeld; CashReturn.returnDueFor = realDue;
    assert.ok(row && /^VAT for November 2026 is still to pay, due by 28 Dec/.test(row.words) && row.items.length === 1 && row.items[0].owed_minor === 12500, JSON.stringify(row));
  });
  await it('guard: no country is typed in the reader or the row (the pack test asksReturns decides), and the row works no figure out itself', async () => {
    const code = (file) => fs.readFileSync(path.join(__dirname, '..', 'lib', file), 'utf8').split('\n').filter((line) => !/^\s*(\*|\/\*|\/\/)/.test(line)).join('\n');
    assert.ok(!/['"](IN|AE|AU|NZ)['"]/.test(code('books-still-owed.js')) && !/['"](IN|AE|AU|NZ)['"]/.test(code('books-todo-return-owed.js')));
    assert.ok(/asksReturns\(pack\)\) return closedUnpaidLine/.test(code('books-todo-return-owed.js')));
    assert.ok(/require\('\.\/books-still-owed'\)\.returnsStillToPay/.test(code('books-cashflow-return.js')), 'the Cash view reads the ONE list');
  });
  console.log(pass + ' passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
