'use strict';
/**
 * lib/books-claim-rows.js — THE CLAIM ROW OF A CLOSE: which purchases' input tax each closed return has claimed, written once and never claimed twice (ACC-656/667; split out of books-credit-waits.js).
 * OWNER     cb-accounting
 * RISK      money, tax
 * OWNS      claimsOfClose(standing, period) · closedOver(entry, row) (claimed without being listed) · recordClose · record (the ONE writer) · claimsBeforeAgain · recordAgain · the last check
 *           (a purchase listed by two standing closes is refused, inside the close's own transaction)
 * CALLED BY lib/books-credit-waits.js (hands these on to books-period, books-period-again and the tests)
 * FLOW      a close ──▶ the standing's claimed ids ──▶ one books_change_log row per close (books-store.creditClaims reads them back)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⚠️ ONE HOME for the claimed ids: a change-log row written by EVERY close. A closed period with NO such row is a legacy close: every entry posted in it counts as claimed there.
 */
const Store = require('./books-store');
const CLAIM_LOG = { table: 'tax_close', field: 'credit_claimed' };
/** the version a close's claim row carries: from 2 on, a clearing journal was among what claims. A close written before claimed such a journal's credit with everything else and listed no id for it */
const CLAIMS_CLEARS = 2;
const MAX_CLAIMED = 5000; /* a close claims at most this many ids in one row; more is refused in words, never cut */
/** did this period's close claim the entry without listing it: it wrote no claim row (a legacy close), or the entry clears a suspense item and the row is older than CLAIMS_CLEARS */
const closedOver = (head, row) => !row || (row.v < CLAIMS_CLEARS && require('./books-suspense').parkOf(head.source_ref) !== null);
/** the ids this close claims: entries claimed in `period` that no earlier close holds (an as-booked entry is not listed: it needs no record) */
const claimsOfClose = (position, period) => (position ? position.entries.filter((item) => item.claimed_in === period.key && item.state === 'claimed' && !item.as_booked).map((item) => item.id) : []);

/** every purchase id the standing rows of the OTHER periods list → Map(id → that period's key); a reversed close's row is not standing (books-store creditClaims) */
function listedElsewhere(stored, periodKey) {
  const out = new Map();
  stored.forEach((ids, key) => { if (key !== periodKey) ids.forEach((id) => out.set(id, key)); });
  return out;
}
/** THE LAST CHECK, in the close's own transaction and under its lock (books-store.lockTaxHeads: one close of a shop at a time): no purchase is listed by two closes that stand. A refusal rolls the whole close back */
async function refuseSecondClaim(handle, entity, periodKey, ids, position) {
  const held = listedElsewhere(await Store.creditClaims(handle, entity), periodKey), twice = ids.find((id) => held.has(String(id)));
  if (!twice) return;
  const entry = ((position && position.entries) || []).find((item) => String(item.id) === String(twice)),
    named = entry && entry.entry.entry_no ? 'purchase ' + entry.entry.entry_no : 'one of the purchases';
  throw Object.assign(new Error('Nothing was closed. The tax of ' + named + ' is already claimed in the ' + String(held.get(String(twice))).split(':').pop() + ' return, so this close would claim it twice. Ask your tax agent which return it belongs on.'), { code: 'CREDIT_CLAIMED_TWICE', refused: true });
}

/** the ONE writer: a books_change_log row per close, even with no ids (so a close under creditWaits is never read as legacy). One row per close source_ref; a repeat writes nothing. */
async function record(handle, entity, by, sourceRef, periodKey, ids, position) {
  if (ids.length > MAX_CLAIMED) throw Object.assign(new Error('This close claims more than ' + MAX_CLAIMED + ' purchases at once; close an earlier period first.'), { code: 'CREDIT_CLAIMS_TOO_MANY', refused: true });
  if ((await Store.markedRows(handle, entity, CLAIM_LOG.table, CLAIM_LOG.field, [sourceRef])).length) return;
  await refuseSecondClaim(handle, entity, periodKey, ids, position);
  await Store.logChange(handle, entity, { by, table_name: CLAIM_LOG.table, row_id: sourceRef, field: CLAIM_LOG.field, old: 'open', new: JSON.stringify({ v: CLAIMS_CLEARS, period: periodKey, n: ids.length, ids }) });
}

