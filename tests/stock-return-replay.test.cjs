#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/stock-return-replay.test.cjs — A SALE AND A RETURN: THE STORED BALANCE, THE REPLAY AND THE SHELF AS AT ARE ONE FIGURE, THE HAND FIGURE.
 * UNIT      13 INVENTORY / STOCK & TRACEABILITY / On hand & movements · Closing stock for the books
 * OWNS      the finding circles-1224 stock r8 (24 Dec 2026): closing stock after a customer return posted 88.26 against a shelf of 92.10, because the
 *           log keeps a return's missing rate as NULL and the engine read NULL as a cost of 0 on replay. Through the real lib/stock-store.js
 *           (post · balanceOf · rebuild · asAt) on a stand-in for the two tables: live = replay = as at = hand (17 widgets worth 81.60); a receipt
 *           kept with no cost makes the shelf unreadable BY NAME, never a value of 0; the door refuses a null cost (OPS-97).
 * CALLED BY scripts/guards.cjs · CI. No database: the stand-in answers the store's own statements.
 * FLOW      post ×6 → stock_movement rows (rate NULL where none was given) → rebuild / asAt → inventory.replay → asserted against the hand figures
 * CARD      13-inventory-stock-and-traceability/on-hand-and-movements
 */
'use strict';
const assert = require('assert');
const path = require('path');
const store = require(path.join(__dirname, '..', 'lib', 'stock-store.js'));

let checks = 0;
const pending = [];
const it = (what, fn) => pending.push(async () => { await fn(); checks++; console.log('  ok  ' + what); });

/* the stand-in: the movement log and the balance cache, answering the statements lib/stock-store.js issues */
const MOVES = [], BAL = [];
const keyOf = (r) => [r.entity_id, r.item_id, r.location, r.lot || ''].join('|');
const byTime = (a, z) => String(a.at).localeCompare(String(z.at));
const withEntity = async (entity_id, fn) => fn({ query: async (sql, args) => answer(sql, args) });
function answer(sql, args) {
  if (/^\s*INSERT INTO stock_balance/.test(sql)) {
    const row = { entity_id: args[0], item_id: args[1], location: args[2], lot: args[3] || '', qty: 0, value: 0, avg_cost: 0, unit: null, last_at: null, moves: 0 };
    if (!BAL.some((b) => keyOf(b) === keyOf(row))) BAL.push(row);
    return { rows: [] };
  }
  if (/^\s*INSERT INTO stock_movement/.test(sql)) {
    const [entity_id, item_id, location, qty, rate, value_delta, unit, reason, ref, line_ref, lot, , at] = args;
    const row = { movement_id: 'mv-' + (MOVES.length + 1), entity_id, item_id, location, qty: Number(qty), rate, value_delta, unit, reason, ref, line_ref, lot, at };
    MOVES.push(row);
    return { rows: [{ movement_id: row.movement_id, at }] };
  }
  if (/^\s*UPDATE stock_balance/.test(sql)) {
    const [entity_id, item_id, location, qty, value, avg_cost, at, , , lot] = args;
    const held = BAL.find((b) => keyOf(b) === keyOf({ entity_id, item_id, location, lot }));
    Object.assign(held, { qty: Number(qty), value: Number(value), avg_cost: Number(avg_cost), last_at: at, moves: held.moves + 1 });
    return { rows: [] };
  }
  if (/FROM stock_balance/.test(sql)) return { rows: BAL.filter((b) => keyOf(b) === args.join('|')) };
  if (/FROM stock_movement[\s\S]*at < \$2/.test(sql)) return { rows: MOVES.filter((m) => m.entity_id === args[0] && String(m.at) < String(args[1])).sort(byTime) }; /* asAt */
  if (/FROM stock_movement/.test(sql)) return { rows: MOVES.filter((m) => m.entity_id === args[0] && m.item_id === args[1] && m.location === args[2]).sort(byTime) }; /* movementsOf */
  return { rows: [] }; /* any other read (a policy the store asks about): nothing kept */
}

