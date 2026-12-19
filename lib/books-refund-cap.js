'use strict';
/**
 * lib/books-refund-cap.js — A SALE CAN BE REFUNDED FROM THE BANK ONLY UP TO ITS OWN AMOUNT, ALL REFUNDS TOGETHER (the owner, 13 Dec 2026: every bank refund records the sale it returns).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      refundedOnSales (the ONE reader of "already refunded against these sales", minor units; refundedOnSale is its one-ref call) · refundable (what is still refundable, or null) · refuseAbove (the cap, in words) · beforePost (the posting transaction's own check + marker, under a lock)
 * CALLED BY lib/books-bank-return.js (the builder, so /preview refuses in words) · lib/books-event-guard.js posted (opts.before, inside the posting transaction); lib/books-party-bills.js (the picker's refundable_minor, GET /party/:id/bills?refundable=1)
 * FLOW      refund names a sale → saleOfParty resolves it → ref (the RESOLVED sale ref, never the typed text) → cap = sale gross − Σ earlier refunds (this log) − credit notes (not yet: see below)
 *           → one books_change_log row per refund (table bank_sales_return, field refunded, row_id the sale ref, old the refund's source_ref, new the minor amount): no new table, no migration.
 * CARD      16-finance/README
 * A refund whose entry was REVERSED counts nothing (its amount is refundable again). A replay of the same client_ref posts nothing and writes no second row (postEntry answers it before `before`).
 * NAMED LIMITS: refunds posted before this shipped have no row, so a sale already over-refunded passes once · a credit note against the sale is not subtracted (no keyed customer credit-note kind on develop; a chit sale's till credit note is a party_item row
 * whose kind is not yet proved on a real ledger, SIT probe pending) · a refund that names no sale is refused (REFUND_NEEDS_SALE, lib/books-bank-return.js, 13 Dec 2026).
 */
const TABLE = 'bank_sales_return', FIELD = 'refunded';

/** minor units refunded from the bank against each of these sales (the lower-cased resolved refs): { ref: minor } (its unreversed refund entries only, each counted once); `exceptSourceRef`: the refund being judged (a replay of it must read as itself, never as one more) */
async function refundedOnSales(db, entity, saleRefs, exceptSourceRef) {
  const refs = (saleRefs || []).map((ref) => String(ref).toLowerCase()), sums = {};
  refs.forEach((ref) => { sums[ref] = 0; });
  if (!refs.length) return sums;
  const found = await db.query(
    `SELECT DISTINCT ON (l.old) l.row_id AS sale_ref, l.old AS source_ref, l.new AS minor FROM books_change_log l
      WHERE l.entity_id = $1 AND l.table_name = $2 AND l.field = $3 AND l.row_id = ANY($4::text[]) AND l.old <> $5
        AND NOT EXISTS (SELECT 1 FROM journal_entry j JOIN journal_entry r ON r.entity_id = j.entity_id AND r.reverses_entry_id = j.entry_id WHERE j.entity_id = $1 AND j.source_ref = l.old)
      ORDER BY l.old, l.id`, [entity, TABLE, FIELD, refs, String(exceptSourceRef || '')]);
  found.rows.forEach((row) => {
    const minor = Number(row.minor), key = String(row.sale_ref).toLowerCase();
    if (Number.isSafeInteger(minor) && minor > 0) sums[key] = (sums[key] || 0) + minor;
    else require('./logger').fellBack('refund cap: a refund row could not be read, it counts nothing', new Error(String(row.source_ref)));
  });
  return sums;
}

/** minor units refunded from the bank against ONE sale: the one-ref call of refundedOnSales */
async function refundedOnSale(db, entity, saleRef, exceptSourceRef) {
  return (await refundedOnSales(db, entity, [saleRef], exceptSourceRef))[String(saleRef).toLowerCase()];
}

/** what is left of a sale of `grossMinor` after `refundedMinor` went back (never below nothing): the ONE subtraction, the door's cap and the picker's refundable_minor both use it */
const leftOf = (grossMinor, refundedMinor) => Math.max(0, Number(grossMinor) - Number(refundedMinor || 0));

/** what is still refundable on a sale of `grossMinor` (never below nothing) */
const refundable = async (db, entity, saleRef, grossMinor, exceptSourceRef) => leftOf(grossMinor, await refundedOnSale(db, entity, saleRef, exceptSourceRef));

/**
 * the ONE cap: the refund may not take the total refunded past the sale. `sale` = { sale_ref, gross_minor, currency, shown(handle) → the sale's number as people read it }.
 * The words state the limit and name the bill by its number (Zoho Books refuses above the original invoice the same way, PM/LEADERS-CHECK-1213), the amount in the shop's currency (money-words, the one formatter); "this sale" when it has no number.
 */
async function refuseAbove(db, entity, sale, refundMinor, sourceRef) {
  const left = await refundable(db, entity, sale.sale_ref, sale.gross_minor, sourceRef);
  if (refundMinor <= left) return;
  const number = sale.shown ? await sale.shown(db) : null, named = number && number !== 'an earlier bill' ? number : 'this sale';
  throw require('./books-period').refuse('This refund is more than is left to refund on ' + named + ' (' + require('./money-words').moneyWords(left, sale.currency) + ' left). Nothing was posted.', 'REFUND_ABOVE_SALE');
}

/** the posting transaction's own step (opts.before): one refund per sale at a time, the cap read again on the transaction's own handle, then the row that records this refund */
function beforePost(entity, note, by) {
  return async (handle) => {
    await require('./xact-lock').lockKeys(handle, entity, ['bank_sales_return|' + String(note.sale_ref).toLowerCase()]);
    await refuseAbove(handle, entity, note, note.minor, note.source_ref);
    await require('./books-store').logChange(handle, entity, { by: by || null, table_name: TABLE, row_id: String(note.sale_ref).toLowerCase(), field: FIELD, old: note.source_ref, new: String(note.minor) });
  };
}

module.exports = { refundedOnSales, refundedOnSale, refundable, leftOf, refuseAbove, beforePost, TABLE, FIELD };
