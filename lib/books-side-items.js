'use strict';
// lib/books-side-items.js — which party items a control account's reader loads
// OWNER     cb-speed
// RISK      money (a wrong choice reads wrong balances: the open-documents rule is proved equal to every row by tests/open-items.test.cjs)
// OWNS      SPEED (1129): ONE choice of which party items a control account's reader loads: from today on the OPEN documents (a settled history is not read), a past day every row · readParty: every row of one party (the party's bill list)
// CALLED BY lib/books-dues.js (sideItems: Receivables / Payables, cut off at the day) · lib/books-cashflow.js (the cash view: no cut-off, a bill dated ahead is still read) · lib/books-party-bills.js (readParty: the bills of one party)
// FLOW      control account · day · the shop clock -> store.openItems (the one definition, lib/books-open-items) | store.items -> party_item rows, same columns, same order
// CARD      16-finance/collections-and-dues
const CLOCK = require('./shop-clock');

/** everyRow (Journey 11: a pay pattern needs the paid bills and the day each was paid) reads every row at any day: the same answers as the open-documents read, plus the settled history.
 * from today on: the open documents (day-cut when `bounded`, else every date); a past day: every row, as a bill paid since was open then. The rows are what the engine reads, with the same answers (tests/open-items.test.cjs). */
async function read(db, entity, settings, asOf, accountId, bounded, partyIds, everyRow) {
  const store = require('./books-store');
  /* partyIds (CRM): narrows the as-at-today read only; a past day reads the whole account, because a payment of one party can be allocated to another's bill and a half left out is refused by the engine */
  const rows = asOf >= CLOCK.today(settings) && !everyRow ? await store.openItems(db, entity, accountId, bounded ? asOf : null, partyIds) : await store.items(db, entity, null, accountId);
  return require('./books-rail-held').railHeldRows(db, entity, rows, asOf, settings); /* DISPUTED-READ: a bill in an open rail dispute shows disputed (read-only; never a stored row) */
}

/** every row of ONE party on a control account (its paid bills too: the party's bill list pages them), through the SAME held seam as read(): a bill in an open rail dispute shows disputed on the party's own list exactly as on Dues (bankfix2-1224: the chip counted a bill the list could not show). Read-only: nothing is stored */
async function readParty(db, entity, settings, asOf, accountId, partyId) {
  const rows = await require('./books-store').items(db, entity, partyId, accountId);
  return require('./books-rail-held').railHeldRows(db, entity, rows, asOf, settings); /* DISPUTED-READ: one reader of "disputed" */
}

module.exports = { read, readParty };
