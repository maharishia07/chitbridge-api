// @stage poc
// CARD  21-compliance-attestation-and-trade/README
/**
 * lib/item-sales.js — what each item sold, read from the stock movement log.
 * OWNS      soldByItem: the ONE per-item sales reader (the risk rows: Operations and Market).
 * CALLED BY lib/risk-operations.js
 * FLOW      stock movements of the shop ──▶ soldByItem ──▶ one figure an item
 * OWNER     cb-compliance
 * RISK      a wrong "sold nothing" sends the owner after the wrong item
 * RULES     What is counted: a movement exists for a counter bill, a despatch note and a credit note (lib/stock-from-chit). A typed or bank
 *           sale, an invoice or an app order with no despatch leaves none, and a voided sale is not put back: say "counter sale or
 *           despatch", never "sold nothing". The day is the SERVER's receipt of the bill, in the shop's zone (an offline bill counts on
 *           the day it synced). One item's movements are all in one unit (another unit is refused at posting, so never summed).
 */
'use strict';
const books = require('./books-hooks');
const followups = require('./crm-followups');
const Stock = require('./inventory');

/**
 * soldByItem(entity_id, itemIds|null, { from, to }, withEntity) → Map(item_id → { unit, quantity, last_sold })
 *   from/to   'YYYY-MM-DD' shop days, both inside; quantity = sold less returned in that range (0 when none)
 *   last_sold the shop day of the newest sale at any time (null: only returns); an item with no sale or return at all is absent.
 */
async function soldByItem(entity_id, itemIds, range, withEntity) {
  const zone = await withEntity(entity_id, (db) => followups.zoneOfShop(db, entity_id));
  const since = books.dayBounds(range.from, zone).from;
  const until = books.dayBounds(range.to, zone).to;
  const result = await withEntity(entity_id, (db) =>
    db.query(
      `SELECT item_id::text AS item_id, max(unit) AS unit,
              -COALESCE(sum(qty) FILTER (WHERE at >= $3::timestamptz AND at < $4::timestamptz), 0) AS quantity,
              max(at) FILTER (WHERE reason = 'sale') AS last_at
         FROM stock_movement
        WHERE entity_id = $1 AND reason IN ('sale', 'sale_return') AND ($2::text[] IS NULL OR item_id::text = ANY($2::text[]))
        GROUP BY item_id`,
      [entity_id, itemIds ? itemIds.map(String) : null, since, until]
    )
  );
  return new Map(
    result.rows.map((row) => [row.item_id, { unit: row.unit || null, quantity: Stock.q3(Number(row.quantity)), last_sold: row.last_at ? books.dayOf(row.last_at, zone) : null }])
  );
}

module.exports = { soldByItem };
