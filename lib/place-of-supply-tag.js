'use strict';
/**
 * lib/place-of-supply-tag.js — the place of supply a money-in entry was posted under, kept with the entry (L1-INV-POS, the owner 13 Dec 2026: an assumed place posts without a tap, so the books store that it was assumed)
 * OWNER     cb-accounting
 * RISK      tax: the tag is the audit of a place the shop's default chose, not the customer
 * OWNS      store(handle, entity, entryId, event) → writes the tag row · tagsOf(db, entity, entryIds) → Map(entry_id → { state, source, assumed }) · tagOfEntry(entity, entryId) → the ONE entry's stored tag or null (a replay's answer, and the place a keyed-invoice replay keeps) · answerPlace(out, entity, rebuilt, duplicateOf) → sets the place an answer carries (lib/books-manual.js post and preview)
 * CALLED BY lib/books.js writeJournal (store, in the SAME transaction as the entry: a rolled-back post leaves no tag) · the web reads the tag back through tagsOf
 * FLOW      event.place_of_supply (derived by buyer-state.placeOfSupplyOf, never the client's source/assumed) ──▶ one books_change_log row (table journal_entry, field place_of_supply, new = {v:1,state,source,assumed}) ──▶ tagsOf
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⭐ No new column, no migration: books_change_log is the existing append-only trail (as books-evidence-attach). The tag is a point-in-time fact of THIS entry: a replay of the same client_ref keeps the first one; a correction is a new entry with its own tag.
 */
const TABLE = 'journal_entry', FIELD = 'place_of_supply';

/** the tag row of an event that carries a derived place; nothing when it carries none (a border pack, an unregistered shop) */
async function store(handle, entity, entryId, event) {
  const place = event && event.place_of_supply;
  if (!place || !place.state) return;
  const note = JSON.stringify({ v: 1, state: String(place.state), source: place.source, assumed: place.assumed === true });
  await require('./books-store').logChange(handle, entity, { by: event.by || null, table_name: TABLE, row_id: entryId, field: FIELD, old: null, new: note });
}

/** the tags of these entries → Map(entry_id → { state, source, assumed }); an entry with no tag is not in the Map */
async function tagsOf(db, entity, entryIds) {
  const out = new Map();
  if (!entryIds.length) return out;
  const found = await db.query(`SELECT row_id, new FROM books_change_log WHERE entity_id = $1 AND table_name = $2 AND field = $3 AND row_id = ANY($4::text[]) ORDER BY id`, [entity, TABLE, FIELD, entryIds.map(String)]);
  found.rows.forEach((row) => { const tag = JSON.parse(row.new); out.set(String(row.row_id), { state: tag.state, source: tag.source, assumed: tag.assumed === true }); });
  return out;
}

/** the stored tag of ONE entry (own read), or null when it has none: what a duplicate answer says, never a place rebuilt from the resent body */
async function tagOfEntry(entity, entryId) {
  const found = await require('../db').withEntity(entity, (handle) => tagsOf(handle, entity, [String(entryId)]));
  return found.get(String(entryId)) || null;
}

/** the place an answer carries: the rebuilt one for a new entry; for a DUPLICATE the entry's own stored tag (never the resent body's), and no key at all when nothing is stored */
async function answerPlace(out, entity, rebuilt, duplicateOf) {
  const place = duplicateOf ? await tagOfEntry(entity, duplicateOf) : rebuilt;
  if (place) out.place_of_supply = place; else delete out.place_of_supply;
}

module.exports = { store, tagsOf, tagOfEntry, answerPlace };