/** the claim row of a period closed again: always the current version, under the first close's source_ref; books-store creditClaims takes the newest */
async function writeAgainRow(handle, entity, by, sourceRef, periodKey, ids, position) {
  await refuseSecondClaim(handle, entity, periodKey, ids, position);
  if (ids.length > MAX_CLAIMED) throw Object.assign(new Error('The earlier close of this period claimed more than ' + MAX_CLAIMED + ' purchases, so it cannot be closed a second time here. Nothing was changed. Ask your tax agent how to correct the return.'), { code: 'CREDIT_CLAIMS_TOO_MANY', refused: true });
  await Store.logChange(handle, entity, { by, table_name: CLAIM_LOG.table, row_id: sourceRef, field: CLAIM_LOG.field, old: 'closed', new: JSON.stringify({ v: CLAIMS_CLEARS, period: periodKey, n: ids.length, ids }) });
}

/**
 * claimsBeforeAgain: run BEFORE a period closed again reads its figures (ACC-656). Where the period's claim row is missing or older than CLAIMS_CLEARS, one current row is written: the earlier ids plus the entries of this period its close
 * claimed without listing them (closedOver), as recorded up to the CUT-OFF = the newest close of this or ANY LATER period (a later set-off may have used their tax). Entries recorded after it follow the normal rule. A current row stays.
 */
async function claimsBeforeAgain(handle, entity, shop, pack, span, by, sourceRef) {
  const { ruleOf, positionAt } = require('./books-credit-waits'); /* the standing is read there; asked late, the two files name each other */
  if (!ruleOf(pack)) return;
  const stored = (await Store.creditClaims(handle, entity)).get(span.key);
  if (stored && stored.v >= CLAIMS_CLEARS) return;
  const Period = require('./books-period'),
    states = await Period.returnStatesFor(handle, entity, shop, await Store.periods(handle, entity, null)),
    keyOf = (item) => item.key || pack.returns.id + ':' + item.period,
    periods = [].concat(...Array.from(states.values()).map((year) => year.periods)).map((item) => Object.assign({}, item, { key: keyOf(item) })),
    later = periods.filter((item) => item.end >= span.end).map((item) => 'gstclose:' + item.key),
    cutOff = await require('./books-store-again').lastCloseAt(handle, entity, [sourceRef].concat(later)),
    position = await positionAt(handle, entity, shop, pack, { end: span.end }, periods);
  if (!position) return; /* no period of the table waits for a tax invoice: nothing is claimed by id */
  const claimedThen = (item) => item.posting >= span.start && item.posting <= span.end && closedOver(item.entry, stored) && !!cutOff && new Date(item.entry.created_at) <= new Date(cutOff);
  const elsewhere = listedElsewhere(await Store.creditClaims(handle, entity), span.key); /* one another close already lists is that close's, not listed again: an old close is never refused for it */
  const ids = Array.from(new Set(Array.from(stored || []).concat(position.entries.filter(claimedThen).map((item) => String(item.id)).filter((id) => !elsewhere.has(id)))));
  await writeAgainRow(handle, entity, by, sourceRef, span.key, ids, position);
}

/** a period closed again: the earlier ids and the newly claimed ones, so nothing is claimed a second time later */
async function recordAgain(handle, entity, by, sourceRef, periodKey, position) {
  if (!position) return;
  const earlier = (await Store.creditClaims(handle, entity)).get(periodKey);
  await writeAgainRow(handle, entity, by, sourceRef, periodKey, Array.from(new Set(Array.from(earlier || []).concat(claimsOfClose(position, { key: periodKey }).map(String)))), position);
}

/** the close writes its claims row when a standing exists: the ids this period claims, one change-log row (record); nothing for a pack with no rule */
async function recordClose(handle, entity, by, sourceRef, periodKey, position) {
  if (position) await record(handle, entity, by, sourceRef, periodKey, claimsOfClose(position, { key: periodKey }), position);
}

module.exports = { CLAIM_LOG, MAX_CLAIMED, claimsOfClose, closedOver, record, recordClose, claimsBeforeAgain, recordAgain };
