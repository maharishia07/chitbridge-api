/**
 * lib/books-cashflow-series.js — the cash view's series steps (split out of lib/books-cashflow.js project(), no behaviour change): the day items of each side, the running balance with its first short day, the uncounted block.
 * OWNER     cb-finance
 * RISK      money
 * OWNS      dayRows(today, tEnd, currency) → { byDay, record } · dueItems(nameOf, inSide, outSide) → the series items (due_in · due_out · cheque_in · cheque_out) · runBalance(byDay, span, opening_minor, wordsOf) → { series, balance, in_minor, out_minor, shortfall, lowest } · uncountedOf(inSide, outSide, currency, money) → the uncounted block
 * CALLED BY books-cashflow.project
 * FLOW      datedSide ×2 (dated bills, held cheques) → dueItems → record into byDay → runBalance → series + the first day below zero
 * CARD      16-finance/cash-position-and-cash-flow
 */
'use strict';
const { dayOf } = require('./books-cashflow-days');
const moneyOps = require('./books-money-ops'); /* the engine's value-type operators: no sum of money is written here */

/** the days of the window, one empty row each (today first), and the recorder that files an item under its day: its figure counts on the in side for kind *_in, else out */
function dayRows(today, tEnd, currency) {
  const byDay = Object.create(null);
  for (let d = today; d <= tEnd; d++) byDay[dayOf(d)] = { date: dayOf(d), in_minor: 0, out_minor: 0, balance_minor: 0, items: [] };
  const record = (item) => {
    const row = byDay[item.date];
    if (!row) return;
    row.items.push(item);
    if (/_in$/.test(item.kind)) row.in_minor = moneyOps.addMinor(row.in_minor, item.amount_minor, currency);
    else row.out_minor = moneyOps.addMinor(row.out_minor, item.amount_minor, currency);
  };
  return { byDay, record };
}

/** the series items of the two sides, in the order the screen has always had them: dated dues in, dated dues out, cheques in, cheques out; nameOf(party_id) is the caller's name reader */
function dueItems(nameOf, inSide, outSide) {
  const due = (kind, promisedOf) => (item) => ({ kind, ref: item.ref, party_id: item.party_id, name: nameOf(item.party_id), amount_minor: item.amount_minor, date: item.date, due_date: item.due_date, promised: promisedOf(item), overdue: item.overdue, cheque_no: null });
  const cheque = (kind) => (item) => ({ kind, ref: 'pay:' + item.payment_id, party_id: item.party_id, name: nameOf(item.party_id), amount_minor: item.amount_minor, date: item.date, due_date: item.cheque_date, promised: false, overdue: false, cheque_no: item.cheque_no });
  return [...inSide.dated.map(due('due_in', (item) => item.promised)), ...outSide.dated.map(due('due_out', () => false)), ...inSide.cheques.map(cheque('cheque_in')), ...outSide.cheques.map(cheque('cheque_out'))];
}

/** the largest amount first (a comparator that does no arithmetic on money: it only orders) */
const largestFirst = (currency) => (first, second) => moneyOps.signMinor(moneyOps.diffMinor(second.amount_minor, first.amount_minor, currency));

/**
 * the running balance over the days, and the FIRST day it goes below zero. `lowest` is a DAY's closing figure (R75: the header named the opening, before today's receipts, as "Lowest … on <today>"
 * while today's row showed more) — it always agrees with one row of the series. span: { today, tEnd, asOf, currency }; wordsOf(shortfall) → the shortfall's words.
 */
function runBalance(byDay, span, opening_minor, wordsOf) {
  const series = [];
  let balance = opening_minor, in_minor = 0, out_minor = 0, shortfall = null, lowest = { date: span.asOf, balance_minor: Infinity }, haveLowest = false;
  for (let d = span.today; d <= span.tEnd; d++) {
    const row = byDay[dayOf(d)];
    row.items.sort(largestFirst(span.currency));
    balance = moneyOps.addMinor(balance, moneyOps.diffMinor(row.in_minor, row.out_minor, span.currency), span.currency);
    row.balance_minor = balance;
    in_minor = moneyOps.addMinor(in_minor, row.in_minor, span.currency);
    out_minor = moneyOps.addMinor(out_minor, row.out_minor, span.currency);
    if (!haveLowest || moneyOps.signMinor(moneyOps.diffMinor(balance, lowest.balance_minor, span.currency)) < 0) { lowest = { date: row.date, balance_minor: balance }; haveLowest = true; }
    if (balance < 0 && !shortfall) {
      const driver = row.items.filter((item) => !/_in$/.test(item.kind)).sort(largestFirst(span.currency))[0] || null;
      shortfall = { date: row.date, short_minor: -balance, balance_minor: balance, driver: driver ? { kind: driver.kind, ref: driver.ref, name: driver.name, amount_minor: driver.amount_minor } : null, words: '' };
      shortfall.words = wordsOf(shortfall);
    }
    series.push(row);
  }
  return { series, balance, in_minor, out_minor, shortfall, lowest };
}

/** what the view left out, named: the overdue receivables nobody promised, the held (disputed) bills of both sides; money(minor, currency) is the caller's words-for-an-amount */
function uncountedOf(inSide, outSide, currency, money) {
  const left = { overdue_in_minor: inSide.uncounted.overdue_minor, overdue_parties: inSide.uncounted.overdue_parties.size, disputed_in_minor: inSide.uncounted.disputed_minor, disputed_out_minor: outSide.uncounted.disputed_minor, words: '' };
  if (left.overdue_in_minor > 0) left.words = money(left.overdue_in_minor, currency) + ' late from ' + left.overdue_parties + (left.overdue_parties === 1 ? ' customer' : ' customers') + ' is not counted until it is promised or paid.';
  return left;
}

module.exports = { dayRows, dueItems, runBalance, uncountedOf };
