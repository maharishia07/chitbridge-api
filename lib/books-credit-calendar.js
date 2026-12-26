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
const MoneyOps = require('./books-money-ops');

const AHEAD_DAYS = 30;
const plusDays = (day, days) => new Date(Date.parse(day + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);

function calendarOf(docs, asOf, creditDaysOf, currency, names) {
  const bands = Engines.billBands(docs, asOf, creditDaysOf, 'receivable'),
    until = plusDays(asOf, AHEAD_DAYS),
    open = docs.filter((doc) => doc.outstanding_minor > 0 && bands[doc.ref] && bands[doc.ref].due_date);
  const bills = open
    .filter((doc) => bands[doc.ref].due_date.slice(0, 10) <= until)
    .map((doc) => {
      const party = names.get(String(doc.party)) || {};
      return { due: bands[doc.ref].due_date.slice(0, 10), amount_minor: doc.outstanding_minor, party_id: doc.party, name: party.nickname || party.name || null, late: !!bands[doc.ref].overdue };
    })
    .sort((first, second) => first.due.localeCompare(second.due) || String(first.name).localeCompare(String(second.name)));
  const later = open.filter((doc) => bands[doc.ref].due_date.slice(0, 10) > until);
  const sum = (rows) => MoneyOps.sumMinor(rows, currency, (doc) => doc.outstanding_minor);
  const late = open.filter((doc) => bands[doc.ref].overdue);
  return { until, bills, late: { count: late.length, amount_minor: sum(late) }, later: { count: later.length, amount_minor: sum(later) }, total_minor: sum(open) };
}

module.exports = { calendarOf, AHEAD_DAYS };
