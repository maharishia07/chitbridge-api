'use strict';
/**
 * lib/books-todo-late-dues.js — the To do row "customers are late paying" (kind customers_late), first on the list.
 * OWNER     cb-reports (the Home card's twin), with cb-accounting (the To do list)
 * RISK      money (words only: no figure is worked out here)
 * OWNS      lateRead(handle, entity, req, shopDay) · addCustomersLate(addRow, late, shopDay, currency)
 * CALLED BY lib/books-needs.js todoRowsFor (the one place the seat's arguments are made) → lib/books-todo.js todo (the row's place in the list)
 * FLOW      books-dues lateOfCustomers (the Dues page's own needs.customer, the same read) → one row: who is late with how much, since when; items carry the party's figures
 * CARD      16-finance/books-todo
 * FW2-03 (walk 19 Dec): Home and To do never said A$1,100.00 of what the customer owes is 40 days late, though Dues, Receivables, Finance and CRM did. The amount is the Dues
 * page's needs.customer.overdue_minor and each party's own needs.overdue_minor; this file adds nothing up and only words them (lib/money-words, the one way the api writes an amount).
 * The row carries `due` (the party's oldest due day, already past), so books-todo-order puts it first with the other late rows.
 */
const Dues = require('./books-dues');
const { moneyWords } = require('./money-words');

const SHOWN = 20;
const MS_PER_DAY = 86400000;

/** whole days from one day to a later one (never negative): a count of days, not money */
const daysSince = (from, to) => Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / MS_PER_DAY));

/** what is read for the row: the Dues page's own late figure and the late customers behind it, or null when nothing is late or the read failed (said in the log) */
async function lateRead(handle, entity, req, shopDay, books) {
  const asked = Object.create(req);
  asked.books = books; /* the Dues read takes the shop's books setting from the request, as the route's middleware sets it */
  const late = await Dues.lateOfCustomers(handle, entity, asked, shopDay, require('./books-daybook').partyNames).catch((failure) => {
    require('./logger').fellBack('to do: the late-dues read failed, the list shows no late row', failure, 'warn');
    return null;
  });
  return late && late.rows.length ? late : null; /* the rows are the customers with something late: none is no row */
}

/** one late customer as the row lists it: who, how much of what they owe is late, since which due day */
function lateItem(row, shopDay, currency) {
  return {
    party_id: row.party_id,
    name: row.name || null,
    overdue_minor: Number(row.needs.overdue_minor),
    balance_minor: Number(row.balance_minor),
    currency,
    due: row.oldest_due,
    days_late: daysSince(row.oldest_due, shopDay)
  };
}

/** FW24-D08: the whole of what they owe is said once, never "A$44.00 of the A$44.00" */
function oneLate(one, currency) {
  const who = one.name || 'A customer',
    late = moneyWords(one.overdue_minor, currency);
  if (one.overdue_minor === one.balance_minor) return who + ' owes ' + late + ', ' + one.days_late + ' days late';
  return who + ' is ' + one.days_late + ' days late with ' + late + ' of the ' + moneyWords(one.balance_minor, currency) + ' owed';
}

/** the sentence: the one customer, or the count and the biggest */
function wordsOf(late, items, currency) {
  const total = moneyWords(late.needs.overdue_minor, currency),
    first = items[0];
  if (items.length === 1) return oneLate(first, currency) + '. Ask for it.';
  return late.rows.length + ' customers are late with ' + total + ' in all, the biggest ' + (first.name || 'one of them') + ' with ' + moneyWords(first.overdue_minor, currency) + '. Ask for it.';
}

/** the To do row: the customers' late money in the Dues page's own words; nothing when nothing is late */
function addCustomersLate(addRow, late, shopDay, currency) {
  if (!late) return;
  const items = late.rows.slice(0, SHOWN).map((row) => lateItem(row, shopDay, currency));
  if (!items.length) return;
  addRow('customers_late', late.rows.length, wordsOf(late, items, currency), { label: 'Receivables', screen: 'dues', call: 'GET /api/books/dues?side=customer' }, items, Object.assign({ amount_minor: Number(late.needs.overdue_minor), currency }, late.rows.length > items.length && { more_customers: late.rows.length - items.length })); /* the row's own figure: sales side, so every seat reads it */
}

module.exports = { lateRead, addCustomersLate, wordsOf };
