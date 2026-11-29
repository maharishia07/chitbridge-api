'use strict';
/**
 * lib/books-narration.js — AU R8 (R5 #18): a narration is said in words, never with an id. THE ONE READER every screen's narration goes through.
 * OWNER     cb-accounting
 * RISK      money (what an auditor reads beside a posted figure; the stored narration is never edited: books are insert-only)
 * OWNS      wordsIn(handle, entity, texts) → Map(text → readable text) · inWords(text, map) · saidAll(handle, entity, rows, field) → rows' `field` replaced in place
 * CALLED BY routes/books.js (ledger lines, party statement, Day book, attention list)
 * CARD      14-accounting/README
 * FLOW      every uuid inside a narration → the number of the rail bill it names (books-store.billNos) → else the entry's own number → else "an earlier bill" (never the id)
 * WHY       the debit-note writer (books-bill-ref.shownRef, api #1496-era) says the bill's number from now on; entries posted before it hold the id in their stored words, so the reading side says it too.
 */
const UUID_G = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** the uuids a text holds, lower-cased */
const idsOf = (text) => (String(text || '').match(UUID_G) || []).map((id) => id.toLowerCase());
/** wordsIn(handle, entity, texts) → Map(id → its words): the bill number, else the entry number, else 'an earlier bill' */
async function namesOf(handle, entity, texts) {
  const ids = [...new Set((texts || []).flatMap(idsOf))], out = new Map();
  if (!ids.length) return out;
  const bills = await require('./books-store').billNos(handle, entity, ids);
  const left = ids.filter((id) => !bills[id]);
  const entries = left.length ? (await handle.query('SELECT entry_id, entry_no FROM journal_entry WHERE entity_id = $1 AND entry_id = ANY($2::uuid[])', [entity, left])).rows : [];
  const entryNo = new Map(entries.map((row) => [String(row.entry_id).toLowerCase(), row.entry_no]));
  ids.forEach((id) => out.set(id, bills[id] ? String(bills[id]) : entryNo.get(id) || 'an earlier bill'));
  return out;
}
/** the text with every id said in words (pure) */
const inWords = (text, names) => (text == null ? text : String(text).replace(UUID_G, (id) => (names && names.get(id.toLowerCase())) || 'an earlier bill'));
/** rows[field] said in words, ONE read for the whole page; rows without an id in their narration cost nothing */
async function saidAll(handle, entity, rows, field) {
  const names = await namesOf(handle, entity, rows.map((row) => row[field]));
  if (!names.size) return rows;
  rows.forEach((row) => { row[field] = inWords(row[field], names); });
  return rows;
}
module.exports = { namesOf, inWords, saidAll, idsOf };
