/**
 * work-unbilled.js — the unbilled-orders sum of the worklist (a part of work-rows.js, split out to keep its size row)
 * OWNER     cb-orders (the worklist) with cb-finance (what Finance shows beside what is owed)
 * RISK      money (a figure shown beside what is owed; a wrong sum misleads)
 * OWNS      the value an order is picked at (pickValue) · the ONE "not billed" test (unbilledItems) · the sum per currency (sumUnbilled) · the cost-blind partial rule (blindSum)
 * CALLED BY lib/work-rows.js (unbilledOf · unbilledByParty · the row total_minor)
 * FLOW      open orders in ──▶ marks read once (open-orders MARKS_SQL) ──▶ unbilledItems ──▶ sumUnbilled ──▶ (a blind reader: blindSum)
 * CARD      02-tasks-orders-and-workflow/everyones-work
 */
'use strict';
const { readBatch, withEntity } = require('../db');
const gate = require('./order-bill-gate');
const { lineTotalOf } = require('./line-total');
const minorFactor = (currency) => Math.pow(10, require('./money').decimals(currency));
const moneyOps = require('./books-money-ops');
const openOrders = require('./open-orders');

const pickValue = (r) => [r.value, r.alt_value].find((item) => item != null && Number(item) > 0);

/**
 * RAIL-146b/146e · a blind reader's unbilled figure for some orders: the sum stands only when EVERY order in it is the reader's sale (`sides` is workSides over the same orders);
 * else the money is null and cost_hidden:true (never a plausible wrong sum). The Home figure and each party on the Parties list ask this same rule.
 */
function blindSum(left, sides, minorOf) {
  const sums = sumUnbilled(left, minorOf);
  if (left.every((x) => sides.get(String(x.r.chit_id)) === 'sell')) return sums;
  return { n: sums.n, minor: null, currency: sums.currency, cost_hidden: true };
}

/** the open orders in that no bill names yet — the ONE "not billed" test (open-orders' MARKS_SQL), one batched read */
async function unbilledItems(ctx, items) {
  const open = items.filter((x) => x.tab === 'orders_in');
  if (!open.length) return [];
  const ids = open.map((x) => String(x.r.chit_id));
  const [marks, parties] = await readBatch(ctx.entity, ctx.actor, [{ text: openOrders.MARKS_SQL, params: [ctx.entity, ids] }, { text: gate.PARTIES_SQL, params: [ctx.entity, ids] }]);
  const billed = openOrders.marksFrom(marks.rows).billed;
  return notClosed(ctx, open, gate.closedFrom(parties && parties.rows, ctx.entity), billed);
}

/** ORD-107: an open order not yet billed stays; a closed one stays only while something delivered is unbilled, at the value of that rest (not of the whole order) */
async function notClosed(ctx, open, closed, billed) {
  const left = closed.size ? await withEntity(ctx.entity, (db) => gate.closedLeft(db, ctx.entity, closed)) : new Map();
  return open.flatMap((x) => {
    const id = String(x.r.chit_id);
    if (!closed.has(id)) return billed.has(id) ? [] : [x];
    const rest = left.get(id) || [];
    return rest.length ? [Object.assign({}, x, { r: Object.assign({}, x.r, { value: valueOfRest(rest, x.r.currency), alt_value: null }) })] : [];
  });
}

/** what the delivered, unbilled lines come to at the order's own rates (the one line total); null (counted, unpriced) when a rate or the currency is not held */
function valueOfRest(lines, currency) {
  if (!currency || lines.some((line) => line.rate == null)) return null;
  const minor = minorFactor(currency);
  let total = 0;
  for (const line of lines) total += Math.round(lineTotalOf({ quantity: line.remaining, price: line.rate }, currency) * minor);
  return total / minor;
}

/**
 * { n, minor, currency, by_currency, no_currency, unpriced, not_comparable } of some unbilled orders (CRM-D7): the ONE sum, over books-money-ops totalsByCurrency (which delegates to lib/money summarise; integer minor units in, integers out). not_comparable { count, rows[{ id, reason }] } lists the orders left out (no currency, or a figure that is not whole) so the owner can open them.
 * by_currency [{ currency, minor, n }] is one bucket per currency, biggest first (DISPLAY order only, never a comparison of unlike units); money is never added across two.
 * minor/currency keep the old single-figure shape: the bucket's own when there is exactly one; minor null, currency null when two or more. An order with NO currency is counted in n
 * and in no_currency, its money left OUT (never given the reader's currency; this CHANGES the old answer, which called [INR, none] two currencies). An order with a currency but no
 * value is counted in unpriced and adds nothing (never a wrong 0): a party with orders but no priced one answers minor null (count alone).
 */
function sumUnbilled(left, minorOf) {
  const sum = moneyOps.totalsByCurrency(left, (x) => minorOf(pickValue(x.r), x.r.currency || null), (x) => x.r.currency || null, (x) => x.r.chit_id); /* 9zz25: the books-door wrapper over money.summarise */
  const single = sum.by_currency.length === 1 ? sum.by_currency[0] : null;
  const minor = single ? single.minor : sum.by_currency.length || left.length ? null : 0;
  return { n: left.length, minor, currency: single ? single.currency : null, by_currency: sum.by_currency, no_currency: sum.no_currency, unpriced: sum.unpriced, not_comparable: sum.not_comparable };
}

module.exports = { pickValue, sumUnbilled, blindSum, unbilledItems };
