'use strict';
/**
 * lib/home-facts-finance.js — the Home Finance card: cheques in hand that want a step, and what customers owe and the shop owes in all.
 * FW2-03: the card leads with what is LATE of what customers owe (books-dues lateOfCustomers, the Dues page's own figure), then what they owe, then what the shop owes.
 * OWNS      financeCard (read in one transaction, then said in lines) · financeRead · chequeLines (no route, no state)
 * CALLED BY lib/home-facts.js (the `finance` card of GET /api/facts/:card), which passes its own small helpers as `helpers`
 * FLOW      financeRead (setting · terms · cheques · the two control accounts, ONE withEntity) -> chequeLines (due · next · in hand) -> { lines, figures, state }
 * CARD      28-platform-and-operations/home-facts
 * The SAME rows and the SAME engine read GET /api/books/cheques answers (books-store.cheques -> receivables.pdcReminders, the shop's switch from its stored terms).
 * A shop whose ledger is off, or not provisioned, gets no lines. Money is never formatted here: a line says `{money}` and carries { amount, currency }.
 */
const books = require('./books');
const booksStore = require('./books-store');
const booksDues = require('./books-dues');
const booksEngines = require('./books-engines');
const financeTerms = require('./finance-terms');
const shopClock = require('./shop-clock');
const { fromMinor } = require('./books-cashflow'); /* minor -> the pack's major unit (the one rounder); the page words the symbol */

/** the shop's money facts, read inside one transaction: { settings, rows, remind, shopDay, toCollect, toPay } (settings null/off = the ledger is off) */
async function financeRead(entity, helpers, req) {
  const facts = { settings: null, rows: [], remind: null, shopDay: null, toCollect: 0, toPay: 0, lateDues: 0, posted: false };
  /* the b298 probe failing is not a reason to lose the card: the switch reads as "never set" (on, 7 days) and the miss is logged */
  const migrated = await financeTerms.migrated().catch((failure) => {
    require('./logger').warn('facts/finance: terms probe failed, reminder read as unset', { err: failure && failure.message });
    return false;
  });
  await helpers.withEntity(entity, async (handle) => {
    facts.settings = await books.settingOf(handle, entity);
    if (!facts.settings || !facts.settings.enabled) return;
    facts.remind = financeTerms.pdcRemind(migrated ? await financeTerms.shopTerms(handle, entity) : {});
    facts.shopDay = shopClock.today(facts.settings);
    facts.rows = await booksStore.cheques(handle, entity, false, 200);
    facts.posted = await booksStore.hasPostings(handle, entity); /* E-F-03: books in use (postings) is not "not started" even with no cheque and no dues */
    await readOwed(handle, entity, facts, req);
  });
  return facts;
}

/** FW2-03: the customers' LATE money, the one figure the Dues page says (books-dues lateOfCustomers: needs.customer.overdue_minor); 0 when nothing is owed, no seat is asked, or the read failed (said in the log, never a guess) */
async function lateOfCustomers(handle, entity, req, settings, shopDay, toCollect) {
  if (!req || !(toCollect > 0)) return 0;
  const asked = Object.create(req);
  asked.books = settings; /* the Dues read takes the shop's books setting from the request, as the route's own middleware sets it */
  const late = await booksDues.lateOfCustomers(handle, entity, asked, shopDay).catch((failure) => require('./logger').fellBack('facts/finance: the late-dues read failed, the card shows no late line', failure, 'warn'));
  return (late && Number(late.needs.overdue_minor)) || 0;
}

/** FIN-274: what each side owes with money paid ahead apart, the Dues read's own two heads; no seat asked or the read failed = null, and the line says "net" as before */
async function standingApart(handle, entity, req, facts, control) {
  if (!req) return null;
  const asked = Object.create(req), currency = books.curOf(facts.settings), sides = ['debtors', 'creditors'];
  asked.books = facts.settings;
  const read = await booksDues.read(handle, entity, { req: asked, fin: false, pay: false, sides, asOf: facts.shopDay, partyNames: async () => new Map() }).catch((failure) => require('./logger').fellBack('facts/finance: the paid-ahead read failed, the card says net', failure, 'warn'));
  if (!read || !read.rows) return null;
  const net = booksDues.sideNets(booksDues.sideGroups(read.rows, currency), sides, currency);
  return { customer: booksDues.owedApart(control.to_collect_minor, net.customer, currency), supplier: booksDues.owedApart(control.to_pay_minor, net.supplier, currency) };
}

