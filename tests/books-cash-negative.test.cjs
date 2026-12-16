// @guard
/**
 * tests/books-cash-negative.test.cjs — CASH ON HAND WENT BELOW ZERO (To do kind cash_below_zero; lib/books-cash-negative.js).
 *
 * OWNS      the proof both ways: a day that closes under zero → one row naming that day; a drawer never under zero → no row. Pure fold fixtures + the row through todo() on the in-memory books.
 * CALLED BY the test library (api T1). Needs the books engines: BOOKS_ENGINES_SRC=C:/dev/chitbridge-engines/src.
 * CARD      16-finance/cash-position
 */
'use strict';
const path = require('path');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = '11111111-1111-4111-8111-111111111111', SUPP = '99999999-9999-4999-8999-999999999999', CUST = '22222222-2222-4222-8222-222222222222';
const NZ = require(path.join(H.API, 'lib', 'books-cash-negative'));
const dr = (date, n) => ({ date, dr_minor: n, cr_minor: 0 }), cr = (date, n) => ({ date, dr_minor: 0, cr_minor: n });

(async () => {
  console.log('\n── the fold (belowZeroOf) ──');
  ok('never negative → null', NZ.belowZeroOf(1000, [cr('2026-11-02', 400), dr('2026-11-03', 100)], '2026-04-01', 'INR') === null);
  const dip = NZ.belowZeroOf(0, [dr('2026-11-01', 100), cr('2026-11-02', 250), dr('2026-11-04', 500)], '2026-04-01', 'INR');
  ok('dip then recovery: first day, that day\'s close, lowest, and the closing', dip && dip.date === '2026-11-02' && dip.balance_minor === -150 && dip.lowest_minor === -150 && dip.closing_minor === 350 && !dip.carried, JSON.stringify(dip));
  ok('out then in on the SAME day closes at zero → no row (the day\'s close is the grain)', NZ.belowZeroOf(0, [cr('2026-11-02', 300), dr('2026-11-02', 300)], '2026-04-01', 'INR') === null);
  const carried = NZ.belowZeroOf(-500, [dr('2026-05-01', 100)], '2026-04-01', 'INR');
  ok('already below zero at the year\'s start → the year\'s first day, carried', carried && carried.date === '2026-04-01' && carried.carried === true && carried.lowest_minor === -500, JSON.stringify(carried));
  ok('a deeper later day moves lowest, not the first day', (() => { const r = NZ.belowZeroOf(0, [cr('2026-11-02', 100), cr('2026-11-05', 400)], '2026-04-01', 'INR'); return r.date === '2026-11-02' && r.lowest_minor === -500 && r.lowest_date === '2026-11-05'; })());

  console.log('\n── the row through todo() ──');
  if (!H.enginesSrc().dir) { console.log('   SKIP: ' + H.enginesSrc().why); process.exitCode = 1; return; }
  let BT = null; /* the todo module is required AFTER H.load swaps the store in (as books-todo-unposted does), never before */
  const shop = async (steps) => {
    const X = H.load({});
    BT = require(path.join(H.API, 'lib', 'books-todo'));
    await X.B.enable(X.db, SHOP, { by: SHOP, today: '2026-04-01' });
    X.T.setting.get(SHOP).enabled_at = '2026-04-01T04:00:00.000Z';
    X.T.parties.push({ owner: SHOP, party_id: SUPP, party_no: 'P-00009', name: 'Velan Steels', supplier: true }, { owner: SHOP, party_id: CUST, party_no: 'P-00001', name: 'Ravi Stores', customer: true });
    const buy = (date, ref, amount, how) => X.B.postEntry(X.db, SHOP, { type: 'purchase_bill', date, currency: 'INR', party: SUPP, source_ref: ref, source_chit_id: 'bbbbbbbb-0000-4000-8000-0000000000' + ref.slice(-2), by_rate: [{ rate: 0, taxable: amount, cgst: 0, sgst: 0, igst: 0 }], paid: { [how || 'cash']: amount }, round_off: 0 });
    const sell = (date, ref, amount) => X.B.postEntry(X.db, SHOP, { type: 'sale_bill', date, currency: 'INR', party: CUST, source_ref: ref, source_chit_id: 'cccccccc-0000-4000-8000-0000000000' + ref.slice(-2), by_rate: [{ rate: 0, taxable: amount, cgst: 0, sgst: 0, igst: 0 }], paid: { cash: amount }, round_off: 0 });
    await steps({ buy, sell });
    return (await BT.todo(SHOP, await X.B.settingOf(X.db, SHOP), '2026-11-05')).find((x) => x.kind === 'cash_below_zero');
  };
  const bad = await shop(async (s) => { await s.sell('2026-10-01', 'chit:s01', 200); await s.buy('2026-10-10', 'chit:b02', 500); });
  ok('petty cash paid with too little cash-in → one row naming 10 Oct, button to the Day book on that day, lowest -30000 minor (₹300)', bad && bad.count === 1 && /10 Oct 2026/.test(bad.words) && /may be missing/.test(bad.words) && bad.action.screen === 'daybook' && /from=2026-10-10&to=2026-10-10/.test(bad.action.call) && bad.items[0].lowest_minor === -30000 && bad.items[0].closing_minor === -30000, JSON.stringify(bad));
  const good = await shop(async (s) => { await s.sell('2026-10-01', 'chit:s01', 800); await s.buy('2026-10-10', 'chit:b02', 500); });
  ok('cash-in covers the payment → no row', good === undefined, JSON.stringify(good));
  const fixed = await shop(async (s) => { await s.sell('2026-10-01', 'chit:s01', 200); await s.buy('2026-10-10', 'chit:b02', 500); await s.sell('2026-10-05', 'chit:s03', 400); });
  ok('the missing cash-in posted later but dated before → the row is gone', fixed === undefined, JSON.stringify(fixed));
  const bankOnly = await shop(async (s) => { await s.buy('2026-10-10', 'chit:b04', 500, 'bank'); });
  ok('a bank-only overdraft is refused as a trigger: the row reads cash on hand only, never the bank (an overdraft can be legit)', bankOnly === undefined, JSON.stringify(bankOnly));
  ok('KINDS names cash_below_zero', BT.KINDS.indexOf('cash_below_zero') >= 0);
  const quiet = await shop(async () => {});
  ok('fail closed: a shop whose cash never moved this year gets no row and no error', quiet === undefined);
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.log("FAIL threw: " + (e && e.stack || e)); process.exitCode = 1; });
