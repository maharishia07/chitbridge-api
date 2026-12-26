// @stage tested
// @stage-note [CB ACCOUNTS] What you owe, bill by bill: oldest due first, what the bank would hold after each, and the four due-day tiles.
'use strict';
/**
 * lib/pay-list-read.js — what GET /dues?list=1 adds for the Payables page (`pay_list`). Reads only.
 *
 * OWNS      shape(x) → { bank_minor, overdraft_words, cheques_counted, total_minor, tiles, rows, held } (pure) · read(db, entity, settings, asOf) (the reads, then shape)
 * CALLED BY routes/books.js duesRoute, only for a seat that may see what the shop owes
 * FLOW      books-cashflow.read (today's money, the Cash view's own opening) + the open supplier bills through books-cashflow.datedSide('out') → rows in due order → tiles
 * CARD      16-finance/collections
 * OWNER     cb-finance
 * RISK      money
 * ⚠️ NO SECOND CALCULATION: which bills are owed, their open amount (net of credits and of cheques already written) and their due day are datedSide's; the bank figure is the Cash
 *    view's opening. A written cheque not yet paid is a row of its own, first, so `after_minor` takes it off; tiles and total are over bills only.
 *    A bill in dispute is named in `held` and counted in no tile and no running figure.
 */
const cashflow = require('./books-cashflow');
const moneyOps = require('./books-money-ops');
const engines = require('./books-engines');
const store = require('./books-store');
const { daysBetween } = require('./books-cashflow-days');

const TILES = ['late', 'week', 'month', 'later'];
const WEEK = 7;
const MONTH = 30;

/** which tile a bill's due day falls in; a bill with no due day is owed now */
function tileOf(dueDate, asOf) {
  if (!dueDate) return 'week';
  if (dueDate < asOf) return 'late';
  const days = daysBetween(asOf, dueDate);
  return days <= WEEK ? 'week' : days <= MONTH ? 'month' : 'later';
}

const byDueDay = (first, second) =>
  String(first.due_date || first.date).localeCompare(String(second.due_date || second.date)) || String(first.ref).localeCompare(String(second.ref));

/** a cheque already written is money gone, though the bank has not paid it yet (datedSide has taken it off the bills it covers) */
const chequeSaid = (x) => (cheque) => ({
  kind: 'cheque',
  ref: 'pay:' + cheque.payment_id,
  party_id: cheque.party_id,
  name: x.nameOf(cheque.party_id),
  cheque_no: cheque.cheque_no || null,
  due_date: cheque.date || null,
  amount_minor: cheque.amount_minor,
  tile: null
});

/** x: { asOf, currency, bank_minor, overdraft_words, bills (datedSide's dated rows), cheques (its cheques, default none), disputed (its disputed_bills), billNos, nameOf(party_id) } */
function shape(x) {
  const { asOf, currency } = x;
  const bills = x.bills.slice().sort(byDueDay);
  const said = (bill) => ({
    kind: 'bill',
    ref: bill.ref,
    party_id: bill.party_id,
    name: x.nameOf(bill.party_id),
    bill_no: x.billNos[String(bill.ref)] || null,
    due_date: bill.due_date || null,
    amount_minor: bill.amount_minor
  });
  const owed = bills.map((bill) => Object.assign(said(bill), { tile: tileOf(bill.due_date, asOf) }));
  const written = (x.cheques || []).slice().sort(byDueDay).map(chequeSaid(x));
  const rows = written.concat(owed).map((row, index, all) => {
    const spent = moneyOps.sumMinor(all.slice(0, index + 1), currency, (item) => item.amount_minor);
    return Object.assign(row, { after_minor: moneyOps.diffMinor(x.bank_minor, spent, currency) });
  });
  const tiles = {};
  TILES.forEach((key) => {
    const here = rows.filter((row) => row.tile === key);
    tiles[key] = { count: here.length, minor: moneyOps.sumMinor(here, currency, (row) => row.amount_minor) };
  });
  return {
    bank_minor: x.bank_minor,
    overdraft_words: x.overdraft_words || null,
    cheques_counted: true,
    total_minor: moneyOps.sumMinor(owed, currency, (row) => row.amount_minor),
    tiles,
    rows,
    held: x.disputed.map(said)
  };
}

/** the shop's open supplier bills as at the day → datedSide('out')'s answer */
async function openBills(db, entity, settings, asOf, currency) {
  const chart = await store.accounts(db, entity);
  const creditors = chart.find((item) => item.role === 'creditors');
  if (!creditors) return { items: [], side: { dated: [], cheques: [], uncounted: { disputed_bills: [] } } };
  const items = (await require('./books-side-items').read(db, entity, settings, asOf, creditors.account_id, false)).map(engines.itemOf);
  const cheques = await require('./books-payables').chequesHeld(db, entity);
  const creditDaysOf = await require('./finance-terms').creditDaysResolver(db, entity, 'supplier');
  return { items, side: cashflow.datedSide('out', items, cheques, [], { currency, asOf, creditDaysOf }) };
}

/** the route's one call, inside the caller's handle */
async function read(db, entity, settings, asOf) {
  const cash = await cashflow.read(db, entity, settings, { asOf, days: MONTH });
  const { items, side } = await openBills(db, entity, settings, asOf, cash.currency);
  const billNos = await require('./books-bill-ref').shownRefs(db, entity, items);
  const names = new Map((await store.parties(db, entity)).map((party) => [String(party.party_id), party]));
  const nameOf = (id) => {
    const party = names.get(String(id));
    return (party && (party.nickname || party.name)) || '';
  };
  return shape({
    asOf,
    currency: cash.currency,
    bank_minor: cash.opening_minor,
    overdraft_words: cash.overdraft_words,
    bills: side.dated,
    cheques: side.cheques,
    disputed: side.uncounted.disputed_bills,
    billNos,
    nameOf
  });
}

module.exports = { TILES, tileOf, shape, read };
