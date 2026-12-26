'use strict';
/**
 * lib/books-debit-check.js — B6-14: a debit note is raised only against a bill that is BOOKED for that supplier; a note above what the bill still owes keeps its excess as supplier credit (unpaid3).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      holds(entity, { supplier, against_ref, total_minor, currency }) → resolves { ref, shown, entry_ids }, or throws a refusal in words: DEBIT_NOTE_NO_BILL (no such booked bill of that supplier) (a note above the bill's open amount is not refused: the excess is supplier credit)
 * CALLED BY lib/books-manual.js BUILD.debit_note (the POST /events and /preview door)
 * CARD      14-accounting/README
 * FLOW      the supplier's party rows (books.partyItems, the same read Payables uses) ──▶ the engine's receivables.outstanding by ref ──▶ the bill's open figure (the note's excess over it stays as supplier credit)
 * Xero and QuickBooks take a supplier credit against a bill that exists and keep any amount above what it owes as a credit on the supplier. Nothing is added or rounded here.
 * ⚠️ Law is not a switch: this refuses a note that names nothing real, it changes no tax rule.
 */
const refuse = (words, code) => Object.assign(new Error(words), { code, refused: true });
/** is this party row the bill `ref` itself (a positive document of its own)? A row with no figure books nothing, as a nil one */
function booksTheBill(row, ref) {
  return String(row.ref) === ref && require('./books-money-ops').signMinor(row.amount_minor, { blank: 'zero' }) > 0; /* blank = nil: a party row without a figure is not a bill */
}
/** the bill `ref` among a supplier's rows (a positive document of its own), → its open minor figure, or null when the supplier holds no such bill */
function openOf(items, ref, receivables) {
  const own = (items || []).filter((row) => booksTheBill(row, ref));
  if (!own.length) return null;
  const carried = receivables.outstanding(items).by_ref[ref];
  return carried ? Math.abs(carried.outstanding_minor) : 0;
}
/** the supplier's rows and the bill a typed reference names among them → { items, ref, shown }, null when that party is not one of this shop's (the one reading: holds, books-rcm-note) */
async function billRead(entity, supplier, against_ref) {
  const books = require('./books'),
    typed = String(against_ref);
  return require('../db').withEntity(entity, async (handle) => {
    const on = await require('./books-store').partyOn(handle, entity, supplier);
    if (!(on && (on.customer || on.supplier))) return null;
    const items = await books.partyItems(handle, entity, supplier, (await books.controlOf(handle, entity, 'supplier')).account_id);
    const named = await require('./books-bill-ref').namedRef(handle, entity, items, typed);
    return { items, ref: named, shown: named ? await require('./books-bill-ref').shownRef(handle, entity, items, named) : typed }; /* AW-F-05 · AZ-F-03: the name the person gave → the ref the rows hold */
  });
}
/** resolves (with { ref: the ref the bill is held under, shown: its number as people read it }) when the note may be raised: the supplier is a party of this shop and the bill is booked with enough still open; otherwise a refusal in words (nothing posted) */
async function holds(entity, note) {
  const typed = String(note.against_ref);
  if (!Number.isFinite(note.total_minor)) throw refuse('The debit note has no total to check against bill ' + typed + '. Nothing was posted.', 'DEBIT_NOTE_NO_TOTAL'); /* MONEY-01 A9: an unknown total never passes (NaN > open is false) */
  const read = await billRead(entity, note.supplier, typed);
  if (!read) return; /* not a party of this shop: the writer's own 404 answers */
  const receivables = require('./books-engines').receivables(), ref = read.ref || typed, open = openOf(read.items, ref, receivables);
  if (open === null) throw refuse('There is no booked bill ' + typed + ' from that supplier in this shop, so a debit note cannot be raised against it. Give the number on the bill, the reference it was keyed with, or its entry number. Nothing was posted.', 'DEBIT_NOTE_NO_BILL');
  /* unpaid3 (decided by practice, 30 Nov): a note above what the bill still owes is NOT refused. The excess stays on the supplier's account as a credit (the bill's open figure goes below nil), as Xero and QuickBooks keep a supplier credit; the posting is the note's own total, nothing is cut or rounded here. */
  const entry_ids = read.items.filter((row) => booksTheBill(row, ref)).map((row) => row.entry_id).filter(Boolean); /* ACC-593: the entries that booked the bill */
  return { ref, shown: read.shown, entry_ids }; /* P2-12: the held ref links the note to its bill; `shown` is what the narration says */
}
module.exports = { holds, openOf, billRead };
