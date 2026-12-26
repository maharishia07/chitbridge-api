// @guard
/* tests/order-billing-1226.test.cjs — what of an order is billed, what is left to bill and what a saved bill adds to "delivered", by quantity. Hand cases.
 * module under test: lib/order-billing.js (linesToBill · owedOf · creditedInFull · owedRows) · lib/delivery-rows.js (givenRows refuses). Pure: no database.
 */
'use strict';
const assert = require('assert');
const { givenRows } = require('../lib/delivery-rows');
/* fail closed: a row that says nothing is refused before anything is written */
for (const row of [{ quantity: 1 }, { line_id: 'L1', quantity: 0 }, { line_id: 'L1', kind: 'add' }]) assert.throws(() => givenRows(row), (e) => e.status === 400);
assert.throws(() => givenRows([]), (e) => e.status === 400);
assert.strictEqual(givenRows({ line_id: 'L1', quantity: -2 }).length, 1);
const { linesToBill, owedOf, creditedInFull } = require('../lib/order-billing');

const orderLine = (line_id, ordered, rate, moved = 0, item_id = 'soap', unit = 'piece') => ({ line_id, item_id, name: item_id, unit, rate, ordered, moved, remaining: ordered - moved });
const bill = (quantity, price = 11, extra = {}) => ({ lines: [Object.assign({ item_data: { item_id: 'soap' }, quantity, unit: 'piece', price }, extra)] });
const one = (ordered, moved, bills) => linesToBill([orderLine('L1', ordered, 11, moved)], bills);
const say = (lines) => lines.map((l) => [l.billed, l.unbilled, l.billed_over, owedOf([l]).reduce((sum, r) => sum + r.quantity, 0)]);
let checks = 0;
const ok = (name) => console.log('  ok  ' + ++checks + ' ' + name);

/* [billed, unbilled, billed over, added to delivered] for 10 ordered */
assert.deepStrictEqual(say(one(10, 4, [bill(10)])), [[10, 0, 0, 6]]);
ok('4 delivered, 10 billed: 6 more leave, never 10 (14 delivered)');
assert.deepStrictEqual(say(one(10, 4, [bill(4)])), [[4, 6, 0, 0]]);
assert.deepStrictEqual(say(one(10, 4, [bill(4), bill(6)])), [[10, 0, 0, 6]]);
ok('4 delivered, bill 4 adds nothing and 6 are left to bill; bill 6 then adds 6');
assert.deepStrictEqual(say(one(10, 0, [bill(4)])), [[4, 6, 0, 4]]);
assert.deepStrictEqual(say(one(10, 8, [bill(4), bill(6)])), [[10, 0, 0, 2]]);
ok('bill 4, 4 more delivered on Tasks, bill 6: delivered 4, 8, 10');
assert.deepStrictEqual(say(one(10, 10, [bill(10), bill(10)])), [[20, 0, 10, 0]]);
ok('two counters each bill 10: both stand, nothing more leaves, billed over by 10');
assert.deepStrictEqual(say(one(8, 8, [bill(10)])), [[10, 0, 2, 0]]);
ok('the order amended to 8 after 10 were billed: billed over by 2');
assert.deepStrictEqual(say(one(10, 0, [Object.assign({ credited: true }, bill(10))])), [[0, 10, 0, 0]]);
ok('a bill credited in full counts nothing');

/* one product on two order lines, 2 at 10.00 and 1 at 8.00 */
const two = () => [orderLine('A', 2, 10), orderLine('B', 1, 8)];
assert.deepStrictEqual(linesToBill(two(), [bill(1, 8)]).map((l) => l.billed), [0, 1]);
assert.deepStrictEqual(linesToBill(two(), [bill(3, 10)]).map((l) => l.billed), [2, 1]);
assert.deepStrictEqual(linesToBill(two(), [bill(1, 8, { order_line_id: 'A' })]).map((l) => l.billed), [1, 0]);
ok('a bill line counts against the line it names, else item and price first, the rest in the order of the lines');

const grams = linesToBill([orderLine('G', 500, 1, 0, 'salt', 'g')], [{ lines: [{ item_id: 'salt', quantity: 1, unit: 'kg', price: 100 }] }]);
assert.deepStrictEqual([grams[0].billed, grams[0].unbilled, grams[0].billed_other], [0, 500, [{ quantity: 1, unit: 'kg' }]]);
ok('another unit is kept to be said, never subtracted');

assert.strictEqual(creditedInFull([{ item_id: 'soap', quantity: 10 }], [{ item_id: 'soap', quantity: 4 }, { item_id: 'soap', quantity: 6 }]), true);
assert.strictEqual(creditedInFull([{ item_id: 'soap', quantity: 10 }], [{ item_id: 'soap', quantity: 4 }]), false);
ok('credited in full only when every quantity came back');