/** what customers owe, what is late of it, and what the shop owes, into the facts: the control accounts through books-dues.controlTotals (ONE-FIGURE RC10, the figure Collections and Payables total; E5: a credit balance read as what is owed), the late part the Dues page's own (FW2-03) */
async function readOwed(handle, entity, facts, req) {
  const control = await booksDues.controlTotals(handle, entity, books.curOf(facts.settings), facts.shopDay);
  facts.toCollect = control.to_collect_minor;
  facts.toPay = control.to_pay_minor;
  facts.apart = await standingApart(handle, entity, req, facts, control);
  facts.lateDues = await lateOfCustomers(handle, entity, req, facts.settings, facts.shopDay, facts.toCollect);
}

/** the cheques in hand as the reminder engine reads them: { dueList, late, next, held } */
function chequeStates(facts) {
  const list = facts.rows.filter((item) => item.direction === 'in');
  const pdcList =
    booksEngines.receivables().pdcReminders(
      list.map((item) => ({
        id: String(item.payment_id),
        amount: Number(item.amount_minor),
        cheque: { no: item.cheque_no || null, date: booksEngines.ymd(item.cheque_date), status: item.status || 'received' }
      })),
      facts.shopDay,
      { on: true, lead_days: facts.remind.lead_days }
    ) || [];
  const dueList = pdcList.filter((item) => item.state !== 'not_yet');
  return {
    dueList,
    late: dueList.filter((item) => item.state === 'overdue_for_deposit'),
    next: pdcList.filter((item) => item.state === 'not_yet').sort((first, second) => String(first.date).localeCompare(String(second.date)))[0] || null,
    held: list.filter((item) => (item.status || 'received') !== 'cleared' && (item.status || 'received') !== 'bounced')
  };
}

/** the cheque line: cheques to deposit (with the overdue ones said), else the next post-dated one, else how many are in hand */
function chequeLine(states, currency, helpers) {
  const { dueList, late, next, held } = states;
  if (dueList.length)
    return {
      text: helpers.plural(dueList.length, 'cheque') + ' to deposit · {money}' + (late.length ? ' · ' + late.length + ' overdue' : ''),
      value: dueList.length,
      tone: 'dn',
      money: { amount: fromMinor(dueList.reduce((total, item) => total + helpers.toNumber(item.amount), 0), currency), currency: currency }
    };
  if (next) return { text: 'Next cheque {date} · {money}', value: 1, at: next.date, money: { amount: fromMinor(helpers.toNumber(next.amount), currency), currency: currency } };
  return { text: held.length ? helpers.plural(held.length, 'cheque') + ' in hand' : 'No cheque waiting', value: held.length };
}

/** one side's lines: what is owed, then what is paid ahead, apart. Without the two heads the line keeps the word "net", because then it is the net */
function sideLines(side, net, [netWords, owedWords, aheadWords], money, act) {
  if (!side || typeof side.owed_minor !== 'number') return net > 0 ? [{ text: netWords, value: net, money: money(net), act }] : [];
  return [[owedWords, side.owed_minor], [aheadWords, side.paid_ahead_minor]].filter(([, minor]) => minor > 0).map(([text, minor]) => ({ text, value: minor, money: money(minor), act }));
}

/** the money lines in the order they lead: what is late, what customers owe, what the shop owes (each only when there is something; each carries its own door) */
function owedLines({ toCollect, toPay, lateDues, apart }, currency) {
  const money = (minor) => ({ amount: fromMinor(minor, currency), currency: currency }),
    collections = { label: 'Collections', href: '/finance.html#/collections' },
    owed = [];
  if (lateDues > 0) owed.push({ text: 'Customers are late with {money}', value: lateDues, tone: 'dn', money: money(lateDues), act: collections });
  const payables = { label: 'Payables', href: '/finance.html#/payables' };
  owed.push(...sideLines(apart && apart.customer, toCollect, ['Customers owe you {money} net', 'Customers owe you {money}', 'Paid ahead by a customer: {money}, not taken off here.'], money, collections));
  owed.push(...sideLines(apart && apart.supplier, toPay, ['You owe suppliers {money} net', 'You owe suppliers {money}', 'Paid ahead to a supplier: {money}, not taken off here.'], money, payables));
  return owed;
}

