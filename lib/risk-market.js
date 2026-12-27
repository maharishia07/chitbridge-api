// @stage tested
// CARD  21-compliance-attestation-and-trade/README
/**
 * lib/risk-market.js — Risk & Compliance, Market: items that now cost more to buy while the selling price has not caught up, and what that earns less a month.
 * OWNS      marketOf (the rules, pure): which two purchases are compared, the earlier selling price, what is still missing, what is left out and why.
 * CALLED BY the market read of the risk page (lib/risk-market-read, to follow).
 * FLOW      purchase rates and sales of the shop ──▶ marketOf ──▶ the items whose cost rose, and what is left out and why
 * OWNER     cb-compliance
 * RISK      money
 * RULES     paid = the last DIFFERENT purchase rate before today's, within 180 days; rises only; same unit, same tax basis, the shop's currency. Earlier selling price = what a customer was
 *           really billed, without tax, just before the cost rose; none = "not known", listed apart. Less a month = (cost rise - selling price rise since) x sold in the last 30 days.
 *           All amounts are minor units without tax; every multiplication and subtraction is the money engine's.
 */
'use strict';
const Money = require('./money');
<<<<<<< HEAD
const { diffMinor, signMinor } = require('./books-money-ops');
||||||| parent of 2b90cadaa (Money zero tests go through the helper; the credit calendar holds the rows it is handed under its own name)
const { diffMinor } = require('./books-money-ops');
=======
const { diffMinor, signMinor } = require('./books-money-ops');
const priced = (minor) => signMinor(minor, { blank: 'zero' }) > 0; /* blank zero: a line with no price is no price */
>>>>>>> 2b90cadaa (Money zero tests go through the helper; the credit calendar holds the rows it is handed under its own name)
const { oneTotal } = require('./books-dues-late'); /* the one total of rows' money: none when a second currency is among them */

const WINDOW_DAYS = 180;
const SHOWN = 10;

/** 'YYYY-MM-DD' that many days before another */
const daysBefore = (day, days) => require('./books-engines').addDays(day, -days); /* the one day arithmetic */

/** two purchases whose rates may be set side by side */
const alike = (one, other) => one.unit === other.unit && one.basis === other.basis && one.currency === other.currency;

/**
 * pairOf(purchases, currency, today) → { paid, now, rose_on } | { apart: 'not_compared' } | null (nothing rose)
 * purchases: [{ on, rate_minor, unit, basis: 'landed'|'net'|null, currency, supplier }], already without voided and returned ones; rate zero is no price.
 */
function pairOf(purchases, currency, today) {
<<<<<<< HEAD
  const bought = purchases.filter((one) => signMinor(one.rate_minor, { blank: 'zero' }) === 1) /* a purchase with no rate is left out */
    .sort((first, second) => (first.on < second.on ? -1 : first.on > second.on ? 1 : 0));
||||||| parent of 2b90cadaa (Money zero tests go through the helper; the credit calendar holds the rows it is handed under its own name)
  const bought = purchases.filter((one) => one.rate_minor > 0).sort((first, second) => (first.on < second.on ? -1 : first.on > second.on ? 1 : 0));
=======
  const bought = purchases.filter((one) => priced(one.rate_minor)).sort((first, second) => (first.on < second.on ? -1 : first.on > second.on ? 1 : 0));
>>>>>>> 2b90cadaa (Money zero tests go through the helper; the credit calendar holds the rows it is handed under its own name)
  const now = bought[bought.length - 1];
  if (!now) return null;
  if (!now.basis || now.currency !== currency) return { apart: 'not_compared' };
  const since = daysBefore(today, WINDOW_DAYS);
  let roseOn = now.on;
  for (let at = bought.length - 2; at >= 0 && bought[at].on >= since; at--) {
    const earlier = bought[at];
    if (!alike(earlier, now)) continue; /* another unit, basis or currency: it says nothing about this price */
    if (earlier.rate_minor === now.rate_minor) { roseOn = earlier.on; continue; }
    return earlier.rate_minor < now.rate_minor ? { paid: earlier, now: now, rose_on: roseOn } : null;
  }
  return null;
}

