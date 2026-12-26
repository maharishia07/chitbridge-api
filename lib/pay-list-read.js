// @stage tested
// @stage-note [CB ACCOUNTS] What you owe, bill by bill: oldest due first, what the bank would hold after each, and the four due-day tiles.
'use strict';
/**
 * lib/pay-list-read.js — what GET /dues?list=1 adds for the Payables page (`pay_list`). Reads only.
 *
 * OWNS      shape(x) → { money_minor, bank_minor, drawer_minor, overdraft_words, cheques_counted, total_minor, tiles, rows, rows_total, limit, more, next, held } (pure; rows one page) · read(db, entity, settings, asOf, query)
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
const PageLimit = require('./page-limit');
const bounds = require('./bounds');
const engines = require('./books-engines');
const store = require('./books-store');
const { daysBetween } = require('./books-cashflow-days');

const TILES = ['late', 'week', 'month', 'later'];
const PAGE_DEFAULT = 100;
const PAGE_MAX = 200; /* the Dues page's own page bounds */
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

/** the running figure carried down the rows: what money is left after each, one pass */
function withMoneyAfter(rows, money_minor, currency) {
  let spent = 0;
  return rows.map((row) => {
    spent = moneyOps.addMinor(spent, row.amount_minor, currency);
    return Object.assign(row, { after_minor: moneyOps.diffMinor(money_minor, spent, currency) });
  });
}

/** count and money of each due-day tile, over every row, one pass */
function tilesOf(rows, currency) {
  const tiles = Object.fromEntries(TILES.map((key) => [key, { count: 0, minor: 0 }]));
  rows.forEach((row) => {
    const tile = row.tile && tiles[row.tile];
    if (!tile) return;
    tile.count += 1;
    tile.minor = moneyOps.addMinor(tile.minor, row.amount_minor, currency);
  });
  return tiles;
}

/** one page of the rows: ?pay_limit= and ?pay_after= (the offset the last answer's `next` named) */
function pageOfRows(rows, query) {
  const asked = query || {};
  const pg = PageLimit.firstPageOf({ limit: asked.pay_limit }, PAGE_DEFAULT, PAGE_MAX);
  const start = bounds.offsetNumber(asked.pay_after); /* the route's schema refuses anything but a whole number of 0 or more; a direct call never slices from the end */
  const cut = PageLimit.peek(rows.slice(start, start + pg.limit + 1), pg.limit, () => String(start + pg.limit));
  return { rows: cut.rows, rows_total: rows.length, limit: pg.limit, more: cut.more, next: cut.next };
}

/** x: { asOf, currency, money_minor (bank and drawer), bank_minor, drawer_minor, overdraft_words, bills (datedSide's dated rows), cheques (its cheques, default none), held (books-payables.heldRows), billNos, nameOf(party_id), query } */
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
  const rows = withMoneyAfter(written.concat(owed), x.money_minor, currency);
  return Object.assign(
    {
      money_minor: x.money_minor,
      bank_minor: x.bank_minor,
      drawer_minor: x.drawer_minor,
      overdraft_words: x.overdraft_words || null,
      cheques_counted: true,
      total_minor: owed.reduce((sum, row) => moneyOps.addMinor(sum, row.amount_minor, currency), 0),
      tiles: tilesOf(rows, currency),
      held: x.held.map(said)
    },
    pageOfRows(rows, x.query)
  );
}

/** the shop's open supplier bills as at the day → datedSide('out')'s answer */
async function openBills(db, entity, settings, asOf, currency) {
  const chart = await store.accounts(db, entity);
  const creditors = chart.find((item) => item.role === 'creditors');
  if (!creditors) return { items: [], side: { dated: [], cheques: [], uncounted: {} } };
  const items = (await require('./books-side-items').read(db, entity, settings, asOf, creditors.account_id, false)).map(engines.itemOf);
  const cheques = await require('./books-payables').chequesHeld(db, entity);
  const creditDaysOf = await require('./finance-terms').creditDaysResolver(db, entity, 'supplier');
  return { items, side: cashflow.datedSide('out', items, cheques, [], { currency, asOf, creditDaysOf }) };
}

/** the route's one call, inside the caller's handle */
async function read(db, entity, settings, asOf, query) {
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
    money_minor: cash.opening_minor,
    bank_minor: cash.bank_minor,
    drawer_minor: cash.drawer_minor,
    query,
    overdraft_words: cash.overdraft_words,
    bills: side.dated,
    cheques: side.cheques,
    held: require('./books-payables').heldRows(side.uncounted),
    billNos,
    nameOf
  });
}

module.exports = { TILES, tileOf, shape, read };