/** the card's lines: the cheque line, what customers owe and the shop owes (after a cheque that wants a deposit), and the reminder switch when it is off */
function chequeLines(facts, states, currency, helpers) {
  const { remind } = facts;
  const lines = [chequeLine(states, currency, helpers)];
  const afterCheque = states.dueList.length ? 1 : 0;
  /* l16 home-fix: what customers owe is the Finance card's first fact (it said "Not started" over A$3,575 to collect); after a cheque that wants a deposit, before "no cheque waiting" */
  /* FW-34 (walk 25 Nov): the row said "To pay A$34,030.50" and the card landed on Collections (A$350.00 to collect). Each money line carries its own door (the shell's `act`): the words and the landing agree. */
  /* DUES-CREDIT-SIDE-1: these two figures are the books' NET (the debtors' / creditors' control, ONE-FIGURE RC10), not the Dues page's To collect / To pay heads, which leave out a customer or supplier paid ahead: so the card says "net" (Home does not know whether anyone paid ahead, so it never drops the word) */
  /* FW2-03 (walk 19 Dec): the card shows its FIRST line and folds the rest, and the first was "You owe suppliers" — the customer's A$1,650.00, A$1,100.00 of it 40 days late, sat under "more". What is owed TO the shop leads: what is late (the Dues page's own needs.customer.overdue_minor), then what customers owe, then what the shop owes. */
  lines.splice(afterCheque, 0, ...owedLines(facts, currency));
  /* the switch, for the card's words only when the owner turned it off: the reminders above are still COUNTED (the card never hides a figure) */
  if (remind && !remind.on) lines.push({ text: 'Cheque reminders off', value: 0 });
  return lines;
}

/** the card's figures: the cheque counts, the reminder switch, and the money (the books' standing owed and owing, and what of it is late; null when there is none) */
function cardFigures(facts, states) {
  const { toCollect, toPay, lateDues, remind, shopDay } = facts;
  return {
    as_of: shopDay,
    to_deposit: states.dueList.length,
    late: states.late.length,
    in_hand: states.held.length,
    remind_on: remind ? remind.on : null,
    to_collect_minor: Math.max(0, toCollect), /* A0-6: a read figure is a number, 0.00 when nothing is owed, never missing (a seat the books refuse gets figures {} above) */
    to_pay_minor: toPay === null ? null : Math.max(0, toPay),
    late_minor: Math.max(0, lateDues)
  };
}

/** what the shop owes is cost money (ACC-292): a seat blind to cost gets it as null, and the card says so; answers the mark for the card */
async function hideCost(ctx, facts) {
  if (!ctx.req || !(await require('./cost').isCostBlind(ctx.req, ctx.entity))) return {};
  facts.toPay = null;
  if (facts.apart) facts.apart.supplier = null; /* the two heads of the same figure go with it */
  return { cost_hidden: true };
}

/** the Finance card: { lines, figures, state } for ctx.entity, or the ledger-off / not-provisioned answer */
async function financeCard(ctx, helpers) {
  /* AF-F-03: cheques, dues and what the shop owes are the books' money: a seat the books' own gate refuses (routes/books gates.mayReadMoney: cashier, viewer, a bookkeeper without the hat) gets the card greyed
     with the books' own sentence and NO figure (no route call = an internal read with no seat) */
  if (ctx.req && (await require('./seat-cut').noPartyMoney(ctx.req))) {
    const refusalWords = require('./books-readers').READ_MONEY_WORDS;
    return { lines: [{ text: refusalWords, value: 0 }], figures: {}, state: 'not_started', may: { ok: false, why: 'books_money', say: refusalWords } };
  }
  let facts;
  try {
    facts = await financeRead(ctx.entity, helpers, ctx.req);
  } catch (failure) {
    if (helpers.notProvisioned(failure)) return helpers.notStarted('the ledger is not provisioned');
    throw failure;
  }
  if (!facts.settings || !facts.settings.enabled) return helpers.notStarted('the ledger is off');
  const mark = await hideCost(ctx, facts);
  const states = chequeStates(facts);
  const { toCollect, toPay, rows } = facts;
  return {
    lines: chequeLines(facts, states, books.curOf(facts.settings), helpers),
    figures: Object.assign(cardFigures(facts, states), mark),
    ...mark,
    state: helpers.neverUsed(rows.length, toCollect > 0, toPay > 0, facts.posted)
  };
}

module.exports = { financeCard, financeRead, chequeLines, cardFigures };