/** what a customer was billed for one unit just before a day: the latest billed line dated before it, or null */
function billedBefore(billed, day, unit) {
  let found = null;
  (billed || []).forEach((line) => {
<<<<<<< HEAD
    if (line.on < day && line.unit === unit && signMinor(line.net_minor, { blank: 'zero' }) === 1 /* a line with no amount sold nothing */ && (!found || line.on >= found.on)) found = line;
||||||| parent of 2b90cadaa (Money zero tests go through the helper; the credit calendar holds the rows it is handed under its own name)
    if (line.on < day && line.unit === unit && line.net_minor > 0 && (!found || line.on >= found.on)) found = line;
=======
    if (line.on < day && line.unit === unit && priced(line.net_minor) && (!found || line.on >= found.on)) found = line;
>>>>>>> 2b90cadaa (Money zero tests go through the helper; the credit calendar holds the rows it is handed under its own name)
  });
  return found ? found.net_minor : null;
}

/** one item judged: { row } in the list, { apart, row? } left out with its reason, or null (nothing to say) */
function itemOf(item, currency, today) {
  const pair = pairOf(item.purchases || [], currency, today);
  if (!pair) return null;
  if (pair.apart) return { apart: pair.apart };
<<<<<<< HEAD
  if (signMinor(item.sell_minor, { blank: 'zero' }) !== 1) /* no price is said as no price */ return { apart: 'no_price' };
||||||| parent of 2b90cadaa (Money zero tests go through the helper; the credit calendar holds the rows it is handed under its own name)
  if (!(item.sell_minor > 0)) return { apart: 'no_price' };
=======
  if (!priced(item.sell_minor)) return { apart: 'no_price' };
>>>>>>> 2b90cadaa (Money zero tests go through the helper; the credit calendar holds the rows it is handed under its own name)
  if (!(item.sold_a_month > 0)) return { apart: 'no_sales' };
  const row = {
    item_id: item.item_id, name: item.name, unit: pair.now.unit,
    paid_minor: pair.paid.rate_minor, paid_on: pair.paid.on, pay_now_minor: pair.now.rate_minor, pay_now_on: pair.now.on,
    supplier_before: pair.paid.supplier || null, supplier_now: pair.now.supplier || null,
    sell_minor: item.sell_minor, sold_a_month: item.sold_a_month
  };
  const before = billedBefore(item.billed, pair.rose_on, pair.now.unit);
  if (before === null) return { apart: 'earlier_price_unknown', row: row };
  const leftBefore = diffMinor(before, pair.paid.rate_minor, currency);
  const leftNow = diffMinor(item.sell_minor, pair.now.rate_minor, currency);
  const missing = diffMinor(leftBefore, leftNow, currency); /* the cost rise less the selling price rise since */
  if (missing <= 0) return null;
  const less = Money.timesMoney(Money.makeMinor(missing, currency), item.sold_a_month).amount_minor;
  return { row: Object.assign(row, { sell_before_minor: before, left_before_minor: leftBefore, left_now_minor: leftNow, less_a_month_minor: less }) };
}

/**
 * marketOf({ items, currency, today }) → { state: 'ok'|'none', currency, less_a_month_minor, items_count, items, more, apart }
 * items: [{ item_id, name, purchases, billed: [{ on, net_minor, unit }], sell_minor, sold_a_month }]
 */
function marketOf({ items, currency, today }) {
  const listed = [];
  const apart = { earlier_price_unknown: [], not_compared: 0, no_sales: 0, no_price: 0 };
  (items || []).forEach((item) => {
    const judged = itemOf(item, currency, today);
    if (!judged) return;
    if (!judged.apart) listed.push(judged.row);
    else if (judged.row) apart[judged.apart].push(judged.row);
    else apart[judged.apart] += 1;
  });
  listed.sort((first, second) => second.less_a_month_minor - first.less_a_month_minor || String(first.name).localeCompare(String(second.name)));
  return {
    state: listed.length ? 'ok' : 'none',
    currency: currency,
    less_a_month_minor: oneTotal(listed, (row) => row.less_a_month_minor, currency),
    items_count: listed.length,
    items: listed.slice(0, SHOWN),
    more: Math.max(0, listed.length - SHOWN),
    apart: apart
  };
}

module.exports = { marketOf, pairOf, billedBefore, WINDOW_DAYS, SHOWN };
