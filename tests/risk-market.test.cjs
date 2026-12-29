'use strict';
// @type: unit
// @guard
/**
 * risk-market.test.cjs — the Market rules (lib/risk-market.js) by hand figures.
 * OWNS      the proof of which purchases are compared, the earlier selling price, what is still missing a month, and what is left out with its reason
 * MIN unit-per-rule · refusal-path
 */
const assert = require('assert');
const { marketOf } = require('../lib/risk-market');

let ran = 0;
const ok = (name) => { ran++; console.log('ok  ' + name); };
const today = '2026-12-26';
const buy = (on, rate, more) => Object.assign({ on, rate_minor: rate, unit: 'bottle', basis: 'net', currency: 'AUD', supplier: 'Oils one' }, more);
const bill = (on, net) => ({ on, net_minor: net, unit: 'bottle' });
/* HAND: engine oil bought at 18.00, now 21.60; billed at 30.00 before and still 30.00; 120 a month: (3.60 - 0.00) x 120 = 432.00 */
const oil = (more) => Object.assign({ item_id: 'oil', name: 'Engine oil 4 l', purchases: [buy('2026-10-01', 1800), buy('2026-12-01', 2160)], billed: [bill('2026-11-20', 3000)], sell_minor: 3000, sold_a_month: 120 }, more);
const of = (...items) => marketOf({ items, currency: 'AUD', today });

{
  const answer = of(oil());
  assert.strictEqual(answer.state, 'ok');
  assert.strictEqual(answer.less_a_month_minor, 43200);
  const row = answer.items[0];
  assert.deepStrictEqual([row.paid_minor, row.pay_now_minor, row.left_before_minor, row.left_now_minor, row.less_a_month_minor], [1800, 2160, 1200, 840, 43200]);
  assert.deepStrictEqual([row.paid_on, row.pay_now_on], ['2026-10-01', '2026-12-01']);
  ok('18.00 to 21.60, sold at 30.00, 120 a month: 432.00 less');
}
{
  assert.strictEqual(of(oil({ sell_minor: 3100 })).less_a_month_minor, 31200, '(3.60 - 1.00) x 120 = 312.00');
  assert.strictEqual(of(oil({ sell_minor: 3360 })).state, 'none', 'the selling price rose by the whole 3.60');
  assert.strictEqual(of(oil({ sell_minor: 3500 })).state, 'none', 'a gain is not listed');
  ok('a selling price raised in part leaves what is still missing');
}
{
  const bought = (purchases) => of(oil({ purchases }));
  assert.strictEqual(bought([buy('2026-12-01', 2160)]).state, 'none', 'no earlier price');
  assert.strictEqual(bought([buy('2026-10-01', 2400), buy('2026-12-01', 2160)]).state, 'none', 'a fall is not a rise');
  assert.strictEqual(bought([buy('2026-05-01', 1800), buy('2026-12-01', 2160)]).state, 'none', 'older than 180 days');
  assert.strictEqual(bought([buy('2026-10-01', 1800), buy('2026-11-01', 0), buy('2026-12-01', 2160)]).items[0].paid_minor, 1800, 'a rate of zero is no price');
  const supplier = bought([buy('2026-10-01', 1800), buy('2026-12-01', 2160, { supplier: 'Oils two' })]).items[0];
  assert.deepStrictEqual([supplier.supplier_before, supplier.supplier_now], ['Oils one', 'Oils two']);
  ok('which purchases are compared');
}
{
  /* the rise began on 1 November; the bill of 20 November is at the raised cost and says nothing about the price before it */
  const answer = of(oil({ purchases: [buy('2026-10-01', 1800), buy('2026-11-01', 2160), buy('2026-12-01', 2160)], billed: [bill('2026-10-20', 2900), bill('2026-11-20', 3000)] }));
  assert.strictEqual(answer.items[0].sell_before_minor, 2900);
  assert.strictEqual(answer.less_a_month_minor, 31200, '(3.60 - 1.00) x 120');
  ok('the earlier selling price is the one billed before the cost first rose');
}
{
  const unknown = of(oil({ billed: [] }));
  assert.deepStrictEqual([unknown.state, unknown.less_a_month_minor, unknown.apart.earlier_price_unknown.length], ['none', 0, 1]);
  assert.strictEqual(of(oil({ purchases: [buy('2026-10-01', 1800), buy('2026-12-01', 2160, { basis: null })] })).apart.not_compared, 1, 'tax basis not known');
  assert.strictEqual(of(oil({ purchases: [buy('2026-10-01', 1800), buy('2026-12-01', 2160, { currency: 'USD' })] })).apart.not_compared, 1);
  assert.strictEqual(of(oil({ purchases: [buy('2026-10-01', 1800, { basis: 'landed' }), buy('2026-12-01', 2160)] })).state, 'none', 'a landed cost is not set against a bare price');
  assert.strictEqual(of(oil({ sell_minor: null })).apart.no_price, 1);
  assert.strictEqual(of(oil({ sold_a_month: 0 })).apart.no_sales, 1);
  assert.strictEqual(of(oil({ sold_a_month: undefined })).apart.no_sales, 1);
  ok('what is left out says why and is not in the total');
}
{
  const many = Array.from({ length: 12 }, (_, at) => oil({ item_id: 'i' + at, name: 'Item ' + at, sold_a_month: at + 1 }));
  const answer = of(...many);
  assert.deepStrictEqual([answer.items_count, answer.items.length, answer.more], [12, 10, 2]);
  assert.strictEqual(answer.items[0].less_a_month_minor, 4320, '3.60 x 12');
  assert.strictEqual(answer.less_a_month_minor, 28080, '3.60 x (1 + 2 + ... + 12) = 3.60 x 78');
  ok('the largest first, ten shown, the total over all of them');
}
console.log(ran + ' checks passed');