/* the delivery door: `billed` alone, and never empty (an empty number would be answered "has not arrived yet" for ever) */
const { billedNo } = require('../lib/order-billing');
assert.deepStrictEqual([billedNo({ rows: [] }), billedNo([{ line_id: 'L1' }]), billedNo({ billed: ' B-1 ' })], [null, null, 'B-1']);
for (const body of [{ billed: 'B-1', rows: [] }, { billed: '  ' }, { billed: '' }, { billed: null }, { billed: 7 }]) assert.throws(() => billedNo(body), (e) => e.status === 400);
ok('billed beside rows, or empty, is refused 400');

/* a seat without cost rights keeps the quantities of the one-order answer and loses the rate */
const quantities = { delivered: 4, billed: 4, unbilled: 6, billed_over: 0, billed_other: [{ quantity: 1, unit: 'box' }] };
const blind = require('../lib/cost-view').hideTaskCosts({ chit_id: 'O1', lines: [Object.assign({ line_id: 'L1', rate: 11 }, quantities)] }, 'buy');
assert.deepStrictEqual(blind.lines[0], Object.assign({ line_id: 'L1' }, quantities));
ok('without cost rights the five quantities stay');
/* fail closed: a bill the server has not received records nothing and is refused with the counter's waiting code (fake reads, no database) */
(async () => {
  require('../lib/select').rows = async () => [{ chit_id: 'O1', direction: 'received' }];
  require('../lib/deliverline').progressMany = async () => new Map();
  const reads = (bills) => ({
    query: async (sql) => ({
      rows: /pg_advisory|credit_note|AS order_id FROM chit_header/.test(sql) ? [] /* no bill stands under the number (ORD-109) */ : /AS till_id, d\.line_items/.test(sql) ? bills : [{ business_json: {}, line_items: [{ line_id: 'L1', item_id: 'soap', quantity: 10, unit: 'piece', price: 11 }] }]
    })
  });
  const { owedRows, billsOfOrder } = require('../lib/order-billing');
  const adds = await owedRows('E1', 'O1', 'B-1');
  await assert.rejects(adds(reads([])), (e) => e.status === 409 && e.refused === true && e.body.code === 'BILL_NOT_RECORDED');
  const rows = await (await owedRows('E1', 'O1', 'B-1'))(reads([{ chit_id: 'C1', order_id: 'O1', no: 'B-1', till_id: 'T1', line_items: [{ item_id: 'soap', quantity: 4, unit: 'piece', price: 11 }] }]));
  assert.deepStrictEqual([rows.length, rows[0].quantity, rows[0].client_ref], [1, 4, 'billed:B-1']);
  ok('a bill not yet arrived is refused and waits; once there it adds what it billed, once per bill number');

  /* a credit note for all 10 units of bill B-1 (till T1). The fake answers the note read by the house rule on the values the caller asks with: by the bill's id, or, only for a note with no id, by number on the bill's own till */
  const tenOnT1 = [{ chit_id: 'C1', order_id: 'O1', no: 'B-1', till_id: 'T1', line_items: [{ item_id: 'soap', quantity: 10, unit: 'piece', price: 11 }] }];
  const leftAfter = async (note) => {
    const asked = [];
    const db = {
      query: async (sql, params) => {
        if (/DISTINCT ON \(h\.chit_id\)/.test(sql)) {
          asked.push([params[1], params[2], params[5]]);
          return { rows: note.against_id === params[1] || (!note.against_id && note.till === params[5] && note.bill_no === params[2]) ? [{ chit_id: 'N1' }] : [] };
        }
        if (/FROM chit_detail WHERE entity_id = \$1 AND chit_id = ANY/.test(sql)) return { rows: [{ chit_id: 'N1', line_items: tenOnT1[0].line_items }] };
        return { rows: tenOnT1 };
      }
    };
    const bills = await billsOfOrder(db, 'E1', 'O1');
    assert.deepStrictEqual(asked, [['C1', 'B-1', 'T1']]);
    return linesToBill([orderLine('L1', 10, 11, 10)], bills)[0].unbilled;
  };
  assert.strictEqual(await leftAfter({ against_id: 'C1' }), 10);
  ok('a credit note naming the bill by id for all of it: 10 left to bill again');
  assert.strictEqual(await leftAfter({ bill_no: 'B-1', till: 'T2' }), 0);
  ok('the same bill number on another till changes nothing');
  console.log('order-billing: ' + checks + ' checks passed');
})().catch((failure) => {
  console.error(failure);
  process.exitCode = 1;
});
