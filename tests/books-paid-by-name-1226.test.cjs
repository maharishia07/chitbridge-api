#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/books-paid-by-name-1226.test.cjs — ACC-626: a tax payment that names a period comes off that period, open or closed; one that names none pays the oldest first.
 * Found on a monthly BAS shop: Oct owed 1,000.00, Nov 1,500.00, both finished; 1,000.00 paid naming Oct; the screens said Oct 1,000.00 and Nov 500.00 overdue. Right: only Nov 1,500.00.
 * Hand figures are AUD minor units. The stand-ins replace only the books' readers (the period table, the return of a period, the payments naming it); the figure, the list and the bound are the real ones.
 * The SQL that leaves a reversed payment out of the named ones (books-store taxPaymentsNaming) is not run here.
 * OWNS      the offline guard of books-cashflow-return returnPeriodFigure · books-still-owed returnsStillToPay, boundByLedger, gstStillToPay · books-remit-heads dueOfNamed
 * OWNER     cb-accounting   CALLED BY scripts/guards.cjs (discovered)   CARD 16-finance/books-todo
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const Books = require('../lib/books');
const Store = require('../lib/books-store');
const Periods = require('../lib/books-period');
const State = require('../lib/books-period-state');
const Start = require('../lib/books-start');
const Remit = require('../lib/books-remit-heads');
const CashReturn = require('../lib/books-cashflow-return');
const Still = require('../lib/books-still-owed');
const Closed = require('../lib/books-closed-state');
const Overpay = require('../lib/books-overpay');

const SHOP = { country: 'AU', functional_currency: 'AUD' };
const PACK = Books.packOf(SHOP);
const PAYG = Remit.remitHeadsOf(PACK)[0].head;
const TODAY = '2026-12-10';
const DECEMBER = '2026-12-01';
const OCT = { period: 'oct', label: 'Oct 2026', start: '2026-10-01', end: '2026-10-31', due: '2026-11-21' };
const NOV = { period: 'nov', label: 'Nov 2026', start: '2026-11-01', end: '2026-11-30', due: '2026-12-01' };

/* the books as the stand-ins answer them: each period's return (GST and PAYG withheld), what was paid naming it, which periods are closed */
let books;
const fresh = (change) => (books = Object.assign({ gst: { oct: 100000, nov: 150000 }, payg: { oct: 0, nov: 0 }, named: {}, closed: [], readable: true }, change));
Periods.taxReturn = async (entity, settings, query) => {
  const item = [OCT, NOV].find((period) => period.start.slice(0, 7) === String(query.on).slice(0, 7)),
    gst = books.gst[item.period],
    payg = books.payg[item.period];
  return { period: { period: item.period, start: item.start }, payable_minor: gst, payg_payable_minor: payg, total_payable_minor: gst + payg, net_minor: gst };
};
Periods.closeSpan = (settings, body) => ({ key: body.period });
Periods.namedPayments = async (handle, entity, settings, pack, span) => (books.readable ? { ok: true, output: books.named[span.key] || {}, rcm: {} } : { ok: false, note: 'unreadable' });
State.heldAnswersInto = async () => ({});
CashReturn.returnPeriodsAround = () => ({ ok: true, periods: [OCT, NOV] });
CashReturn.closedReturnsOf = async () => new Set(books.closed);
Start.owedFromOf = async () => ({ day: '2026-07-01' });

const list = (before) => Still.returnsStillToPay({}, 'e1', SHOP, PACK, { asOf: TODAY, before: before || DECEMBER });
const short = (rows) => rows.map((row) => [row.period, row.payable_minor]);
/** the list as the Cash line shows it: never more than the ledger owes */
const shown = async (ledger) => short(Still.boundByLedger(await list(), ledger, 'AUD').rows);

let pass = 0;
const it = async (name, run) => {
  await run();
  pass++;
  console.log('  ok   ' + name);
};

