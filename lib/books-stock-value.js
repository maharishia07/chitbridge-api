/**
 * lib/books-stock-value.js — the stock ledger's quantities, valued for the closing-stock entry (extracted from books-period.js, W-32 readability; behaviour unchanged)
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      ledgerValue(handle, entity, shop, date, refuse): the value of the shelf at the end of a day from the stock ledger, refused in words (and named) when it cannot be valued
 * CALLED BY books-period.js (the closing-stock entry, mode 'automatic')
 * FLOW      stock-store.asAt (weighted average, the log wins) ──▶ the shelf ──▶ refuseUnvaluableStock (missing · empty · does not replay · below zero · uncosted) ──▶ { value, lines, movements }
 * CARD      16-finance/month-and-year-end
 */
'use strict';

/** the shelf the stock ledger read, refused in words when it cannot be valued: a record that does not replay, a count below zero, an item that came in with no cost (each names its items) */
async function refuseUnvaluableStock(handle, entity, shelf, date, refuse) {
  const named = async (ids) => {
    const result = await handle.query(require('./catalogue-read').ITEM_NAMES_SQL, [entity, ids.slice(0, 20)]);
    const by = new Map(result.rows.map((x) => [x.id, x.name]));
    return ids.slice(0, 20).map((id) => by.get(id) || 'item ' + id.slice(0, 8));
  };
  const fail = async (ids, code, suffix) => {
    const items = await named(ids);
    const e = refuse(items.join(', ') + suffix, code);
    e.items = items;
    throw e;
  };
  if (shelf.unreadable.length)
    await fail(
      shelf.unreadable,
      'STOCK_UNREADABLE',
      ': the stock record does not add up (a movement in another unit), so it cannot be valued. Count ' +
        (shelf.unreadable.length === 1 ? 'it' : 'them') +
        ', or enter the value by hand.'
    );
  if (shelf.below_zero.length)
    await fail(
      shelf.below_zero,
      'STOCK_BELOW_ZERO',
      ' went below zero by ' + date + ' — the shelf is unknown. Count ' + (shelf.below_zero.length === 1 ? 'it' : 'them') + ', or enter the value by hand.'
    );
  if (shelf.uncosted.length)
    await fail(
      shelf.uncosted,
      'STOCK_UNCOSTED',
      ' came in with no cost, so the ledger cannot value ' + (shelf.uncosted.length === 1 ? 'it' : 'them') + '. Record the cost, or enter the value by hand.'
    );
}
/**
 * ⭐⭐ THE LEDGER'S QUANTITIES, VALUED (T1-INV, 2026-10-14). The refusal used to say quantities are not kept — the shop's own
 * ledger (stock_movement → stock_balance) has kept them since b214. So 'automatic' replays it up to the END of the shop's day
 * (stock-store.asAt: weighted average, the log wins) and refuses ONLY when something is truly missing, NAMING it:
 *   STOCK_LEDGER_MISSING  the ledger is not on this server (b214 not run)
 *   STOCK_LEDGER_EMPTY    nothing received or sold up to the date
 *   STOCK_BELOW_ZERO      products sold beyond what was received — the shelf is unknown until counted
 *   STOCK_UNCOSTED        products on hand that came in with no cost — no value to put on them
 *   STOCK_UNREADABLE      products whose record does not replay (a movement the engine refuses) — the value would be short
 */
async function ledgerValue(handle, entity, shop, date, refuse) {
  const stock = require('./stock-store');
  if (!(await require('./schema').hasTable('stock_movement')))
    throw refuse(
      "The stock ledger is not set up on this server yet, so there are no quantities to value. Enter the value by hand ('manual').",
      'STOCK_LEDGER_MISSING'
    );
  const until = require('./books-hooks').dayBounds(date, shop).to;
  /* R104: a dish made to order is not counted (lib/stocked), so it is not in `below_zero` and a tiffin shop can value from the ledger; the value is unchanged */
  const shelf = await stock.asAt(entity, (e, fn) => fn(handle), until, { counted_only: true });
  if (!shelf.movements)
    throw refuse(
      'Nothing was received or sold up to ' + date + ', so the stock ledger has nothing to value. Receive the stock, or enter the value by hand.',
      'STOCK_LEDGER_EMPTY'
    );
  await refuseUnvaluableStock(handle, entity, shelf, date, refuse);
  return { value: shelf.value, lines: shelf.rows.filter((x) => x.qty > 0).length, movements: shelf.movements };
}

module.exports = { ledgerValue, refuseUnvaluableStock };
