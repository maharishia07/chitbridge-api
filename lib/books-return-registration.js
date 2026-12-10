'use strict';
/**
 * CARD 14-accounting/tax-return
 * books-return-registration.js — GREY-AU (U-F-09): the answer of GET /returns for a shop that SAID it is not registered for the tax.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      registrationDayIn (RW-05) · notRegisteredWhy · unregisteredAnswer · unregisteredNoReturn · noLedgerReturn · registrationDayOf · firstOwedDay · owedPeriods · owedIn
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
  const known = await registrationOf(handle, entity, booksHaveEntries);
  return known ? known.day : null;
}
/** registrationDayOf with its ground ({ day, ground } | null), read from the same row */
async function registrationOf(handle, entity, booksHaveEntries) {
  const found = await handle.query(
    `SELECT g.tax_registration->>'registered_on' AS registered_on, to_char(g.minted_at, 'YYYY-MM-DD') AS created
       FROM entity_governance g WHERE g.entity_id = $1`,
    [entity]
  );
  return registrationIn((found.rows || [])[0], booksHaveEntries);
}
/**
 * RW-05 (walk 10 Dec round 4): the one reading of the two stored days, pure, so the firm's row (which already holds them in its one statement) reads it too: { registered_on, created } + "do the books hold an entry"
 * → the owner's registered_on, else (no entry in the books) the day the shop was created here.
 */
function registrationDayIn(row, booksHaveEntries) {
  const known = registrationIn(row, booksHaveEntries);
  return known ? known.day : null;
}
/** the same reading with its ground: { day, ground: 'registered_on' | 'created' } | null (the To do sentence names which one cleared a period) */
function registrationIn(row, booksHaveEntries) {
  const found = row || {},
    iso = (v) => (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(v || '')) ? String(v) : null);
  if (iso(found.registered_on)) return { day: iso(found.registered_on), ground: 'registered_on' };
  if (!booksHaveEntries && iso(found.created)) return { day: iso(found.created), ground: 'created' }; /* created_at stands in ONLY while the books hold no entry: a shop that moved in with older entries is owed from them */
  return null;
}
/**
 * owedFromGround(booksStartDay, registration) → { day, ground: 'books' | 'registered_on' | 'created' | null } (day null = none known): firstOwedDay with the ground that won (the later day; the books start wins a tie).
 */
function owedFromGround(booksStartDay, registration) {
  if (registration && (!booksStartDay || registration.day > booksStartDay)) return { day: registration.day, ground: registration.ground };
  return { day: booksStartDay || null, ground: booksStartDay ? 'books' : null };
}
/**
 * firstOwedDay(booksStartDay, registrationDay) → the day before which no return period is owed: the LATER of the two that are known (a shop registered in July whose books start in November owes from November; entries before its registration day
 * cannot be a return's); one known day stands alone; none → null. The owner's registered_on wins over the books start only when later; created_at stands in only when the books hold no entry yet (the caller passes null then otherwise).
 */
function firstOwedDay(booksStartDay, registrationDay) {
  return [booksStartDay, registrationDay].filter(Boolean).sort().pop() || null;
}
/**
 * owedPeriods(handle, entity, table, booksStartDay) → { table, start }: the period table without the periods wholly BEFORE the day nothing is owed from (firstOwedDay: the later of the books start and the registration day: not shown, W-51 — a period
 * that ended before the books began cannot hold data), and that day. The period holding it is the first one: a registered business lodges even a nil return, so with no entries yet it is due, never "overdue" before registration.
 * A table that would be emptied is kept whole (a screen always has a period to open). No known day (a shop with no start and no registration): the table is untouched. The same rule for every country.
 */
async function owedPeriods(handle, entity, table, booksStartDay) {
  const start = firstOwedDay(booksStartDay, await registrationDayOf(handle, entity, !!booksStartDay)),
    kept = start ? (table || []).filter((item) => String(item.end) >= start) : table;
  return { table: kept && kept.length ? kept : table, start };
}
/**
 * owedIn(handle, entity, setting, rows, periods) → the periods that end on or after the day nothing is owed from (the same firstOwedDay as owedPeriods: books start, registration day), W-93: the Year close lists only these, so a period
 * from before the shop existed is never "open" there. Unlike owedPeriods this never keeps the table whole: a year wholly before the start has no period to close. No known day: the periods as they came.
 */
async function owedIn(handle, entity, setting, rows, periods) {
  const day = (await require('./books-start').owedFromOf(handle, entity, setting, rows)).day;
  return day ? periods.filter((item) => String(item.end) >= day) : periods;
}
/** a pack with no ledger return of its own: a shop that said "not registered" is told there is no return to lodge (G1 NW-15), else the refusal (India: the rail) */
function noLedgerReturn(pack, unregistered, currency, prepared, refusalOf) {
  if (unregistered) return unregisteredNoReturn(pack, currency, prepared);
  throw refusalOf(pack); /* the route answers this one as 200 form:null (TOUR-FIX1) */
}
module.exports = { notRegisteredWhy, unregisteredAnswer, unregisteredNoReturn, noLedgerReturn, registrationDayOf, registrationOf, registrationDayIn, registrationIn, owedFromGround, firstOwedDay, owedPeriods, owedIn };