(async () => {
  await it('Oct 1,000.00 and Nov 1,500.00, 1,000.00 paid naming Oct: only Nov 1,500.00', async () => {
    fresh({ named: { oct: { gst: 100000 } } });
    assert.deepStrictEqual(await shown(150000), [['nov', 150000]]);
  });
  await it('the same 1,000.00 naming no period pays the oldest first: only Nov 1,500.00', async () => {
    fresh();
    assert.deepStrictEqual(await shown(150000), [['nov', 150000]]);
  });
  await it('300.00 naming no period: Oct 700.00, Nov 1,500.00', async () => {
    fresh();
    assert.deepStrictEqual(await shown(220000), [['oct', 70000], ['nov', 150000]]);
  });
  await it('1,200.00 paid naming Oct (more than it owes): Oct nil, the other 200.00 comes off Nov: 1,300.00', async () => {
    fresh({ named: { oct: { gst: 120000 } } });
    assert.deepStrictEqual(await shown(130000), [['nov', 130000]]);
  });
  await it('both closed and nothing paid: each period its own figure, Oct 1,000.00 and Nov 1,500.00 (never the running balance)', async () => {
    fresh({ closed: ['oct', 'nov'] });
    const rows = await list();
    assert.deepStrictEqual(rows.map((row) => [row.period, row.payable_minor, row.closed, row.gst_minor, row.payg_minor]), [['oct', 100000, true, 100000, 0], ['nov', 150000, true, 150000, 0]]);
    assert.deepStrictEqual(await shown(250000), [['oct', 100000], ['nov', 150000]]);
  });
  await it('closed after the payment: the same as before the close, counted once', async () => {
    fresh({ named: { oct: { gst: 100000 } }, closed: ['oct'] });
    assert.deepStrictEqual(await shown(150000), [['nov', 150000]]);
  });
  await it('the payment reversed (no payment names Oct any more), Oct closed: both owed again', async () => {
    fresh({ closed: ['oct'] });
    assert.deepStrictEqual(await shown(250000), [['oct', 100000], ['nov', 150000]]);
  });
  await it('GST 600.00 and PAYG 400.00 for Oct, the GST paid by name: 400.00 withheld is still Oct', async () => {
    fresh({ gst: { oct: 60000, nov: 150000 }, payg: { oct: 40000, nov: 0 }, named: { oct: { gst: 60000 } }, closed: ['oct'] });
    const rows = await list();
    assert.deepStrictEqual([rows[0].payable_minor, rows[0].gst_minor, rows[0].payg_minor], [40000, 0, 40000]);
    fresh({ gst: { oct: 60000, nov: 150000 }, payg: { oct: 40000, nov: 0 }, named: { oct: { gst: 60000, [PAYG]: 40000 } } });
    assert.deepStrictEqual(short(await list()), [['nov', 150000]]);
  });
  await it('a payment naming the period that holds the day comes off its figure too: Nov 1,500.00 less 1,000.00 = 500.00', async () => {
    fresh({ named: { nov: { gst: 100000 } } });
    assert.strictEqual((await CashReturn.returnPeriodFigure({}, 'e1', SHOP, '2026-11-10')).payable_minor, 50000);
  });
  await it('the To do bounds the whole list before keeping the closed: Oct closed 1,000.00, Nov open 1,500.00, 1,000.00 paid naming no period = no Oct row', async () => {
    fresh({ closed: ['oct'] });
    const figure = CashReturn.returnPeriodFigure,
      held = Periods.gstPayableAt;
    CashReturn.returnPeriodFigure = async (db, entity, settings, asOf) => (asOf === TODAY ? { payable_minor: 0, start: DECEMBER } : figure(db, entity, settings, asOf));
    Periods.gstPayableAt = async () => ({ payable_minor: 150000, why: null });
    assert.deepStrictEqual(await Still.closedUnpaidToday({}, 'e1', SHOP, PACK, TODAY), []);
    Periods.gstPayableAt = async () => ({ payable_minor: 250000, why: null });
    assert.deepStrictEqual(short(await Still.closedUnpaidToday({}, 'e1', SHOP, PACK, TODAY)), [['oct', 100000]]);
    CashReturn.returnPeriodFigure = figure;
    Periods.gstPayableAt = held;
  });
  await it('when the payments naming a period cannot be read, the return figure stands, never 0', async () => {
    fresh({ named: { oct: { gst: 100000 } }, readable: false });
    assert.deepStrictEqual(short(await list()), [['oct', 100000], ['nov', 150000]]);
  });
  await it('every tax head of a pack and its reverse charge count as paid (not only the first head)', async () => {
    const pack = { currency: 'INR', payHeads: ['cgst', 'sgst'] };
    const due = Remit.dueOfNamed(pack, { payable_minor: 100000 }, { output: { cgst: 30000, sgst: 30000 }, rcm: { sgst: 10000 } });
    assert.strictEqual(due.still_total_minor, 30000);
  });
  await it('the month figure of the To do: a payment written tax_payment counts (500.00 paid = nothing owed), a reversed one does not', async () => {
    const month = { fy: '2026-27', period: 8, start: '2026-11-01', end: '2026-11-30' };
    Periods.gstStillOwed = async () => null;
    Periods.gstPayableAt = async () => ({ payable_minor: 50000, why: null });
    const paid = { entry_id: 'p1', event_type: 'tax_payment', total_minor: 50000, reverses_entry_id: null };
    const AE = { country: 'AE', functional_currency: 'AED' };
    Store.entries = async () => [paid];
    assert.strictEqual(await Still.gstStillToPay({}, 'e1', AE, Books.packOf(AE), month, TODAY), 0);
    Store.entries = async () => [paid, { entry_id: 'r1', event_type: 'reversal', total_minor: 50000, reverses_entry_id: 'p1' }];
    assert.strictEqual(await Still.gstStillToPay({}, 'e1', AE, Books.packOf(AE), month, TODAY), 50000);
    Store.entries = async () => [Object.assign({}, paid, { event_type: 'gst_payment' })];
    assert.strictEqual(await Still.gstStillToPay({}, 'e1', SHOP, PACK, month, TODAY), 0);
  });
  await it('the closed card of a period says the figure the To do says (two closed periods, Oct paid by name): Nov 1,500.00, Oct nil; nothing paid = Nov 1,500.00 and all periods 2,500.00', async () => {
    Periods.gstPayableAt = async () => ({ payable_minor: books.ledger, why: null });
    const figure = CashReturn.returnPeriodFigure;
    CashReturn.returnPeriodFigure = async (db, entity, settings, asOf) => (asOf === TODAY ? { payable_minor: 0, start: DECEMBER } : figure(db, entity, settings, asOf));
    const deps = { closeSpan: Periods.closeSpan, namedPayments: Periods.namedPayments, gstStillOwed: async () => null, today: () => TODAY };
    const card = (item) => Closed.closedStateOf(deps, { query: async () => ({ rows: [] }) /* no close record to read back */ },'e1', SHOP, {}, { state: 'set_off', period: item.period, start: item.start }, { payable_minor: books.gst[item.period] });
    fresh({ closed: ['oct', 'nov'], named: { oct: { gst: 100000 } }, ledger: 150000 });
    const rows = await Still.closedUnpaidToday({}, 'e1', SHOP, PACK, TODAY);
    assert.deepStrictEqual(short(rows), [['nov', 150000]]);
    assert.strictEqual((await card(NOV)).still_to_pay_minor, rows[0].payable_minor);
    assert.strictEqual((await card(NOV)).still_all_periods_minor, undefined);
    assert.strictEqual((await card(OCT)).still_to_pay_minor, 0);
    fresh({ closed: ['oct', 'nov'], ledger: 250000 });
    const nothing = await card(NOV);
    assert.deepStrictEqual([nothing.still_to_pay_minor, nothing.still_all_periods_minor], [150000, 250000]);
    assert.strictEqual(await Closed.closedStateOf(deps, {}, 'e1', SHOP, { [Closed.FIGURE_ONLY]: true }, { state: 'set_off', period: 'nov', start: NOV.start }, {}), null);
    CashReturn.returnPeriodFigure = figure;
  });
  await it('the pay check reads the same figure: Nov paid by name while Oct is open cannot be paid again; Oct by name can; a nameless payment paid Oct first', async () => {
    Periods.gstPayableAt = async () => ({ payable_minor: books.ledger, why: null });
    const figure = CashReturn.returnPeriodFigure;
    CashReturn.returnPeriodFigure = async (db, entity, settings, asOf) => (asOf === TODAY ? { payable_minor: 0, start: DECEMBER } : figure(db, entity, settings, asOf));
    const deps = { namedPayments: Periods.namedPayments, gstStillOwed: async () => null, today: () => TODAY, taxReturn: Periods.taxReturn };
    const refuse = (words) => Object.assign(new Error(words), { code: 'BOOKS_PAYMENT_OVER' });
    /* running = what the close's own calculation says is owed (it carries an older period's unpaid tax) */
    const pay = async (item, amount, running) => {
      const span = { key: item.period, start: item.start };
      const capped = await Closed.capToPeriod(deps, { handle: {}, entity: 'e1', shop: SHOP, span }, { heads: { gst_minor: running } }, refuse);
      Overpay.checkAgainstOwed('refuse', capped.owed, { minor: { gst: amount }, rcmMinor: {} }, 'AUD', capped.refuse); /* paid is keyed by head, owed by head_minor, as gstPay passes them */
    };
    fresh({ named: { nov: { gst: 150000 } }, ledger: 100000 });
    await assert.rejects(pay(NOV, 100000, 100000), /You owe A\$0\.00.*That is what this period still owes/);
    await pay(OCT, 100000, 100000);
    fresh({ named: { nov: { gst: 150000 }, oct: { gst: 100000 } }, ledger: 0 });
    await assert.rejects(pay(NOV, 100000, 100000), { code: 'BOOKS_PAYMENT_OVER' });
    fresh({ ledger: 150000 });
    await assert.rejects(pay(OCT, 100000, 100000), { code: 'BOOKS_PAYMENT_OVER' });
    await pay(NOV, 150000, 250000);
    await assert.rejects(pay(NOV, 150001, 250000), { code: 'BOOKS_PAYMENT_OVER' });
    /* ACC-638: part payment, 400.00 on Nov leaves 1,100.00 and no more */
    fresh({ named: { nov: { gst: 40000 } }, ledger: 210000 });
    await pay(NOV, 110000, 210000);
    await assert.rejects(pay(NOV, 110001, 210000), { code: 'BOOKS_PAYMENT_OVER' });
    /* Oct closed first: each month takes its own, as before */
    fresh({ closed: ['oct'], ledger: 250000 });
    await pay(OCT, 100000, 100000);
    await pay(NOV, 150000, 250000);
    /* a pack that does not refuse never reaches the cap; a pack with several tax heads keeps the close's figures */
    assert.strictEqual(Overpay.overpayOf(Books.packOf({ country: 'AE', functional_currency: 'AED' }), TODAY, refuse), 'allow');
    const several = { heads: { cgst_minor: 5, sgst_minor: 5 } };
    assert.strictEqual((await Closed.capToPeriod(deps, { handle: {}, entity: 'e1', shop: SHOP, span: { key: 'nov', start: NOV.start } }, several, refuse)).owed, several);
    CashReturn.returnPeriodFigure = figure;
  });
  await it('tax owed from before the books (an opening balance) is still payable under the first period: the close figure stands, no cap', async () => {
    fresh({ ledger: 150000 });
    const start = Start.owedFromOf;
    Start.owedFromOf = async () => ({ day: '2026-10-01' });
    const owed = { heads: { gst_minor: 130000 } };
    const deps = { namedPayments: Periods.namedPayments, gstStillOwed: async () => null, today: () => TODAY, taxReturn: Periods.taxReturn };
    const capped = await Closed.capToPeriod(deps, { handle: {}, entity: 'e1', shop: SHOP, span: { key: 'oct', start: OCT.start } }, owed, (words) => new Error(words));
    assert.strictEqual(capped.owed, owed);
    Start.owedFromOf = start;
  });
  console.log(pass + ' passed');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
