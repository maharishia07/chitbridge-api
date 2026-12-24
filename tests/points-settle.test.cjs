// @guard
'use strict';
/**
 * tests/points-settle.test.cjs — points-1224 (the owner, 24 Dec 2026): the points SPENT come from the server's own bill (business_json.redemption),
 * and nothing is EARNED on the part covered by points (the bill's total is already net of them; there is no setting).
 * OWNS      reward-store.settle over a fake ledger and a fake bill: the slot wins over the till's figure; a bill from before the slot keeps it;
 *           a replay that states another figure but matches the bill is answered, any other is refused in words.
 * CALLED BY the guard runner (`// @guard`)
 * FLOW      fake bill + fake ledger -> settle -> ledger rows
 *
 * Run: node tests/points-settle.test.cjs   · no DB, no network.
 */
const assert = require('assert');
const store = require('../lib/reward-store');
const counterBill = require('../lib/counter-bill');
require('../lib/xact-lock').lockKeys = async () => undefined;

const ledger = [];
const db = {
  query: async (sql, params) => {
    if (/INSERT INTO reward_ledger/.test(sql)) {
      const [, , value, points, why, ref] = params;
      if (ledger.some((x) => x.value === value && x.ref === ref && x.why === why)) return { rows: [] };
      ledger.push({ value, points, why, ref, at: new Date() });
      return { rows: [{ entry_id: ledger.length }] };
    }
    if (/GROUP BY why/.test(sql)) {
      const sums = {};
      ledger.filter((x) => x.ref === params[3]).forEach((x) => { sums[x.why] = (sums[x.why] || 0) + x.points; });
      return { rows: Object.keys(sums).map((why) => ({ why, points: sums[why] })) };
    }
    if (/FROM reward_ledger/.test(sql)) {
      const total = ledger.reduce((sum, x) => sum + x.points, 0);
      return { rows: ledger.map((x) => Object.assign({}, x, { total })).reverse() };
    }
    return { rows: [] };
  }
};
const withEntity = async (entity, fn) => fn(db);
/* the shop's bill: 22.00 of goods, 5.00 of points off, total 17.00 (the engine's stored money) */
let BILL;
const netBill = (redemption) => ({ billed_at: null, redemption, line_items: [], summary_json: { money: { total: 17, savings: 5, gross: 22 } } });
counterBill.byRef = async () => BILL;
const prog = { definition_id: 'd1', name: 'Points', earn: { kind: 'per_amount', per: 1, points: 1 } };
const holder = { scheme: 'phone', value: '0400000000' };
const settle = (ref, spend, earn) => store.settle('e1', holder, prog, { ref, spend, earn }, withEntity);
const spentOn = (ref) => -ledger.filter((x) => x.ref === ref && x.why === 'spent').reduce((sum, x) => sum + x.points, 0);

(async () => {
  BILL = netBill({ points: 500, worth: 5 });
  const first = await settle('B1', 900, true);
  assert.deepStrictEqual([first.spent, spentOn('B1')], [500, 500], 'the bill says 500 were used; the till said 900');
  assert.strictEqual(first.added, 17, 'earned on the 17.00 paid, not the 22.00 before the points');
  console.log('  ok the spend is the bill\'s, and nothing is earned on the part the points covered');

  assert.strictEqual((await settle('B1', 900, true)).replayed, true, 'the same post again is a replay, not a refusal');
  assert.strictEqual((await settle('B1', 500, true)).spent, 500);
  assert.strictEqual((await settle('B1', 9, true)).spent, 500, 'the bill says 500, which is what was recorded');
  BILL = netBill(null);
  await assert.rejects(() => settle('B1', 9, true), (e) => e.code === 'REWARD_REF_REUSED');
  console.log('  ok replays answer the same; a figure that matches neither the ledger nor the bill is refused');

  BILL = netBill(null);
  const before = await settle('B2', 40, false);
  assert.deepStrictEqual([before.spent, spentOn('B2')], [40, 40], 'a queued post for a bill from before the slot keeps its figure');
  console.log('  ok a bill without the slot: the till\'s figure stands');
  console.log('\n3 checks passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
