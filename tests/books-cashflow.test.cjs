/**
 * books-cashflow.test.cjs — CB FINANCE · CASH POSITION (F3): lib/books-cashflow.project() over fixture dues items + balances + held cheques + GST,
 * a SHORTFALL case and a NO-SHORTFALL case, then GET /cashflow and the cheques' pdc_reminders through the real router over the in-memory books.
 * Pure: every figure is checked to the minor unit. Needs the books engines (../chitbridge-engines/src). Run: node tests/books-cashflow.test.cjs
 * CARD      16-finance/cash-position-and-cash-flow
 */
'use strict';
const path = require('path');
const http = require('http');
const H = require('./support/books-harness.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = '11111111-1111-4111-8111-111111111111', SRI = '22222222-2222-4222-8222-222222222222', MALA = '33333333-3333-4333-8333-333333333333', KUMAR = '44444444-4444-4444-8444-444444444444';
const mk = (id, extra) => Object.assign({ identity_id: id, identity_type: 'entity', display_name: 'Shop' }, extra || {});
let WHO = null;
const authFor = (who) => Object.assign((req, res, next) => { req.identity = WHO || who; next(); }, { entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id, requireScope: () => (req, res, next) => next() });
let KEYN = 0;
const call = (port, method, p, body) => new Promise((done) => {
  const b = body ? JSON.stringify(body) : '';
  const r = http.request({ host: '127.0.0.1', port, path: p, method: method || 'GET', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b), 'Idempotency-Key': 'cf-' + (++KEYN) } },
    (res) => { let raw = ''; res.on('data', (c) => raw += c); res.on('end', () => { let j = {}; try { j = JSON.parse(raw || '{}'); } catch (_) {} done({ status: res.statusCode, body: j }); }); });
  r.end(b);
});

/* ── fixtures: the party items as CBReceivables writes them (bill +amount against itself; a payment −amount against itself) ── */
const bill = (ref, party, side, amount_minor, date, due) => ({ item_id: 'i-' + ref, party, side, ref_kind: 'bill', kind: 'sale', ref, against_ref: ref, amount_minor, currency: 'INR', date, due_date: due });
const names = new Map([[SRI, { name: 'Sri Traders', party_no: 'P-00001' }], [MALA, { name: 'Mala Stores', party_no: 'P-00002' }], [KUMAR, { name: 'Kumar Wholesale', party_no: 'P-00003' }]]);
const ASOF = '2026-10-12';

