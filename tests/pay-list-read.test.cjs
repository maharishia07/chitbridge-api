// @guard
/* tests/pay-list-read.test.cjs — the Payables page's rows and tiles (lib/pay-list-read shape and tileOf), hand figures. Pure: no database.
 * Today 2026-12-26, 5,500.00 in the bank: Tidewell 1,850.00 due 18 Dec (late), Lanternfish 1,400.00 due 30 Dec, Quartzline 30,000.00 due 5 Jan, one bill of 2,350.00 due in March.
 */
'use strict';
const assert = require('assert');
const { shape, tileOf } = require('../lib/pay-list-read');
let checks = 0;
const ok = (name) => console.log('  ok  ' + ++checks + ' ' + name);

const asOf = '2026-12-26';
assert.deepStrictEqual(
  ['2026-12-25', '2026-12-26', '2027-01-02', '2027-01-03', '2027-01-25', '2027-01-26', null].map((day) => tileOf(day, asOf)),
  ['late', 'week', 'week', 'month', 'month', 'later', 'week']
);
ok('late before today; 7 days and 30 days are inside their tile; no due day is owed now');

const bill = (ref, party_id, amount_minor, due_date) => ({ ref, party_id, amount_minor, date: due_date, due_date });
const out = shape({
  asOf,
  currency: 'AUD',
  money_minor: 550000,
  bank_minor: 500000,
  drawer_minor: 50000,
  bills: [bill('D', 'P4', 235000, '2027-03-01'), bill('C', 'P3', 3000000, '2027-01-05'), bill('A', 'P1', 185000, '2026-12-18'), bill('B', 'P2', 140000, '2026-12-30')],
  held: [bill('X', 'P2', 9900, '2026-12-01')],
  billNos: { A: 'TP-88' },
  nameOf: (id) => 'S' + id
});
assert.deepStrictEqual(out.rows.map((row) => [row.ref, row.tile, row.after_minor]), [['A', 'late', 365000], ['B', 'week', 225000], ['C', 'month', -2775000], ['D', 'later', -3010000]]);
ok('oldest due first, and what the bank would hold after each, below zero when it does not reach');
assert.deepStrictEqual(Object.values(out.tiles), [{ count: 1, minor: 185000 }, { count: 1, minor: 140000 }, { count: 1, minor: 3000000 }, { count: 1, minor: 235000 }]);
assert.strictEqual(out.total_minor, 3560000);
ok('the four tiles add up to the total, and a bill in dispute is in none of them');
assert.deepStrictEqual([out.rows[0].name, out.rows[0].bill_no, out.rows[1].bill_no, out.held.map((row) => row.ref)], ['SP1', 'TP-88', null, ['X']]);
ok('each row names its supplier and bill; the held bill is named apart');

/* a written cheque of 1,000.00 to Quartzline, not yet paid: datedSide has taken it off the bill (29,000.00 left); the cheque row takes it off the bank */
const written = shape({
  asOf,
  currency: 'AUD',
  money_minor: 550000,
  bills: [bill('C', 'P3', 2900000, '2027-01-05')],
  cheques: [{ payment_id: 'Q1', party_id: 'P3', amount_minor: 100000, date: asOf, cheque_no: '000123' }],
  held: [],
  billNos: {},
  nameOf: () => 'Quartzline'
});
assert.deepStrictEqual(written.rows.map((row) => [row.kind, row.after_minor]), [['cheque', 450000], ['bill', -2450000]]);
assert.strictEqual(written.cheques_counted, true);
assert.strictEqual(written.total_minor, 2900000);
assert.strictEqual(written.tiles.month.minor, 2900000);
ok('a written cheque is taken off first; after the bill minus 24,500.00; tiles and total are over bills only');

/* money today is bank and drawer together: 5,000.00 + 500.00 = 5,500.00, both named beside it */
assert.deepStrictEqual([out.money_minor, out.bank_minor, out.drawer_minor], [550000, 500000, 50000]);
ok('money today is bank and drawer together, each said beside it');

/* the rows come a page at a time; money after each, the tiles and the total are over every row */
const many = (query) =>
  shape({
    asOf,
    currency: 'AUD',
    money_minor: 100000,
    bills: Array.from({ length: 250 }, (_, i) => bill('B' + String(i).padStart(3, '0'), 'P1', 100, '2027-01-05')),
    held: [],
    billNos: {},
    nameOf: () => 'S',
    query
  });
const first = many();
assert.deepStrictEqual([first.rows.length, first.rows_total, first.limit, first.more, first.next, first.total_minor, first.tiles.month.count], [100, 250, 100, true, '100', 25000, 250]);
const last = many({ pay_after: '200', pay_limit: '200' });
assert.deepStrictEqual([last.rows.length, last.more, last.next, last.rows[0].ref, last.rows[0].after_minor, last.rows[49].after_minor], [50, false, null, 'B200', 79900, 75000]);
ok('one page of rows with the cursor to the next; the running figure carries over the pages');

/* a seat with money hidden: the server sends no pay_list and no cash figure, and reads nothing for it */
const cost = require('../lib/cost');
const seats = require('../lib/seat-abilities');
(async () => {
  const [wasBlind, wasMay] = [cost.isCostBlind, seats.mayDo];
  cost.isCostBlind = async () => true;
  seats.mayDo = () => true;
  const listed = require('../lib/dues-list-read').page('shop', { parties: [] }, { asOf, currency: 'AUD' });
  assert.deepStrictEqual(await listed.payList({ query: {} }), { cost_hidden: true });
  [cost.isCostBlind, seats.mayDo] = [wasBlind, wasMay];
  ok('a cost-blind seat gets cost_hidden and nothing else');
  console.log('pay-list-read: ' + checks + ' checks passed');
})().catch((failure) => {
  console.error(failure);
  process.exitCode = 1;
});
