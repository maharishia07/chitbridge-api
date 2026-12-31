#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/books-bank-tax-once-1230.test.cjs — ACC-591: a tax office payment on a bank line (or + Entry "Pay tax") is never booked twice and never booked wholly to GST while a BAS is still to be closed.
 * Hand figures are AUD minor units. Books start 1 Jul 2026, quarterly BAS. The stand-ins replace only the books' readers (the stored entry, the closed periods, the period table, each return and the payments
 * naming it); the judgement and the pairing (books-remit-heads bankPayment, periodDue, basDue) are the real ones.
 * OWNS      the offline guard of books-remit-heads bankPayment
 * OWNER     cb-accounting   CALLED BY scripts/guards.cjs (discovered)   CARD 16-finance/month-and-year-end
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const db = require('../db');
const Books = require('../lib/books');
const Store = require('../lib/books-store');
const Periods = require('../lib/books-period');
const Start = require('../lib/books-start');
const CashReturn = require('../lib/books-cashflow-return');
const Remit = require('../lib/books-remit-heads');

const SHOP = { country: 'AU', functional_currency: 'AUD' };
const PACK = Books.packOf(SHOP);
const PAYG = Remit.remitHeadsOf(PACK)[0].head;
const X = { entity: 'e1', s: SHOP, cur: 'AUD' };
const Q1 = { period: 'q1', label: 'Jul-Sep 2026', start: '2026-07-01', end: '2026-09-30' };
const Q2 = { period: 'q2', label: 'Oct-Dec 2026', start: '2026-10-01', end: '2026-12-31' };
const Q3 = { period: 'q3', label: 'Jan-Mar 2027', start: '2027-01-01', end: '2027-03-31' };

let books;
const fresh = (change) => (books = Object.assign({ gst: { q1: 0, q2: 0, q3: 0 }, payg: { q1: 0, q2: 0, q3: 0 }, named: {}, closed: [], stored: null, rows: [] }, change));
db.withEntity = async (entity, work) => work({});
Store.entryBySource = async () => books.stored;
Store.entryDebitsByRole = async () => books.rows;
CashReturn.closedReturnsOf = async () => new Set(books.closed);
CashReturn.returnPeriodsAround = () => ({ ok: true, periods: [Q1, Q2, Q3] });
CashReturn.heldQuery = async () => ({});
Start.owedFromOf = async () => ({ day: '2026-07-01' });
Periods.closeSpan = (settings, body) => ({ key: body.period, label: [Q1, Q2, Q3].find((item) => item.period === body.period).label });
Periods.taxReturn = async (entity, settings, query) => {
  const gst = books.gst[query.period],
    payg = books.payg[query.period];
  return { payable_minor: gst, payg_payable_minor: payg, total_payable_minor: gst + payg };
};
Periods.namedPayments = async (handle, entity, settings, pack, span) => ({ ok: true, output: books.named[span.key] || {}, rcm: {}, lastDate: books.named[span.key] ? '2027-01-28' : null });

const refuse = (words) => Object.assign(new Error(words), { refused: true });
const pay = (minor, date) => Remit.bankPayment(X, PACK, minor, { refuse, toRupees: (value) => value / 100, date: date || '2027-01-20', ref: 'ev:tax_payment:bank:x-1' });

let pass = 0;
const it = async (name, run) => {
  await run();
  pass++;
  console.log('  ok   ' + name);
};

(async () => {
  await it('Oct-Dec ended and not closed, 506.50: refused "Close it first", nothing judged as GST', async () => {
    fresh({ closed: ['q1'], gst: { q1: 0, q2: 2650, q3: 0 }, payg: { q1: 0, q2: 52000, q3: 0 } });
    await assert.rejects(pay(50650), /Close the Oct-Dec 2026 BAS first/);
  });
  await it('closed, 1,000.00 GST and 200.00 withheld, 1,200.00 paid: split and the period named', async () => {
    fresh({ closed: ['q2'], gst: { q1: 0, q2: 100000, q3: 0 }, payg: { q1: 0, q2: 20000, q3: 0 } });
    assert.deepStrictEqual(await pay(120000), { heads: { gst: 1000, [PAYG]: 200 }, tax_period: 'q2' });
  });
  await it('the same 1,200.00 again after it was paid: refused, with the day of the first', async () => {
    fresh({ closed: ['q1', 'q2'], gst: { q1: 0, q2: 100000, q3: 0 }, payg: { q1: 0, q2: 20000, q3: 0 }, named: { q2: { gst: 100000, [PAYG]: 20000 } } });
    await assert.rejects(pay(120000), /Oct-Dec 2026 BAS was already paid on .*2027/);
  });
  await it('a payment dated inside the first BAS period of the books posts as before', async () => {
    fresh({ gst: { q1: 50000, q2: 0, q3: 0 } });
    assert.strictEqual(await pay(50000, '2026-08-15'), null);
  });
  await it('a tax-only BAS owing 1,613.45: the whole-dollar 1,613.00 is not refused (rounding is not built yet)', async () => {
    fresh({ closed: ['q2'], gst: { q1: 0, q2: 161345, q3: 0 } });
    assert.strictEqual(await pay(161300), null);
  });
  await it('the running quarter holds wages tax and nothing is closed owing: a payment is refused, it is named through the tax payment door', async () => {
    fresh({ closed: ['q1', 'q2'], payg: { q1: 0, q2: 0, q3: 30000 } });
    await assert.rejects(pay(10000, '2027-01-20'), /tax payment door/);
  });
  await it('the same bank line sent again answers what was stored, whatever is owed now', async () => {
    fresh({ closed: ['q1', 'q2'], stored: { entry_id: 'p1' }, rows: [{ role: PACK.taxLedgers.gst.output, dr_minor: 100000 }, { role: PACK.taxLedgers[PAYG].output, dr_minor: 20000 }] });
    assert.deepStrictEqual(await pay(120000), { heads: { gst: 1000, [PAYG]: 200 } });
  });
  console.log(pass + ' passed');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
