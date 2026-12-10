'use strict';
/**
 * CARD 14-accounting/tax-return
 * books-return-registration.js — GREY-AU (U-F-09): the answer of GET /returns for a shop that SAID it is not registered for the tax.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      notRegisteredWhy · unregisteredAnswer · unregisteredNoReturn · noLedgerReturn · registrationDayOf · firstOwedDay · owedPeriods · owedIn · owedFromDay
 * CALLED BY lib/books-period.js taxReturn (registration read once, before the transaction, from country-setup.registrationOfShop — the ONE reader; 'unknown' is never read as 'no')
 * FLOW      registration 'unregistered' → the empty form + needs 'registration' + the sentence → the page greys Close with it; no boxes are drawn (ATO: only a GST-registered entity lodges GST on a BAS)
 */
/** the sentence: the pack's word for the tax and for its return (GST · BAS, VAT · VAT return), never typed here */
const notRegisteredWhy = (country, returnName) => 'This shop is not registered for ' + require('./tax-shelf').taxWordOf(country) + ', so there is no ' + (returnName || 'return') + ' to lodge.';
/** the return's own answer shape with nothing in it: no period, no boxes, nothing to pay (the same empty form a period table that cannot be built gives) */
function unregisteredAnswer(base, packId, returnsDef) {
  return Object.assign(base, { asked: {}, needs: 'registration', why: notRegisteredWhy(packId, returnsDef.short), periods: [], period: null, boxes: [], payable_minor: 0, refund_minor: 0, net_minor: 0, notes: [], cite: null, emirates: returnsDef.emirates || [], staggers: returnsDef.staggers || {} });
}
/** the same answer for a pack with no ledger return of its own (India: the GSTR is read from the rail): a shop that said "not registered" has nothing to lodge there either (G1 NW-15) */
const unregisteredNoReturn = (pack, currency, prepared) => unregisteredAnswer({ currency, pack: pack.id, form: null, prepared }, pack.id, {});
/**
 * registrationDayOf(handle, entity, booksHaveEntries) → 'YYYY-MM-DD' | null: the day the shop's GST registration began. The owner's own answer when it holds one (entity_governance.tax_registration.registered_on, ISO date; the setup step that writes it
 * is the settings area's, not built here); else, while the books hold no entry, the day the shop was created in the product (entity_governance.minted_at, when the shop was minted): a registered business lodges from then, even a nil return, and has nothing to lodge before it.
 */
async function registrationDayOf(handle, entity, booksHaveEntries) {
  const found = await handle.query(
    `SELECT g.tax_registration->>'registered_on' AS registered_on, to_char(g.minted_at, 'YYYY-MM-DD') AS created
       FROM entity_governance g WHERE g.entity_id = $1`,
    [entity]
  );
  const row = (found.rows || [])[0] || {},
    iso = (v) => (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(v || '')) ? String(v) : null);
  return iso(row.registered_on) || (booksHaveEntries ? null : iso(row.created)); /* created_at stands in ONLY while the books hold no entry: a shop that moved in with older entries is owed from them */
}
/**
 * firstOwedDay(booksStartDay, registrationDay) → the day before which no return period is owed: the LATER of the two that are known (a shop registered in July whose books start in November owes from November; entries before its registration day
 * cannot be a return's); one known day stands alone; none → null. The owner's registered_on wins over the books start only when later; created_at stands in only when the books hold no entry yet (the caller passes null then otherwise).
 */
function firstOwedDay(booksStartDay, registrationDay) {
  return [booksStartDay, registrationDay].filter(Boolean).sort().pop() || null;
}
/**
 * ⭐ FIN-174 · owedFromDay(handle, entity, booksStartDay) → 'YYYY-MM-DD' | null: THE ONE answer to "from which day are returns owed" = firstOwedDay(the books' start, the registration day). The tax page (owedPeriods), the Year close (owedIn),
 * the cash plan's earlier returns, the To do's overdue / due-next rows and the BAS list all ask THIS, so Cash, To do, Tax and Year close agree (guard: tests/fin174-one-period-generator.test.cjs). A period whose last day is before it is not owed (books-start.isBefore).
 */
async function owedFromDay(handle, entity, booksStartDay) {
  return firstOwedDay(booksStartDay, await registrationDayOf(handle, entity, !!booksStartDay));
}
/**
 * owedPeriods(handle, entity, table, booksStartDay) → { table, start }: the period table without the periods wholly BEFORE the day nothing is owed from (firstOwedDay: the later of the books start and the registration day: not shown, W-51 — a period
 * that ended before the books began cannot hold data), and that day. The period holding it is the first one: a registered business lodges even a nil return, so with no entries yet it is due, never "overdue" before registration.
 * A table that would be emptied is kept whole (a screen always has a period to open). No known day (a shop with no start and no registration): the table is untouched. The same rule for every country.
 */
async function owedPeriods(handle, entity, table, booksStartDay) {
  const start = await owedFromDay(handle, entity, booksStartDay),
    kept = start ? (table || []).filter((item) => String(item.end) >= start) : table;
  return { table: kept && kept.length ? kept : table, start };
}
/**
 * owedIn(handle, entity, setting, rows, periods) → the periods that end on or after the day nothing is owed from (the same firstOwedDay as owedPeriods: books start, registration day), W-93: the Year close lists only these, so a period
 * from before the shop existed is never "open" there. Unlike owedPeriods this never keeps the table whole: a year wholly before the start has no period to close. No known day: the periods as they came.
 */
async function owedIn(handle, entity, setting, rows, periods) {
  const day = await owedFromDay(handle, entity, await require('./books-start').startOf(handle, entity, setting, rows));
  return day ? periods.filter((item) => String(item.end) >= day) : periods;
}
/** a pack with no ledger return of its own: a shop that said "not registered" is told there is no return to lodge (G1 NW-15), else the refusal (India: the rail) */
function noLedgerReturn(pack, unregistered, currency, prepared, refusalOf) {
  if (unregistered) return unregisteredNoReturn(pack, currency, prepared);
  throw refusalOf(pack); /* the route answers this one as 200 form:null (TOUR-FIX1) */
}
module.exports = { notRegisteredWhy, unregisteredAnswer, unregisteredNoReturn, noLedgerReturn, registrationDayOf, firstOwedDay, owedPeriods, owedIn, owedFromDay };
