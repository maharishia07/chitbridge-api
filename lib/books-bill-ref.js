'use strict';
/**
 * lib/books-bill-ref.js — AZ-F-03: THE NAMES A PERSON CALLS ONE BOOKED BILL BY, resolved to the reference its supplier rows hold
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      billWords(number, day) → the sentence's name for a bill from its own paper, never an id (pure) · shownRef(handle, entity, items, ref) → the bill's number as people read it (never a raw id) · namedRef(handle, entity, items, typed) → the ref of the supplier's bill that `typed` names, or null: the stored ref · ev:expense:<client_ref> (AW-F-05) · the entry's id · the entry's number (MJ/2026-27/000001) · the bill's own number (lib/bill-no.js, the ONE reader)
 * CALLED BY lib/books-debit-check.js (a debit note names its bill); lib/books.js writeStatus via heldBill (a dispute names its bill, ACC-414); the same answer Payables lists under
 * CARD      14-accounting/README
 * FLOW      typed → the stored ref's two spellings (no read) → an entry id (no read) → ONE read of the entries' numbers and ONE of the rail bills' numbers (books-store.billNos) → compared the way people read a number (billNoOf)
 * ⚠️ Money is never decided here: this only says WHICH bill; books-debit-check.openOf still says how much is open.
 */
const { billNoOf } = require('./bill-no');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** the refs of the supplier's own positive documents (bills), each with the entry that posted it */
const billsOf = (items) => {
  const seen = new Map();
  (items || []).forEach((row) => { if (Number(row.amount_minor) > 0 && !seen.has(String(row.ref))) seen.set(String(row.ref), row.entry_id || null); });
  return seen;
};
/** entry_id → entry_no for the bills' entries, one read */
async function entryNos(handle, entity, ids) {
  if (!ids.length) return {};
  const found = await handle.query('SELECT entry_id, entry_no FROM journal_entry WHERE entity_id = $1 AND entry_id = ANY($2::uuid[])', [entity, ids]);
  return Object.fromEntries(found.rows.map((row) => [row.entry_id, row.entry_no]));
}
const same = (one, other) => !!one && billNoOf({ bill_no: one }) === billNoOf({ bill_no: other });
/** the reference of the bill `typed` names among `items` (a supplier's party rows), or null; `typed` is as the person gave it */
async function namedRef(handle, entity, items, typed) {
  if (!billNoOf({ bill_no: typed })) return null;
  const bills = billsOf(items), refs = Array.from(bills.keys());
  const direct = refs.find((ref) => same(ref, typed) || same(ref, 'ev:expense:' + typed) || (UUID.test(typed) && bills.get(ref) === typed.toLowerCase()));
  if (direct) return direct;
  const numbers = await entryNos(handle, entity, Array.from(new Set(Array.from(bills.values()).filter(Boolean))));
  const railNos = await require('./books-store').billNos(handle, entity, refs);
  return refs.find((ref) => same(numbers[bills.get(ref)], typed) || same(railNos[ref], typed)) || null;
}
/**
 * P2-12 · shownRef(handle, entity, items, ref) → the words a person reads for the bill held under `ref`: its own number on the paper, else its entry number, else the ref when that is already readable;
 * NEVER the raw id a rail bill is held under (the narration of a debit note read "against bill 24db6514-..."). The ONE reverse of namedRef: the bill is the same, only said the way people call it.
 */
async function shownRef(handle, entity, items, ref) {
  if (!UUID.test(String(ref))) return String(ref).replace(/^ev:expense:/, '');
  const entryId = billsOf(items).get(String(ref)), railNos = await require('./books-store').billNos(handle, entity, [String(ref)]);
  if (railNos[ref]) return String(railNos[ref]);
  const numbers = entryId ? await entryNos(handle, entity, [entryId]) : {};
  return numbers[entryId] || UNNAMED_BILL; /* never the id itself, even when nothing names the bill */
}
const UNNAMED_BILL = 'an earlier bill';
/** shownBill(...) → the bill as a phrase a sentence can follow "against" with: "bill INV-7", or "an earlier bill" when nothing names it (never "bill an earlier bill") */
async function shownBill(handle, entity, items, ref) {
  const said = await shownRef(handle, entity, items, ref);
  return said === UNNAMED_BILL ? said : 'bill ' + said;
}
/** refWords(ref) → a bill's ref as a sentence says it: the ref when it reads as a number, "with no number" when it is an id (a bill sent with no number is held under its chit id): "bill with no number", "Credit note with no number" */
const refWords = (ref) => (ref && !UUID.test(String(ref)) ? String(ref) : 'with no number');
/**
 * billWords(number, day) → how a sentence names a bill from its own paper: "Bill INV-7"; a bill with no number (or a number that is an id) is "A bill without a number" (plus "dated <day>" when the day is known) — never its id.
 * PURE (no read): the tax copy has the bill's own fields in hand; shownRef is the same promise for a bill known only by the ref the books hold it under.
 */
const billWords = (number, day) => (number && !UUID.test(String(number)) ? 'Bill ' + number : 'A bill without a number' + (day ? ' dated ' + day : ''));
/**
 * ACC-414: the bill of this party that a dispute names: the id it is held under or the number on the paper (namedRef, the ONE reader Payables and debit notes use).
 * An unknown name (or another party's bill) is 404 BOOKS_NOT_FOUND; holding a bill with nothing open is 400 BOOKS_BAD_REQUEST; releasing a hold needs only that the bill is this party's.
 */
async function heldBill(handle, entity, entryEvent, acct) {
  const books = require('./books'), refuse = (words, code) => Object.assign(new Error(words), { code, refused: true });
  const typed = String(entryEvent.against_ref);
  const items = await books.partyItems(handle, entity, entryEvent.party, acct.account_id);
  const ref = await namedRef(handle, entity, items, typed);
  if (!ref) throw refuse('There is no bill ' + typed + ' of this party in this shop. Give the number on the bill or its reference. Nothing was changed.', 'BOOKS_NOT_FOUND');
  if (entryEvent.status === 'disputed' && !(require('./books-debit-check').openOf(items, ref, require('./books-engines').receivables()) > 0)) throw refuse('Bill ' + typed + ' is already settled, so there is nothing to hold. Nothing was changed.', 'BOOKS_BAD_REQUEST');
  return ref;
}
module.exports = { namedRef, shownRef, shownBill, refWords, billWords, heldBill };
