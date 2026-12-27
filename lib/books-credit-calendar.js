// @stage tested
// @stage-note [COMPLIANCE] what customers owe, bill by bill on its due day, for the Credit calendar (built, not run)
// CARD  21-compliance-attestation-and-trade/README
// ID    LIB
'use strict';
/**
 * lib/books-credit-calendar.js - GET /dues?by_day=1: every open customer bill on its due day, for the calendar on Risk & Compliance.
 * OWNS      calendarOf(docs, asOf, creditDaysOf, currency, names) → { until, bills, late, later: { count, amount_minor }, total_minor }
 * CALLED BY lib/books-dues read (opts.byDay)
 * FLOW      the SAME netted bills the Dues boxes are aged from (nothing is netted again) ──▶ the one due day (books-bill-bands) ──▶ days up to 30 ahead one by one, the rest in one "later" figure
 * OWNER     cb-compliance
 * RISK      money
 */
const Engines = require('./books-engines');
const Late = require('./books-dues-late');
const { signMinor } = require('./books-money-ops');

const AHEAD_DAYS = 30;

/** every open customer bill due up to 30 days ahead, one by one; the later and the late ones as one figure each */
function calendarOf(docs, asOf, creditDaysOf, currency, names) {
  const bands = Engines.billBands(docs, asOf, creditDaysOf, 'receivable'),
    until = Engines.addDays(asOf, AHEAD_DAYS),
<<<<<<< HEAD
    open = docs.filter((doc) => require('./books-money-ops').signMinor(doc.outstanding_minor) === 1 && bands[doc.ref] && bands[doc.ref].due_date);
||||||| parent of 2b90cadaa (Money zero tests go through the helper; the credit calendar holds the rows it is handed under its own name)
    open = docs.filter((doc) => doc.outstanding_minor > 0 && bands[doc.ref] && bands[doc.ref].due_date);
=======
    open = docs.filter((doc) => signMinor(doc.outstanding_minor, { blank: 'zero' }) > 0 /* blank zero: a bill with nothing left open is not on the calendar */ && bands[doc.ref] && bands[doc.ref].due_date);
>>>>>>> 2b90cadaa (Money zero tests go through the helper; the credit calendar holds the rows it is handed under its own name)
  const bills = open
    .filter((doc) => bands[doc.ref].due_date.slice(0, 10) <= until)
    .map((doc) => {
      const party = names.get(String(doc.party)) || {};
      return { due: bands[doc.ref].due_date.slice(0, 10), amount_minor: doc.outstanding_minor, party_id: doc.party, name: party.nickname || party.name || null, late: !!bands[doc.ref].overdue, age: Late.ageOfBand(bands[doc.ref].band) };
    })
    .sort((first, second) => first.due.localeCompare(second.due) || String(first.name).localeCompare(String(second.name)));
  const later = open.filter((doc) => bands[doc.ref].due_date.slice(0, 10) > until);
  const sum = (rows) => Late.oneTotal(rows, (doc) => doc.outstanding_minor, currency); /* a second currency gives no total, never a part of one */
  const late = open.filter((doc) => bands[doc.ref].overdue);
  return { until, bills, sums: sumsOf(bills, currency), late: { count: late.length, amount_minor: sum(late) }, later: { count: later.length, amount_minor: sum(later) }, total_minor: sum(open) };
}

/** the day and month totals of the bills, for all late ones and for each age: a page shows them and adds nothing up */
function sumsOf(bills, currency) {
  return Object.fromEntries(['late', 'over_60', '31_60', 'up_to_30'].map((group) => {
    const held = new Map();
    for (const bill of bills.filter((one) => (group === 'late' ? one.late : one.age === group))) {
      for (const key of [bill.due, bill.due.slice(0, 7)]) held.set(key, (held.get(key) || []).concat(bill));
    }
    return [group, Object.fromEntries([...held].map(([key, rows]) => [key, Late.oneTotal(rows, (bill) => bill.amount_minor, currency)]))];
  }));
}

/** whether this ask of GET /dues wants the calendar: by_day=1, the customers' side, a seat that may see money */
const asks = (query, withFinance) => query.by_day === '1' && withFinance && query.side === 'customer';

<<<<<<< HEAD
||||||| parent of 2b90cadaa (Money zero tests go through the helper; the credit calendar holds the rows it is handed under its own name)
/** keeps the customers' netted open bills for the calendar, when it is asked for */
const keep = (ctx, role, docsOf) => {
  if (ctx.byDay && role === 'debtors') ctx.openDocs = Array.from(docsOf.values()).flat();
};

=======
/** keeps the customers' netted open bills for the calendar, when it is asked for */
const keep = (ctx, role, docsOf) => {
  if (ctx.byDay && role === 'debtors') ctx.calendarBills = Array.from(docsOf.values()).flat();
};

>>>>>>> 2b90cadaa (Money zero tests go through the helper; the credit calendar holds the rows it is handed under its own name)
/** what the Dues read answers as `calendar`; nothing when it was not asked for */
<<<<<<< HEAD
const forDues = (byDay, ctx, asOf, names, bills) => (byDay ? calendarOf(bills || [], asOf, ctx.ageOpts('debtors').creditDaysOf, ctx.currency, names) : undefined);
||||||| parent of 2b90cadaa (Money zero tests go through the helper; the credit calendar holds the rows it is handed under its own name)
const forDues = (byDay, ctx, asOf, names) => (byDay ? calendarOf(ctx.openDocs || [], asOf, ctx.ageOpts('debtors').creditDaysOf, ctx.currency, names) : undefined);
=======
const forDues = (byDay, ctx, asOf, names) => (byDay ? calendarOf(ctx.calendarBills || [], asOf, ctx.ageOpts('debtors').creditDaysOf, ctx.currency, names) : undefined);
>>>>>>> 2b90cadaa (Money zero tests go through the helper; the credit calendar holds the rows it is handed under its own name)

module.exports = { calendarOf, asks, forDues, AHEAD_DAYS };
