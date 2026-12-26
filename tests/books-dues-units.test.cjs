/**
 * books-dues-units.test.cjs — the dues read and its row builders, rule by rule (lib/books-dues.js + lib/books-dues-rows.js). Offline: the store, the books and the terms are stubbed; the engines are the real ones.
 * (The byte-for-byte golden of the whole /dues answer is tests/books-dues-core.test.cjs.)
 * Unit per rule · the refusal path (a settled party is no row; a side not asked for is null, never a zero) · fail closed (no chart account for a role reads nothing). Run: node tests/books-dues-units.test.cjs
 * CARD 16-finance/receivables-and-payables
 */
'use strict';
process.env.SHOP_CLOCK_ALLOW = '1';
const path = require('path');
const API = path.join(__dirname, '..');
const stub = (name, exports) => { const file = require.resolve(path.join(API, 'lib', name)); require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const calls = { items: 0, openItems: 0 }; let chart = []; let rowsBy = {};
stub('books', { curOf: () => 'INR', packOf: (setting) => require(path.join(API, 'lib', 'books-engines')).packs().packFor(setting && setting.country), dateWords: (day) => day, owesWords: (minor) => (minor > 0 ? 'owes you' : minor < 0 ? 'you owe' : 'settled') });
stub('books-store', {
  accounts: async () => chart,
  cheques: async () => [], /* drift 8: the Overview's held line reads the cheques written (books-payables.chequesHeld) */
  openItems: async (handle, entity, accountId) => { calls.openItems++; return rowsBy[accountId] || []; },
  items: async (handle, entity, party, accountId) => { calls.items++; return rowsBy[accountId] || []; },
  fxLinesReady: async () => false,
  movedByLock: async () => [] /* AC-F-02: no entry moved by a lock in this stub */
});
stub('books-needs', { empty: () => ({ marks: 0 }), partyNeeds: async () => ({ by_party: new Map() }) });
stub('books-hooks', { dayOf: (moment) => new Date(moment).toISOString().slice(0, 10), dayBounds: (day) => ({ to: day + 'T23:59:59Z' }) });
const terms = { shop: {}, by_party: new Map() };
stub('finance-terms', { customerTerms: async () => terms, supplierTerms: async () => terms, resolve: () => ({ credit_days: { value: 30 }, interest: { value: null }, early: { value: null } }) });
const CLOCK = require(path.join(API, 'lib', 'shop-clock'));
const Dues = require(path.join(API, 'lib', 'books-dues'));
const Rows = require(path.join(API, 'lib', 'books-dues-rows'));

const dbBill = (party, ref, minor, day, due) => ({ item_id: ref, entry_id: 'e-' + ref, party_id: party, side: 'receivable', ref_kind: 'bill', ref, against_ref: ref, amount_minor: minor, currency: 'INR', doc_date: day, due_date: due || null, created_at: day + 'T06:00:00Z' });

(async () => {
  CLOCK.set('2026-11-16T06:00:00Z');
  // the small readers
  ok('withBalanceWords says the standing in the payment outcome own words', Dues.withBalanceWords('INR')({ balance_minor: 500 }).balance_words === 'owes you');
  ok('termsReaders: a party with no list row has no effective terms (null), a listed one resolves', (() => {
    const readers = Dues.termsReaders({ resolve: (shop, own) => ({ from: own, credit_days: { value: own.credit_days } }) }, { shop: {}, by_party: new Map([['p1', { credit_days: 7 }]]) });
    return readers.effOf('p9') === null && readers.effOf('p1').from.credit_days === 7 && readers.followOpt.creditDaysOf('p1') === 7;
  })());
  ok('termsReaders: null terms is not the Collections read (no follow options)', Dues.termsReaders({}, null).followOpt === null && Dues.termsReaders({}, null).effOf('p1') === null);
  ok('earlyOfferRow: no documents, or only disputed ones, is no offer (null)', Dues.earlyOfferRow([], '2026-11-01', 'INR', null) === null && Dues.earlyOfferRow([{ ref: 'B1', outstanding_minor: 100, disputed: true }], '2026-11-01', 'INR', null) === null);
  const figures = Dues.termsFigures([], '2026-11-01', 'INR', null);
  ok('termsFigures with no terms: early null, interest figures present (SHOWN, never posted)', figures.early === null && 'interest_minor' in figures && 'interest_state' in figures);
  const side = [{ side: 'customer', balance_minor: 700, follow_up: { not_due: 1 } }, { side: 'supplier', balance_minor: -200 }];
  const aged = Dues.agedTotals(side, ['debtors'], 'INR');
  ok('agedTotals: the Total column is the rows signed balances; a side not asked for is null, never a zero', aged.customer.balance_minor === 700 && aged.supplier === null);
  ok('agedTotals: a supplier total is negative as its rows are', Dues.agedTotals(side, ['creditors'], 'INR').supplier.balance_minor === -200);
  ok('pageExtras adds payables and the follow-up total only when asked', (() => {
    const bare = Dues.pageExtras(false, null, side, ['debtors'], 'INR'), full = Dues.pageExtras(true, { total_minor: 5 }, side, ['debtors'], 'INR');
    return !('payables' in bare) && !('follow_up_total' in bare) && full.payables.total_minor === 5 && 'follow_up_total' in full && 'aged_totals' in full;
  })());

  // the row builders
  const docs = { B1: { ref: 'B1', party: 'p1', outstanding_minor: 900, due_date: '2026-10-01', date: '2026-09-01' }, B2: { ref: 'B2', party: 'p1', outstanding_minor: 100, due_date: null, date: '2026-09-20' }, B3: { ref: 'B3', party: 'p2', outstanding_minor: 0 } };
  const grouped = Rows.openDocsByParty(docs);
  ok('openDocsByParty groups the open documents once per party and drops the settled', grouped.get('p1').length === 2 && !grouped.has('p2'));
  const dues = { ageing: { by_party: { p1: { undisputed: { d0_30: 1000 }, disputed: { d0_30: 50 }, total_minor: 1050 } } }, outstanding: { by_party: { p1: 1000, p2: 0 } }, follow: null };
  const needs = { by_party: new Map([['p1', { marks: 2 }]]) };
  const row = Rows.partyRow({ currency: 'INR', ageOpts: () => ({ creditDaysOf: () => null }) }, 'debtors', 'p1', dues, grouped.get('p1'), needs);
  ok('partyRow: a customer is positive, oldest due is the earliest, needs ride beside the balance', row.balance_minor === 1000 && row.side === 'customer' && row.oldest_due === '2026-09-20' && row.needs.marks === 2, JSON.stringify(row));
  ok('partyRow: the buckets carry the disputed share too and the disputed total is kept', row.buckets.d0_30 === 1050 && row.disputed_minor === 50);
  ok('partyRow: a supplier row is signed negative', Rows.partyRow({ currency: 'INR', ageOpts: () => ({ creditDaysOf: () => null }) }, 'creditors', 'p1', dues, grouped.get('p1'), needs).balance_minor === -1000);
  ok('refusal: a party that owes nothing and holds nothing open is not a row (E15)', Rows.partyRow({ currency: 'INR', ageOpts: () => ({ creditDaysOf: () => null }) }, 'debtors', 'p2', { ageing: { by_party: {} }, outstanding: { by_party: { p2: 0 } } }, [], needs) === null);
  const into = { balance_minor: 1000, disputed_minor: 0, needs: { marks: 1 }, side: 'customer', oldest_due: '2026-10-01', buckets: { d0_30: 5 }, follow_up: 'cust' };
  Rows.mergeSides(into, { balance_minor: -300, disputed_minor: 0, needs: { marks: 2 }, side: 'supplier', oldest_due: '2026-09-01', buckets: { d0_30: -2, d31_60: 4 }, follow_up: 'supp' }, null, false, 'INR');
  ok('mergeSides nets a party on both lists: balance, needs, buckets, earliest due; the customer half is what ages', into.balance_minor === 700 && into.needs.marks === 3 && into.side === 'both' && into.oldest_due === '2026-09-01' && into.buckets.d0_30 === 3 && into.buckets.d31_60 === 4 && into.follow_up === 'cust');
  const rowsById = new Map([['p1', { balance_minor: 1 }]]);
  Rows.mergeForeign(rowsById, [{ party_id: 'p1', txn_currency: 'USD', txn_minor: 100, fn_minor: 8300 }, { party_id: 'p1', txn_currency: 'USD', txn_minor: 50, fn_minor: 4150 }, { party_id: 'nobody', txn_currency: 'USD', txn_minor: 1, fn_minor: 1 }], 'INR');
  ok('mergeForeign adds a foreign balance beside the books figure, one line per currency, and ignores a party with no row', rowsById.get('p1').foreign.length === 1 && rowsById.get('p1').foreign[0].balance_minor === 150 && rowsById.get('p1').foreign[0].carried_minor === 12450);

  // the whole read, in memory
  chart = [{ role: 'debtors', account_id: 'AD' }];
  rowsBy = { AD: [dbBill('p1', 'B1', 1000, '2026-10-01', '2026-10-15'), dbBill('p1', 'B2', 500, '2026-10-20')] };
  const names = async (handle, entity, ids) => new Map(ids.map((id) => [String(id), { party_no: 'P-1', name: 'Ravi' }]));
  const req = { books: { country: 'IN' } };
  const out = await Dues.read({}, 'shop', { req, fin: false, pay: false, sides: ['debtors'], asOf: '2026-11-01', partyNames: names });
  ok('read: one row per party with its balance in words, the biggest first', out.rows.length === 1 && out.rows[0].balance_minor === 1500 && out.rows[0].balance_words === 'owes you' && out.rows[0].name === 'Ravi' && out.payables === null, JSON.stringify(out));
  ok('read: a past day reads every row (not only the open ones)', calls.items === 1 && calls.openItems === 0);
  await Dues.read({}, 'shop', { req, fin: false, pay: false, sides: ['debtors'], asOf: '2026-11-17', partyNames: names });
  ok('read: as at today reads the OPEN documents only (GROWTH5Y)', calls.openItems === 1);
  const later = await Dues.read({}, 'shop', { req, fin: false, pay: false, sides: ['debtors'], asOf: '2026-09-30', partyNames: names });
  ok('refusal: a document dated after the asOf day is not read into it (age by document date)', later.rows.length === 0);
  // B1 (Fable 1117b, client 013): a party on BOTH lists is on each aged table with that list's own amount, and each total ties to its control ledger
  chart = [{ role: 'debtors', account_id: 'AD' }, { role: 'creditors', account_id: 'AC' }];
  const supBill = Object.assign(dbBill('p1', 'S1', 4642, '2026-10-01', '2026-10-31'), { side: 'payable' });
  rowsBy = { AD: [dbBill('p1', 'B1', 5000, '2026-06-01', '2026-06-15'), dbBill('p2', 'B9', 440, '2026-10-20', '2026-11-20')], AC: [supBill] };
  const both = await Dues.read({}, 'shop', { req, fin: false, pay: false, sides: ['debtors', 'creditors'], asOf: '2026-11-01', partyNames: names });
  const harbour = both.rows.find((r) => r.party_id === 'p1');
  const totals = Dues.agedTotals(both.rows, ['debtors', 'creditors'], 'INR');
  ok('both sides: the net stays (358-style) and each list keeps its own amount in sides', harbour.side === 'both' && harbour.balance_minor === 358 && harbour.sides.customer.balance_minor === 5000 && harbour.sides.supplier.balance_minor === -4642, JSON.stringify(harbour.sides));
  ok('both sides: the customer total ties to the debtors control (5,440), the supplier total to the creditors control', totals.customer.balance_minor === 5440 && totals.supplier.balance_minor === -4642, JSON.stringify(totals));
  ok('both sides: the late debtor is in the customer total aged 90+ days', totals.customer.d90_plus === 5000, JSON.stringify(totals.customer));
  ok('both sides, cost-blind reader: the supplier half rides nowhere (sides null, balance hidden)', (() => { const blind = require(path.join(API, 'lib', 'dues-view')).blindDuesRow(harbour); return blind.sides === null && blind.balance_minor === null && blind.follow_up === null; })(), 'blind row');
  // DUES NETS (group heads on the server) + the owing filter: hand cases, both directions
  const hand = [
    { party_id: 'a', side: 'customer', balance_minor: 100000, disputed_minor: 0 }, /* owes 1,000.00 */
    { party_id: 'b', side: 'customer', balance_minor: 25050, disputed_minor: 0 }, /* owes 250.50 */
    { party_id: 'c', side: 'customer', balance_minor: -10000, disputed_minor: 0 } /* overpaid 100.00 */
  ];
  const heads = Dues.sideGroups(hand, 'INR');
  ok('sideGroups: 3 customers (1,000.00 · 250.50 · overpaid -100.00) → To collect 2 parties, 125050 (1,250.50); the overpaid one is under customers paid ahead, 1 party, -10000; the other heads are 0, present (DUES-CREDIT-SIDE-1)', heads.rcv.count === 2 && heads.rcv.total_minor === 125050 && heads.cadv.count === 1 && heads.cadv.total_minor === -10000 && heads.rcv.total_minor + heads.cadv.total_minor === 115050 && heads.adv.count === 0 && heads.adv.total_minor === 0 && heads.pay.count === 0 && heads.pay.total_minor === 0, JSON.stringify(heads));
  ok('owingParties: lists the 2 who still owe, in the read order; the overpaid one is not listed (and the reverse: dropping the filter lists 3)', (() => { const list = Dues.owingParties(hand); return list.length === 2 && list[0].party_id === 'a' && list[1].party_id === 'b' && hand.length === 3; })());
  ok('listOf: ?owing=1 lists the 2 who owe; without it all 3 (both directions)', Dues.listOf(hand, { owing: '1' }).length === 2 && Dues.listOf(hand, {}).length === 3);
  ok('one meaning of owing: groupTotals source reads owesNow, not its own copy of the test', !/Number\(row\.balance_minor\) > 0 \|\| Number\(row\.disputed_minor\) > 0/.test(require('fs').readFileSync(path.join(API, 'lib', 'books-dues.js'), 'utf8').split('function owesNow')[1].split('function owingParties')[1] || ''));
  const twoCurrencies = [{ party_id: 'u', side: 'customer', balance_minor: -5000, disputed_minor: 0, foreign: [{ currency: 'USD', balance_minor: -6000 }] }, { party_id: 'v', side: 'customer', balance_minor: 20000, disputed_minor: 0, foreign: [{ currency: 'EUR', balance_minor: 11000 }] }];
  const fxHeads = Dues.sideGroups(twoCurrencies, 'INR');
  ok('two currencies: the heads are the shop currency\'s balances only (To collect 200.00, paid ahead -50.00); a party\'s USD and EUR figures are never added into them', fxHeads.rcv.count === 1 && fxHeads.rcv.total_minor === 20000 && fxHeads.cadv.count === 1 && fxHeads.cadv.total_minor === -5000 && fxHeads.adv.count === 0 && fxHeads.pay.count === 0, JSON.stringify(fxHeads));
  const empty = Dues.sideGroups([], 'INR');
  ok('empty group: every head is count 0, net 0, never missing; the owing list is empty', ['rcv', 'cadv', 'adv', 'pay'].every((key) => empty[key].count === 0 && empty[key].total_minor === 0) && Dues.owingParties([]).length === 0);
  const mixed = [{ party_id: 's1', side: 'supplier', balance_minor: -20000, disputed_minor: 0 }, { party_id: 's2', side: 'supplier', balance_minor: 5000, disputed_minor: 0 }, { party_id: 'x', side: 'both', balance_minor: -300, disputed_minor: 0, sides: { customer: { balance_minor: 700, disputed_minor: 0 }, supplier: { balance_minor: -1000 } } }, { party_id: 'y', side: 'both', balance_minor: 400, disputed_minor: 0, sides: { customer: { balance_minor: 400, disputed_minor: 0 } } }].concat(hand);
  ok('owes_now both ways: owing true; overpaid, settled and supplier-only false; a both-sides row by its customer half; the same test the filter uses', hand.map((row) => Dues.withOwesNow(Object.assign({}, row)).owes_now).join() === 'true,true,false' && Dues.withOwesNow({ side: 'customer', balance_minor: 0, disputed_minor: 0 }).owes_now === false && Dues.withOwesNow(Object.assign({}, mixed[0])).owes_now === false && Dues.withOwesNow(Object.assign({}, mixed[2])).owes_now === true && Dues.owingParties(hand).length === hand.filter((row) => Dues.owesAsCustomer(row)).length);
  const mixedHeads = Dues.sideGroups(mixed, 'INR');
  ok('sideGroups: supplier owed = To pay, supplier paid ahead = Advance paid, both-sides follow the net sign; the four nets add up to the list total', mixedHeads.pay.count === 2 && mixedHeads.pay.total_minor === -20300 && mixedHeads.adv.count === 1 && mixedHeads.adv.total_minor === 5000 && mixedHeads.rcv.count === 3 && mixedHeads.rcv.total_minor === 125450 && mixedHeads.cadv.count === 1 && mixedHeads.cadv.total_minor === -10000 && mixedHeads.rcv.total_minor + mixedHeads.cadv.total_minor + mixedHeads.adv.total_minor + mixedHeads.pay.total_minor === mixed.reduce((sum, row) => sum + row.balance_minor, 0), JSON.stringify(mixedHeads));
  ok('owingParties: a both-sides row counts by its CUSTOMER half (owes 700 though the net is -300); a supplier-only row never', Dues.owingParties(mixed).map((row) => row.party_id).join() === 'x,y,a,b');
  ok('owesNow: a disputed amount still owes; zero and overpaid do not (the ONE meaning groupTotals reads too)', Dues.owesNow({ balance_minor: 0, disputed_minor: 5 }) && !Dues.owesNow({ balance_minor: 0, disputed_minor: 0 }) && !Dues.owesNow({ balance_minor: -1, disputed_minor: 0 }) && Dues.groupTotals([{ side: 'customer', balance_minor: 0, disputed_minor: 5 }], 'INR', 'collect').coll.count === 1);
  ok('pageExtras carries side_groups on every read (plain too); a cost-blind reader gets null beside the hidden total', 'side_groups' in Dues.pageExtras(false, null, hand, ['debtors'], 'INR') && require(path.join(API, 'lib', 'dues-view')).blindDuesAnswer({ parties: [{ side: 'supplier', balance_minor: -5 }], side_groups: heads, total_minor: -5 }).side_groups === null);
  /* FIN-250: the net line of ONE side comes from that side's two heads, never from total_minor (which holds both sides) */
  const shop = [{ side: 'customer', balance_minor: 100000 }, { side: 'customer', balance_minor: -10000 }, { side: 'supplier', balance_minor: -30000 }];
  const netOf = (rows) => Dues.sideNets(Dues.sideGroups(rows, 'INR'), ['debtors', 'creditors'], 'INR');
  ok('FIN-250: customers 1,000.00, 100.00 paid ahead, a supplier bill 300.00 → the customers\' net is 900.00, never 600.00; the supplier owes-line is 300.00', JSON.stringify(netOf(shop)) === JSON.stringify({ customer: { owed_minor: 100000, paid_ahead_minor: 10000, net_minor: 90000 }, supplier: { owed_minor: 30000, paid_ahead_minor: 0, net_minor: 30000 } }), JSON.stringify(netOf(shop)));
  ok('FIN-250: a supplier bill of 5,000.00 leaves the customers\' net 900.00, above zero', netOf(shop.slice(0, 2).concat({ side: 'supplier', balance_minor: -500000 })).customer.net_minor === 90000);
  /* one party that is both: customer half +700.00, supplier half -1,000.00, netted -300.00: it sits whole under To pay, as the reader sees the groups */
  const bothParty = netOf(shop.concat({ side: 'both', balance_minor: -30000, sides: { customer: { balance_minor: 70000 }, supplier: { balance_minor: -100000 } } }));
  ok('FIN-250: a party that is both stays whole in its group: customers still 900.00, suppliers 600.00 = To pay', bothParty.customer.net_minor === 90000 && bothParty.supplier.owed_minor === 60000 && bothParty.supplier.net_minor === 60000, JSON.stringify(bothParty));
  /* the case seen on Dues, 26 Dec: owed 2,566,340.48 · paid ahead 500.00 · a supplier bill of 30,000.00 · and one party that is both (customer 700.00, supplier 1,000.00) */
  const seen = netOf([{ side: 'customer', balance_minor: 256634048 }, { side: 'customer', balance_minor: -50000 }, { side: 'supplier', balance_minor: -3000000 }, { side: 'both', balance_minor: -30000, sides: { customer: { balance_minor: 70000 }, supplier: { balance_minor: -100000 } } }]);
  ok('FIN-250: owed 2,566,340.48 less paid ahead 500.00 = net 2,565,840.48; the 30,000.00 owed to a supplier is not taken off it', JSON.stringify(seen.customer) === JSON.stringify({ owed_minor: 256634048, paid_ahead_minor: 50000, net_minor: 256584048 }) && seen.supplier.net_minor === 3030000, JSON.stringify(seen));
  ok('FIN-250: a side not read is null; a cost-blind reader gets no net', Dues.sideNets(Dues.sideGroups(shop, 'INR'), ['debtors'], 'INR').supplier === null && require(path.join(API, 'lib', 'dues-view')).blindDuesAnswer({ parties: [{ side: 'supplier', balance_minor: -5 }], side_net: netOf(shop), total_minor: -5 }).side_net === null);
  // a credit-noted bill counts net: 1,000.00 bill less a 400.00 credit note = 600.00 in To collect
  /* as the ledger writes it: the credit on account (-400.00), then the two halves of its allocation (-400.00 on the bill, +400.00 on the credit) */
  const creditNoteRows = [['on_account', 'CN1', -40000], ['allocation', 'B1', -40000], ['allocation', 'CN1', 40000]].map(([kind, against, minor], at) => Object.assign(dbBill('p1', 'CN1', minor, '2026-10-05'), { item_id: 'CN1-' + at, ref_kind: kind, against_ref: against }));
  chart = [{ role: 'debtors', account_id: 'AD' }];
  rowsBy = { AD: [dbBill('p1', 'B1', 100000, '2026-10-01', '2026-10-15'), ...creditNoteRows] };
  const noted = await Dues.read({}, 'shop', { req, fin: false, pay: false, sides: ['debtors'], asOf: '2026-11-01', partyNames: names });
  const notedHeads = Dues.sideGroups(noted.rows, 'INR');
  ok('credit-noted bill counts net: the row is 60000 and To collect is 1 party, 60000', noted.rows.length === 1 && noted.rows[0].balance_minor === 60000 && notedHeads.rcv.count === 1 && notedHeads.rcv.total_minor === 60000, JSON.stringify([noted.rows.map((r) => r.balance_minor), notedHeads.rcv]));
  chart = [];
  const closed = await Dues.read({}, 'shop', { req, fin: false, pay: false, sides: ['debtors', 'creditors'], asOf: '2026-11-01', partyNames: names });
  ok('fail closed: a role with no chart account reads nothing — no rows, no payables, no throw', closed.rows.length === 0 && closed.payables === null);
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exit(1); });