(async () => {
  console.log('\n══ CB FINANCE · CASH POSITION — lib/books-cashflow.project ══');
  if (!H.enginesSrc().dir) { console.log('\n   SKIP: ' + H.enginesSrc().why + '\n\n  ✓ 0 passed · 0 checks\n'); process.exit(1); }
  const X = H.load({ auth: authFor(mk(SHOP)) });
  const CF = require(path.join(H.API, 'lib', 'books-cashflow'));

  /* ── 1 · a SHORTFALL: ₹50,000.00 in hand; Mala pays ₹20,000.00 on the 14th; Kumar's ₹60,000.00 is due on the 15th; Sri's ₹30,000.00 is overdue with NO promise (not counted) ── */
  const base = {
    asOf: ASOF, days: 7, currency: 'INR',
    opening: [{ role: 'cash', code: '1400', name: 'Cash', balance_minor: 1000000 }, { role: 'bank', code: '1500', name: 'Bank', balance_minor: 4000000 }],
    receivable_items: [bill('SB-1', SRI, 'receivable', 3000000, '2026-09-01', '2026-09-30'), bill('SB-2', MALA, 'receivable', 2000000, '2026-10-04', '2026-10-14')],
    payable_items: [bill('PB-1', KUMAR, 'payable', 6000000, '2026-09-15', '2026-10-15')],
    cheques: [], promises: [], gst: { payable_minor: 500000, form: 'GSTR-3B', short: 'GST', due_date: '2026-11-20', why: null }, names, customerDaysOf: () => null, supplierDaysOf: () => null,
  };
  const GST_OCT20 = { payable_minor: 500000, form: 'GSTR-3B', short: 'GST', due_date: '2026-10-20', why: null };   /* the words and the date are read()'s (returnDueFor): project() dates nothing itself */
  const r1 = CF.project(base);
  ok('opening = cash + bank, every row today first, 7 rows', r1.opening_minor === 5000000 && r1.series.length === 7 && r1.series[0].date === ASOF && r1.to === '2026-10-18', JSON.stringify([r1.opening_minor, r1.series.length, r1.to]));
  /* 60 and 90 days: the longer views are views, and a later return is named by its day, never counted */
  const far = CF.project(Object.assign({}, base, { days: 90, gst: Object.assign({}, GST_OCT20, { later_due: ['2026-11-20', '2026-12-20', '2027-02-20'] }) }));
  ok('90 days: 90 rows; the later due days inside them are named, the one past the end is not', far.series.length === 90 && JSON.stringify(far.gst.later_due) === '["2026-11-20","2026-12-20"]', JSON.stringify([far.series.length, far.gst.later_due]));
  ok('a later due day adds nothing to the figures', far.closing_minor === CF.project(Object.assign({}, base, { days: 90, gst: GST_OCT20 })).closing_minor);
  const RETURNS = require('../lib/books-cashflow-return');
  ok('India: the due days after the one held, the 20th of each month, inside 90 days', JSON.stringify(RETURNS.laterDueDays({ id: 'IN' }, ASOF, {}, '2026-10-20')) === '["2026-11-20","2026-12-20"]', JSON.stringify(RETURNS.laterDueDays({ id: 'IN' }, ASOF, {}, '2026-10-20')));
  /* promises, by hand: cash ₹100.00, a ₹500.00 bill to pay on day 5 (17 Oct), ₹1,000.00 overdue from Sri. A follow-up with no amount is not a promise (the store answers only amounts) */
  const shortBase = Object.assign({}, base, { opening: [{ role: 'cash', code: '1400', name: 'Cash', balance_minor: 10000 }],
    receivable_items: [bill('SB-9', SRI, 'receivable', 100000, '2026-09-01', '2026-09-30')], payable_items: [bill('PB-9', KUMAR, 'payable', 50000, '2026-10-01', '2026-10-17')] });
  const will = (...list) => CF.project(Object.assign({}, shortBase, { promises: list.map(([due_day, amount_minor]) => ({ party_id: SRI, due_day, amount_minor })) }));
  const none = will();
  ok('no promise: short ₹400.00 on day 5, the ₹1,000.00 overdue named as not counted', !!none.shortfall && none.lowest.date === '2026-10-17' && none.lowest.balance_minor === -40000 && none.uncounted.overdue_in_minor === 100000, JSON.stringify([none.lowest, none.uncounted]));
  const full = will(['2026-10-16', 40000]);
  ok('promise of ₹400.00 before day 5: no shortage, ₹600.00 stays not counted', !full.shortfall && full.in_minor === 40000 && full.uncounted.overdue_in_minor === 60000, JSON.stringify([full.lowest, full.uncounted]));
  const part = will(['2026-10-16', 30000]);
  ok('promise of ₹300.00: short ₹100.00', part.lowest.balance_minor === -10000 && part.uncounted.overdue_in_minor === 70000, JSON.stringify(part.lowest));
  /* a newer promise REPLACES the older (the writer closes it: promise-writer.test.cjs), so only the newer one is read */
  const newer = will(['2026-10-18', 20000]);
  ok('promise moved to ₹200.00 on the 18th: still ₹400.00 short on day 5, ₹200.00 comes in after', newer.lowest.balance_minor === -40000 && newer.in_minor === 20000 && newer.uncounted.overdue_in_minor === 80000, JSON.stringify([newer.lowest, newer.in_minor]));
  const more = will(['2026-10-16', 900000]);
  ok('a promise larger than the debt counts the debt only', more.in_minor === 100000 && more.uncounted.overdue_in_minor === 0, String(more.in_minor));
  const past = will(['2026-10-11', 40000]);
  ok('a promise whose day has passed counts nothing', past.in_minor === 0 && past.uncounted.overdue_in_minor === 100000, String(past.in_minor));
  const Promises = require(path.join(H.API, 'lib', 'books-cashflow-promises'));
  const asked = { party_id: SRI, day: '2026-10-16', taken_at: '2026-10-10T05:00:00.000Z', amount_minor: '30000' };
  const left = (...paid) => Promises.rowsOf({ promises: [asked], receipts: paid.map(([at, amount_minor]) => ({ party_id: SRI, at, amount_minor })) }, 'INR');
  ok('a stored promise becomes its promised day and a number', JSON.stringify(left()) === JSON.stringify([{ party_id: SRI, due_day: '2026-10-16', amount_minor: 30000 }]), JSON.stringify(left()));
  ok('promised ₹300.00, ₹100.00 paid after: ₹200.00 still promised', left(['2026-10-12T05:00:00.000Z', 10000])[0].amount_minor === 20000);
  ok('paid ₹300.00 early: nothing still promised', left(['2026-10-12T05:00:00.000Z', 30000]).length === 0);
  ok('paid ₹350.00: nothing, never below zero', left(['2026-10-12T05:00:00.000Z', 35000]).length === 0);
  ok('money paid before the promise was taken does not use it up', left(['2026-10-09T05:00:00.000Z', 30000])[0].amount_minor === 30000);
  const both = Promises.rowsOf({ promises: [asked, Object.assign({}, asked, { day: '2026-10-19', amount_minor: '20000' })], receipts: [{ party_id: SRI, at: '2026-10-12T05:00:00.000Z', amount_minor: 10000 }] }, 'INR');
  ok('should two be open, one payment is used once across them', both.map((item) => item.amount_minor).join() === '20000,20000', JSON.stringify(both));
  /* a cheque handed over after the promise is taken in like a payment: the forecast counts the cheque once, not the promise on top of it */
  const withCheque = (cheque, held) => CF.project(Object.assign({}, shortBase, { days: 30,
    promises: Promises.rowsOf({ promises: [asked], receipts: [{ party_id: SRI, at: '2026-10-12T05:00:00.000Z', amount_minor: cheque }] }, 'INR'),
    cheques: held ? [{ payment_id: 'q1', party_id: SRI, direction: 'in', amount_minor: cheque, cheque_no: '1', cheque_date: '2026-10-20', status: 'received' }] : [] }));
  ok('cheque ₹300.00 on a ₹300.00 promise: ₹300.00 comes in, not ₹600.00', withCheque(30000, true).in_minor === 30000, String(withCheque(30000, true).in_minor));
  ok('cheque ₹200.00 on a ₹300.00 promise: ₹300.00 in all', withCheque(20000, true).in_minor === 30000, String(withCheque(20000, true).in_minor));
  ok('that cheque bounced (no longer held): nothing comes in until a new promise', withCheque(30000, false).in_minor === 0, String(withCheque(30000, false).in_minor));
  /* WALK2 W32: two named figures — the cash drawer and the bank/UPI side — that add up to the one opening */
  ok('W32: drawer ₹10,000.00 (role cash) · bank ₹40,000, summing to the opening', r1.drawer_minor === 1000000 && r1.bank_minor === 4000000 && r1.drawer_minor + r1.bank_minor === r1.opening_minor, JSON.stringify([r1.drawer_minor, r1.bank_minor]));
  /* CARDCASH (Athi 29 Nov): settlement channels (card 1520, UPI 1510 ...) are GROUPS apart: never in cash, always in in_transit[]; the owner may pick which join the HEADLINE (AU cafe: cash+bank 5,000,000, card 92,400) */
  const CARD = { role: 'card', code: '1520', name: 'Card settlements', balance_minor: 92400 };
  const rC = CF.project(Object.assign({}, base, { opening: base.opening.concat([CARD]) }));
  ok('CARDCASH: opening_minor is cash + bank only; card sits in in_transit, apart', rC.opening_minor === 5000000 && rC.in_transit.length === 1 && rC.in_transit[0].role === 'card' && rC.in_transit[0].balance_minor === 92400 && rC.in_transit_minor === 92400 && rC.drawer_minor + rC.bank_minor === rC.opening_minor, JSON.stringify([rC.opening_minor, rC.in_transit]));
  ok('CARDCASH: the forecast closes exactly as without the card row; opening[] has no card row', rC.closing_minor === r1.closing_minor && rC.series[0].balance_minor === r1.series[0].balance_minor && !rC.opening.some((row) => row.role === 'card'));
  ok('CARDCASH: no settlement ledger = no groups, in_transit_minor 0, headline = cash', r1.in_transit.length === 0 && r1.in_transit_minor === 0 && r1.headline_minor === r1.opening_minor);
  ok('CARDCASH: default headline is cash only (nothing picked), all groups still returned', rC.headline_minor === 5000000 && rC.headline_includes.length === 0 && rC.in_transit_minor === 92400);
  const rH = CF.project(Object.assign({}, base, { headline_includes: ['card'], opening: base.opening.concat([CARD]) }));
  ok('CARDCASH: the owner picks card: the headline is cash + card (5,092,400); opening_minor and the forecast stay cash', rH.headline_minor === 5092400 && rH.headline_includes[0] === 'card' && rH.opening_minor === 5000000 && rH.closing_minor === r1.closing_minor);
  const rN = CF.project(Object.assign({}, base, { headline_includes: ['card', 'nonsense'], opening: base.opening.concat([{ role: 'card', code: '1520', name: 'Card', balance_minor: -5000 }]) }));
  ok('CARDCASH: a negative group is kept (refunds ahead of settlements) and an unknown pick is ignored', rN.in_transit[0].balance_minor === -5000 && rN.headline_minor === 4995000 && rN.headline_includes.join() === 'card');
  const rows2 = CF.channelRows({ a: { role: 'card', code: '1520', name: 'Card', net_minor: 92400 }, b: { role: 'card', code: '1521', name: 'Gateway', net_minor: 1000 }, c: { role: 'bank', code: '1500', name: 'Bank', net_minor: 5 }, d: { role: 'debtors', code: '1300', name: 'D', net_minor: 9 } }, 'INR');
  ok('CARDCASH: two accounts of one channel role are summed, other roles ignored', rows2.length === 2 && rows2.find((r) => r.role === 'card').balance_minor === 93400 && rows2.find((r) => r.role === 'bank').balance_minor === 5);
  const rBank = CF.project({ customerDaysOf: () => null, supplierDaysOf: () => null, asOf: ASOF, days: 7, currency: 'INR', opening: [{ role: 'bank', code: '1500', name: 'Bank', balance_minor: 100 }, { role: 'upi', code: '1510', name: 'UPI', balance_minor: 50 }], receivable_items: [], payable_items: [], cheques: [], promises: [], gst: null, names, recurring: [] });
  ok('CARDCASH IN: bank_minor excludes UPI (India default change: UPI is shown apart)', rBank.bank_minor === 100 && rBank.in_transit_minor === 50);
  const pol = require(path.join(H.API, 'lib', 'policy'));
  ok('CARDCASH: the owner can set card, upi, and clear with ["none"] (an empty set is refused); none reads as cash only', pol.FLAGS.cash_headline_includes.options.join() === 'upi,card,none' && CF.project(Object.assign({}, base, { headline_includes: ['none'], opening: base.opening.concat([CARD]) })).headline_minor === 5000000);
  /* UPI by the SAME grouping, no new code path (India chart: 1510 UPI collections) */
  const rI = CF.project(Object.assign({}, base, { headline_includes: ['upi'], opening: base.opening.concat([{ role: 'upi', code: '1510', name: 'UPI collections', balance_minor: 72000 }, CARD]) }));
  ok('CARDCASH IN: UPI collections are their own group beside card; picking upi adds only upi (5,072,000)', rI.in_transit.map((row) => row.role).join() === 'upi,card' && rI.in_transit_minor === 164400 && rI.headline_minor === 5072000 && rI.opening_minor === 5000000);
  const d14 = r1.series.find((d) => d.date === '2026-10-14'), d15 = r1.series.find((d) => d.date === '2026-10-15');
  ok('Mala\'s ₹20,000.00 comes in on its due date; the balance there is ₹70,000.00', d14.in_minor === 2000000 && d14.balance_minor === 7000000, JSON.stringify(d14));
  ok('Kumar\'s ₹60,000.00 goes out on the 15th → ₹10,000.00 left — no shortfall yet', d15.out_minor === 6000000 && d15.balance_minor === 1000000 && !r1.shortfall, JSON.stringify([d15.balance_minor, r1.shortfall]));
  ok('Sri\'s overdue ₹30,000.00 with no promise is NOT counted — named in uncounted, in words', r1.uncounted.overdue_in_minor === 3000000 && r1.uncounted.overdue_parties === 1 && r1.in_minor === 2000000
    && r1.uncounted.words === '₹30,000.00 late from 1 customer is not counted until it is promised or paid.', JSON.stringify(r1.uncounted));
  ok('GST due 20 Nov is beyond a 7-day horizon: known, not counted', r1.gst && r1.gst.payable_minor === 500000 && r1.gst.counted === false && !r1.series.some((d) => d.items.some((i) => i.kind === 'gst')), JSON.stringify(r1.gst));
  ok('no-shortfall words name the lowest day', r1.words === 'You stay above zero for the next 7 days. Lowest ₹10,000.00 on 15 Oct 2026.' && r1.lowest.date === '2026-10-15', r1.words);

  /* the same shop with a thinner bank: ₹12,400.00 short on the 15th, and the sentence names Kumar's bill */
  const r2 = CF.project(Object.assign({}, base, { opening: [{ role: 'cash', code: '1400', name: 'Cash', balance_minor: 760000 }, { role: 'bank', code: '1500', name: 'Bank', balance_minor: 2000000 }] }));
  ok('SHORTFALL: the FIRST day below zero is the 15th, ₹12,400.00 short', r2.shortfall && r2.shortfall.date === '2026-10-15' && r2.shortfall.short_minor === 1240000 && r2.shortfall.balance_minor === -1240000, JSON.stringify(r2.shortfall));
  ok('the shortfall sentence, in shopkeeper words, names the bill due that day', r2.words === 'On 15 Oct 2026 you will be ₹12,400.00 short: Kumar Wholesale’s ₹60,000.00 is due that day.' && r2.shortfall.driver.ref === 'PB-1', r2.words);
  ok('closing = opening + in − out', r2.closing_minor === 2760000 + 2000000 - 6000000 && r2.closing_minor === r2.series[6].balance_minor, String(r2.closing_minor));

  /* ── 2 · promises, cheques, GST within 30 days ── */
  const r3 = CF.project(Object.assign({}, base, { days: 30, gst: GST_OCT20,   /* a 30-day run from 12 Oct ends 10 Nov: the challan inside it is October's 20th */
    promises: [{ party_id: SRI, due_day: '2026-10-20', amount_minor: 3000000 }],                 /* Sri promised all of it for the 20th → counted that day */
    cheques: [{ payment_id: 'c1', party_id: MALA, direction: 'in', amount_minor: 1500000, cheque_no: '000777', cheque_date: '2026-10-13', status: 'received' },   /* covers Mala's bill in part */
      { payment_id: 'c2', party_id: KUMAR, direction: 'out', amount_minor: 2500000, cheque_no: '000123', cheque_date: '2026-10-25', status: 'received' }] }));  /* our post-dated cheque to Kumar */
  const d20 = r3.series.find((d) => d.date === '2026-10-20'), d13 = r3.series.find((d) => d.date === '2026-10-13'), d14b = r3.series.find((d) => d.date === '2026-10-14'), d25 = r3.series.find((d) => d.date === '2026-10-25'), d15b = r3.series.find((d) => d.date === '2026-10-15'), dG = d20;
  ok('a promised overdue bill is counted on the promise day, flagged promised', d20.in_minor === 3000000 && d20.items.find((i) => i.kind === 'due_in').promised === true && r3.uncounted.overdue_in_minor === 0, JSON.stringify(d20));
  ok('a cheque in hand counts on ITS date (C3) and covers the bill oldest-due-first — the bill\'s rest stays on its due date (no double count)', d13.in_minor === 1500000 && d13.items[0].kind === 'cheque_in' && d13.items[0].cheque_no === '000777' && d14b.in_minor === 500000, JSON.stringify([d13.in_minor, d14b.in_minor]));
  ok('our post-dated cheque OUT counts on its date and covers that much of the supplier\'s bill', d25.out_minor === 2500000 && d25.items[0].kind === 'cheque_out' && d15b.out_minor === 3500000, JSON.stringify([d25.out_minor, d15b.out_minor]));
  ok('GST ₹5,000.00 is counted on its 20th inside the 30 days', dG && dG.out_minor === 500000 && dG.items.some((i) => i.kind === 'gst') && r3.gst.counted === true, JSON.stringify(dG));
  ok('30 rows; in and out add up across the series', r3.series.length === 30 && r3.in_minor === 1500000 + 500000 + 3000000 && r3.out_minor === 3500000 + 2500000 + 500000, JSON.stringify([r3.series.length, r3.in_minor, r3.out_minor]));

  /* ── 3 · a disputed bill is frozen (C4); an overdue PAYABLE is counted today; a GST shortfall names GST ── */
  const r4 = CF.project(Object.assign({}, base, { days: 30, opening: [{ role: 'bank', code: '1500', name: 'Bank', balance_minor: 6300000 }], gst: GST_OCT20,
    receivable_items: base.receivable_items.concat([{ item_id: 'i-s', party: MALA, side: 'receivable', ref_kind: 'status', ref: 'SB-2', against_ref: 'SB-2', amount_minor: 0, currency: 'INR', date: '2026-10-05', status: 'disputed' }]),
    payable_items: [bill('PB-9', KUMAR, 'payable', 6000000, '2026-08-15', '2026-09-15')] }));
  ok('a disputed receivable is not counted (C4) and is named', r4.uncounted.disputed_in_minor === 2000000 && r4.in_minor === 0, JSON.stringify(r4.uncounted));
  ok('an overdue payable is counted TODAY (you owe it now)', r4.series[0].out_minor === 6000000 && r4.series[0].items[0].overdue === true, JSON.stringify(r4.series[0]));
  ok('the GST challan tips it below zero: the sentence names GST', r4.shortfall && r4.shortfall.date === '2026-10-20' && r4.words === 'On 20 Oct 2026 you will be ₹2,000.00 short: GST of ₹5,000.00 is due that day.', r4.words);
  const r5 = CF.project(Object.assign({}, base, { opening: [] }));
  ok('nothing in the cash ledgers → ₹0.00 opening, "Today you are … short" when the first day is below zero', r5.opening_minor === 0 && (CF.project(Object.assign({}, base, { opening: [], payable_items: [bill('PB-2', KUMAR, 'payable', 100, '2026-10-01', '2026-10-01')] })).words === 'Today you are ₹1.00 short: Kumar Wholesale’s ₹1.00 is due that day.'), r5.words);
  /* ── 3b · W1-FIN FIN-R4: the return's due date is the PACK's calendar (gst-returns), never the 20th for every country ── */
  const REG = require(path.join(H.API, 'lib', 'regulation')), dueOf = (c, d, o) => CF.returnDueFor(REG.packFor(c), d, o);
  ok('IN: GSTR-3B, the 20th of the month after (Dec → Jan) — gst-returns.dueDate', JSON.stringify(dueOf('IN', '2026-10-12')) === JSON.stringify({ form: 'GSTR-3B', short: 'GST', due_date: '2026-11-20', why: null }) && dueOf('IN', '2026-12-31').due_date === '2027-01-20', JSON.stringify(dueOf('IN', '2026-10-12')));
  ok('AU: the BAS quarter that holds the day — Q1 (Jul–Sep) due 28 Oct, Q2 due 28 Feb; monthly the 21st', dueOf('AU', '2026-09-30').due_date === '2026-10-28' && dueOf('AU', '2026-10-12').due_date === '2027-02-28' && dueOf('AU', '2026-10-12').short === 'BAS'
    && dueOf('AU', '2027-01-05', { frequency: 'monthly' }).due_date === '2027-02-21', JSON.stringify([dueOf('AU', '2026-09-30'), dueOf('AU', '2026-10-12')]));
  ok('AE: no stagger stored → NO date (never guessed) and the sentence; with the stagger, the 28th after the period (Nov–Jan → 28 Feb)', dueOf('AE', '2026-10-12').due_date === null && /picked under Returns/.test(dueOf('AE', '2026-10-12').why) && dueOf('AE', '2026-10-12').short === 'VAT return'
    && dueOf('AE', '2027-01-15', { stagger: 1 }).due_date === '2027-02-28', JSON.stringify([dueOf('AE', '2026-10-12'), dueOf('AE', '2027-01-15', { stagger: 1 })]));
  ok('no pack → no date, said in words; a pack without a return → the same honesty', dueOf(null, '2026-10-12').due_date === null && /no country pack/.test(dueOf(null, '2026-10-12').why) && CF.returnDueFor({ id: 'ZZ' }, '2026-10-12').why === 'No return is built for the ZZ pack yet.');
  const rAU = CF.project(Object.assign({}, base, { days: 30, currency: 'AUD', opening: [{ role: 'bank', code: '1500', name: 'Bank', balance_minor: 6300000 }], receivable_items: [], payable_items: [],
    gst: Object.assign({ payable_minor: 6500000 }, dueOf('AU', '2026-09-30'), { why: null }), asOf: '2026-10-12' }));
  const dAU = rAU.series.find((d) => d.date === '2026-10-28');
  ok('AU: the BAS is counted on ITS 28th, named by the pack’s word — the shortfall sentence says BAS, not GST', rAU.gst.form === 'BAS' && rAU.gst.counted === true && dAU.items[0].name === 'BAS' && dAU.items[0].kind === 'gst'
    && rAU.words === 'On 28 Oct 2026 you will be A$2,000.00 short: BAS of A$65,000.00 is due that day.', rAU.words + ' ' + JSON.stringify(rAU.gst));
  const rAE = CF.project(Object.assign({}, base, { days: 30, currency: 'AED', receivable_items: [], payable_items: [], gst: Object.assign({ payable_minor: 500000 }, dueOf('AE', '2026-10-12')) }));
  ok('AE: payable known, date unknown → not counted, no series item, the sentence carried in why', rAE.gst.payable_minor === 500000 && rAE.gst.due_date === null && rAE.gst.counted === false && !rAE.series.some((d) => d.items.some((i) => i.kind === 'gst')) && /picked under Returns/.test(rAE.gst.why), JSON.stringify(rAE.gst));

  /* ── 4 · the route over the in-memory books: a sale, a purchase, a received cheque; owner only; 404 while off ── */
  console.log('\n══ GET /api/books/cashflow · /cheques pdc_reminders ══');
  X.T.parties.push({ owner: SHOP, party_id: SRI, party_no: 'P-00001', name: 'Sri Traders', customer: true, credit_days: 10 },
    { owner: SHOP, party_id: KUMAR, party_no: 'P-00003', name: 'Kumar Wholesale', supplier: true, credit_days: 5 });
  const express = require('express'), app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0); const port = srv.address().port, q = (m, p, b) => call(port, m, '/api/books' + p, b);
  const off = await q('GET', '/cashflow?days=7');
  ok('the ledger off → the quiet 404 every books read gives', off.status === 404, String(off.status));
  await q('POST', '/enable', {});
  const CLOCK = require(path.join(H.API, 'lib', 'shop-clock')); CLOCK.set('2026-10-12T06:00:00Z');
  try {
    await X.B.postEntry(X.db, SHOP, { type: 'sale_bill', date: '2026-10-08', currency: 'INR', party: SRI, source_chit_id: 'c0000000-0000-4000-8000-00000000000a', source_ref: 'chit:a',
      by_rate: [{ rate: 5, taxable: 20000, cgst: 500, sgst: 500, igst: 0 }], paid: {}, round_off: 0 });                 /* ₹21,000.00 due 18 Oct */
    await X.B.postEntry(X.db, SHOP, { type: 'purchase_bill', date: '2026-10-10', currency: 'INR', party: KUMAR, source_chit_id: 'c0000000-0000-4000-8000-00000000000b', source_ref: 'chit:b',
      by_rate: [{ rate: 5, taxable: 10000, cgst: 250, sgst: 250, igst: 0 }], paid: {}, round_off: 0 });                 /* ₹10,500.00 due 15 Oct */
    const chq = await q('POST', '/payments', { party_id: SRI, direction: 'in', amount_minor: 500000, currency: 'INR', mode: 'cheque', cheque: { number: '000777', bank: 'SBI', date: '2026-10-14' }, received_at: '2026-10-12', allocate: 'none', acknowledge: ['nothing_owed'], client_ref: 'chq-f3' });
    ok('a post-dated cheque is held (C3)', chq.status === 200 && chq.body.payment && chq.body.payment.status === 'cheque_received', chq.status + ' ' + JSON.stringify(chq.body).slice(0, 200));
    const r = await q('GET', '/cashflow?days=7');
    ok('200 with the shape: 7 rows from today, currency, opening rows, words', r.status === 200 && r.body.days === 7 && r.body.series.length === 7 && r.body.asOf === '2026-10-12' && r.body.currency === 'INR' && typeof r.body.words === 'string' && Array.isArray(r.body.opening), r.status + ' ' + JSON.stringify(r.body).slice(0, 300));
    const byDate = {}; (r.body.series || []).forEach((d) => { byDate[d.date] = d; });
    ok('the cheque comes in on 14 Oct and covers ₹5,000.00 of Sri\'s bill; the bill\'s ₹16,000.00 rest on its due date 18 Oct', byDate['2026-10-14'] && byDate['2026-10-14'].in_minor === 500000 && byDate['2026-10-18'] && byDate['2026-10-18'].in_minor === 1600000, JSON.stringify([byDate['2026-10-14'], byDate['2026-10-18']]));
    ok('Kumar\'s bill goes out on 15 Oct, named', byDate['2026-10-15'] && byDate['2026-10-15'].out_minor === 1050000 && byDate['2026-10-15'].items[0].name === 'Kumar Wholesale', JSON.stringify(byDate['2026-10-15']));
    ok('no cash was ever received: opening ₹0, the shortfall is the 15th, in words', r.body.opening_minor === 0 && r.body.shortfall && r.body.shortfall.date === '2026-10-15' && /^On 15 Oct 2026 you will be ₹5,500.00 short: Kumar Wholesale/.test(r.body.words), r.body.words);
    ok('GST from the posted ledgers: output 1,000 less input 500 → ₹500.00 due 20 Nov (the IN pack\'s GSTR-3B calendar, form + short sent), not inside 7 days', r.body.gst && r.body.gst.payable_minor === 50000 && r.body.gst.due_date === '2026-11-20' && r.body.gst.counted === false && r.body.gst.form === 'GSTR-3B' && r.body.gst.short === 'GST', JSON.stringify(r.body.gst));
    const r30 = await q('GET', '/cashflow?days=30');
    ok('days=30 → 30 rows to 10 Nov; the 20 Nov challan is still beyond it (known, not counted)', r30.status === 200 && r30.body.series.length === 30 && r30.body.to === '2026-11-10' && r30.body.gst.counted === false, JSON.stringify([r30.body.to, r30.body.gst]));
    CLOCK.set('2026-10-25T06:00:00Z');
    const r25 = await q('GET', '/cashflow?days=30');
    ok('from 25 Oct a 30-day run reaches 20 Nov: the challan is counted that day', r25.status === 200 && r25.body.gst.counted === true && r25.body.series.find((d) => d.date === '2026-11-20').out_minor === 50000, JSON.stringify(r25.body.gst));
    CLOCK.set('2026-10-12T06:00:00Z');
    ok('a read posts nothing', X.T.items.filter((i) => i.ref_kind !== 'status').length === 2, String(X.T.items.length));
    const ch = await q('GET', '/cheques');
    ok('/cheques carries pdc_reminders: the post-dated cheque, dated the 14th, not_yet (within the week)', ch.status === 200 && Array.isArray(ch.body.pdc_reminders) && ch.body.pdc_reminders.length === 1
      && ch.body.pdc_reminders[0].state === 'not_yet' && ch.body.pdc_reminders[0].cheque_no === '000777' && ch.body.pdc_reminders[0].amount_minor === 500000 && ch.body.pdc_reminders[0].cheque_date === '2026-10-14', JSON.stringify(ch.body.pdc_reminders));
    CLOCK.set('2026-10-14T06:00:00Z');
    const ch2 = await q('GET', '/cheques');
    ok('on its date the reminder says deposit_today', ch2.body.pdc_reminders[0].state === 'deposit_today', JSON.stringify(ch2.body.pdc_reminders));
    CLOCK.set('2026-10-16T06:00:00Z');
    const ch3 = await q('GET', '/cheques');
    ok('two days later: overdue_for_deposit; the cheques list itself is unchanged (one held cheque with its next steps)', ch3.body.pdc_reminders[0].state === 'overdue_for_deposit' && ch3.body.cheques.length === 1 && Array.isArray(ch3.body.cheques[0].next), JSON.stringify(ch3.body));
    WHO = mk('99999999-9999-4999-8999-999999999999', { parent_entity_id: SHOP, identity_type: 'actor', access_level: 'viewer' });
    const den = await q('GET', '/cashflow');
    ok('not the owner → 403 with the sentence', den.status === 403 && (den.body.detail || den.body.message) === require('../lib/books-readers').READ_MONEY_WORDS /* the ONE money-reader sentence (A02 round 2; words widened to name the accountant, read-words commit) */, den.status + ' ' + JSON.stringify(den.body));
  } finally { CLOCK.reset(); srv.close(); }

  console.log('\n' + (fail ? '  ✗ ' + fail + ' failed' : '  ✓ ' + pass + ' passed') + ' · ' + (pass + fail) + ' checks\n'); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log(e && e.stack || e); process.exit(1); });
