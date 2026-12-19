'use strict';
/**
 * lib/books-sale-read.js — THE BATCH READS OF A SALE'S OWN FACTS (the owner, 13 Dec 2026: a refund returns the ORIGINAL sale, so its day and its invoice lines are read, never typed).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      entryDayOf (the one-entry call) · entryDaysOf (the posting day of each of these entries, ONE query) · invoicesOfChits (the invoice each of these chits carries, ONE query)
 * CALLED BY lib/books-bank-return.js salesOf (the one reader of a sale for the bank refund door AND the refund picker) · lib/books-store.js entryDayOf (its one-entry call)
 * FLOW      ids → one SELECT each → { lower-cased id: value }; an id nothing holds is absent. Nothing is written.
 * CARD      16-finance/README
 */
const lowered = (ids) => Array.from(new Set((ids || []).filter(Boolean).map((id) => String(id).toLowerCase())));

/** the day each entry posted (its posting_date, the day the tax rate is judged on) → { entry_id: 'YYYY-MM-DD' }; ONE trip whatever the number of entries */
async function entryDaysOf(db, e, entryIds) {
  const ids = lowered(entryIds), days = {};
  if (!ids.length) return days;
  const found = await db.query(`SELECT entry_id::text AS entry_id, to_char(posting_date, 'YYYY-MM-DD') AS day FROM journal_entry WHERE entity_id = $1 AND entry_id = ANY($2::uuid[])`, [e, ids]);
  found.rows.forEach((row) => { days[String(row.entry_id).toLowerCase()] = row.day; });
  return days;
}

/** the invoice (business_json.invoice: its ItemList lines and `_cb.kinds`) each chit carries → { chit_id: invoice }; a chit with no invoice is absent. ONE trip */
async function invoicesOfChits(db, e, chitIds) {
  const ids = lowered(chitIds), invoices = {};
  if (!ids.length) return invoices;
  const found = await db.query(`SELECT chit_id::text AS chit_id, business_json->'invoice' AS invoice FROM chit_header WHERE entity_id = $1 AND chit_id = ANY($2::uuid[]) AND business_json->'invoice' IS NOT NULL`, [e, ids]);
  found.rows.forEach((row) => { invoices[String(row.chit_id).toLowerCase()] = row.invoice; });
  return invoices;
}

/** the day one entry posted (its posting_date, the day the tax rate is judged on): 'YYYY-MM-DD', or null for no such entry (books-store re-exports it as entryDayOf) */
async function entryDayOf(db, e, entryId) {
  return (await entryDaysOf(db, e, [entryId]))[String(entryId).toLowerCase()] || null;
}
module.exports = { entryDaysOf, entryDayOf, invoicesOfChits };
