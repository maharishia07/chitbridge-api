'use strict';
/**
 * lib/crm-timeline-ledger.js — the party timeline's LEDGER entries, read from the SAME journal lines the party's Ledger section (GET /books/party/:id/statement) reads.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      read(handle, entity, party, { before, limit }) · entriesOf(lines, chart) (no route, no state)
 * CALLED BY routes/crm.js (GET /parties/:id/timeline)
 * FLOW      books-store.ledgerLines (the statement's own reader, one party) → books-daybook.partyEntries (one entry per journal entry: its Dr, Cr, net) → one timeline row each → the newest `limit` before the cursor
 * CARD      11-crm-and-marketing/crm-routes
 * ⭐ ONE READER (net-gross sweep, R8-03): the timeline used to read party_item, which holds a receipt as an advance row plus its allocation pair (−, +, −): one payment showed three times, rows summed to
 *   something other than the balance. The books' own statement is journal entries, one per movement, so the timeline's ledger rows ARE the statement's rows: they add up to the party's balance.
 */
const moneyOps = require('./books-money-ops');
const Store = require('./books-store');
const Engines = require('./books-engines');
const Daybook = require('./books-daybook');

const EARLIEST = '1900-01-01';

/** the day's dated moment: midnight UTC plus the entry's place in that day (the nth entry is the nth millisecond) so a page cursor (next_before) never cuts a day's entries in two */
function momentOf(postingDay, placeInDay) {
  return new Date(Date.parse(postingDay + 'T00:00:00.000Z') + Math.min(placeInDay, 999)).toISOString();
}

/** one entry per journal entry: the books' own Dr, Cr and net of the party's lines on it (books-daybook.partyEntries, the statement's sign), in the statement's order */
function entriesOf(lines, chart) {
  const placeOfDay = new Map();
  return Daybook.partyEntries(lines, chart).map(({ line, role, dr_minor, cr_minor, net_minor }) => {
    const postingDay = Engines.ymd(line.posting_date),
      placeInDay = placeOfDay.get(postingDay) || 0;
    placeOfDay.set(postingDay, placeInDay + 1);
    const difference = moneyOps.signMinor(moneyOps.diffMinor(dr_minor, cr_minor, line.currency)),
      isBill = role === 'creditors' ? difference < 0 : difference > 0; /* a bill raises what the party owes the shop (debtors, Dr) or the shop owes them (creditors, Cr); the rest is a payment or credit */
    return {
      kind: 'ledger',
      at: momentOf(postingDay, placeInDay),
      ref: line.entry_no,
      ledger_kind: isBill ? 'bill' : 'receipt',
      ledger_side: role === 'creditors' ? 'out' : 'in' /* whose document: the shop issues it (debtors) = in, receives it (creditors) = out; the web word Invoice / Bill follows (docWordOfSide) */,
      source: line.event_type || null,
      amount_minor: net_minor,
      currency: line.currency,
      doc_date: postingDay
    };
  });
}

/** the newest `limit` ledger entries of the party dated before `before` (a Date or ms); the lines are the statement's, over the whole history */
async function read(handle, entity, party, { before, limit }) {
  const to = Engines.addDays('1970-01-01', Math.floor(new Date(before).getTime() / 86400000)); /* the UTC day of the instant, by the one day arithmetic (natdef: no private slice) */
  const lines = await Store.ledgerLines(handle, entity, EARLIEST, to, party);
  const chart = (await Store.accounts(handle, entity)) || [];
  return entriesOf(lines, chart)
    .filter((entry) => new Date(entry.at).getTime() < before)
    .sort((first, second) => (first.at < second.at ? 1 : first.at > second.at ? -1 : 0))
    .slice(0, limit);
}

module.exports = { read, entriesOf };