const day = (n) => new Date(Date.UTC(2026, 11, n, 10, 0, 0)).toISOString();
const SHOP = '11111111-1111-1111-1111-111111111111';
const WIDGET = '77777777-7777-7777-7777-777777777777';
const move = (shop, item, reason, qty, rate, n) => store.post(shop, Object.assign({ item_id: item, reason, qty, ref: 'R8-' + n, line_ref: '1', at: day(n) }, rate == null ? {} : { rate }), withEntity);

it('a sale and a return: the stored balance, the rebuild and the shelf as at (closing stock) all say the hand figure, 17 worth 81.60', async () => {
  await move(SHOP, WIDGET, 'purchase', 10, 4, 1); /* 10 worth 40.00 */
  await move(SHOP, WIDGET, 'purchase', 10, 5, 2); /* 20 worth 90.00, average 4.50 */
  await move(SHOP, WIDGET, 'sale', 5, null, 3); /* 15 worth 67.50 */
  const back = await move(SHOP, WIDGET, 'sale_return', 1, null, 4);
  assert.deepStrictEqual([back.balance.qty, back.balance.value, back.balance.avg_cost], [16, 72, 4.5], 'the return comes back at the average: 67.50 + 4.50');
  assert.strictEqual(MOVES.find((m) => m.ref === 'R8-4').rate, null, 'the log keeps a return\'s missing rate as NULL: what the replay must read as missing');
  await move(SHOP, WIDGET, 'purchase', 4, 6, 5); /* 20 worth 96.00, average 4.80 */
  await move(SHOP, WIDGET, 'sale', 3, null, 6); /* 17 worth 81.60 */
  const HAND = [17, 81.6, 4.8];
  const stored = await store.balanceOf(SHOP, WIDGET, withEntity);
  assert.deepStrictEqual([stored.qty, stored.value, stored.avg_cost], HAND, 'the stored balance (live)');
  const rebuilt = await store.rebuild(SHOP, WIDGET, withEntity);
  assert.strictEqual(rebuilt.agrees, true, 'stored ' + JSON.stringify(rebuilt.stored) + ' vs replayed ' + JSON.stringify(rebuilt.replayed));
  assert.deepStrictEqual([rebuilt.replayed.qty, rebuilt.replayed.value, rebuilt.replayed.avg_cost], HAND, 'the replay of the log');
  const shelf = await store.asAt(SHOP, withEntity, day(30));
  assert.deepStrictEqual([shelf.value, shelf.movements, shelf.unreadable, shelf.uncosted, shelf.below_zero], [81.6, 6, [], [], []], 'closing stock is valued from this read (77.76 before the fix)');
  assert.strictEqual((await store.asAt(SHOP, withEntity, day(5))).value, 72, 'as at the day after the return: 16 worth 72.00 (67.50 before the fix)');
});

it('a receipt kept with no cost (rate NULL in the log) makes the shelf unreadable by name, never a value of 0; the door refuses a null cost today', async () => {
  const OTHER = '99999999-9999-9999-9999-999999999999', OLD = '88888888-8888-8888-8888-888888888888';
  await move(OTHER, OLD, 'purchase', 6, 5, 1);
  MOVES.push({ movement_id: 'mv-kept', entity_id: OTHER, item_id: OLD, location: 'default', qty: 10, rate: null, value_delta: null, unit: null, reason: 'purchase', ref: 'OLD-2', line_ref: '1', lot: null, at: day(2) });
  const shelf = await store.asAt(OTHER, withEntity, day(30));
  assert.deepStrictEqual(shelf.unreadable, [OLD], 'the item is named, so closing stock is refused in words (books-stock-value STOCK_UNREADABLE)');
  const refused = await store.post(OTHER, { item_id: OLD, reason: 'purchase', qty: 1, rate: null, ref: 'OLD-3', line_ref: '1', at: day(3) }, withEntity);
  assert.strictEqual(refused.ok, false, 'a null cost was accepted');
  assert.ok(/cost price/.test(refused.why), refused.why);
  assert.strictEqual(MOVES.some((m) => m.ref === 'OLD-3'), false, 'a refused movement reached the log');
});

(async () => {
  for (const run of pending) await run();
  console.log('\n  ' + checks + ' checks');
  console.log('  ' + checks + ' passed');
})().catch((e) => {
  console.error('  FAIL ' + (e && e.stack ? e.stack : e));
  process.exitCode = 1;
});
