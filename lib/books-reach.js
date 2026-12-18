'use strict';
/**
 * lib/books-reach.js — HOW FAR THE BOOKS REACH (FW-09, walk 18 Dec 2026): the day of the newest posted entry.
 * OWNER     cb-reports
 * RISK      low (a date, no money)
 * OWNS      newestEntryDay(db, entity)
 * CALLED BY lib/books-mis.js read (GET /overview `books_through`, the Overview's "Books in to"); tests/fw07-chit-document.test.cjs
 * FLOW      the shop's journal_entry rows (an opening balance is no activity) → the latest posting_date as 'YYYY-MM-DD', or null
 * CARD      28-platform-and-operations/home-facts
 * ⭐ ONE answer to "books in to": the figures beside it can run to today, the sales to the last sale; this says where the books themselves stop.
 */
/** the day of the newest posted entry of the books, or null when there is none */
async function newestEntryDay(db, entity) {
  const found = await db.query('SELECT max(h.posting_date)::text AS day FROM journal_entry h WHERE h.entity_id = $1 AND h.is_opening IS NOT TRUE', [entity]);
  return (found.rows[0] && found.rows[0].day) || null;
}
module.exports = { newestEntryDay };
