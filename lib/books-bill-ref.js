'use strict';
/**
 * lib/books-bill-ref.js — AZ-F-03: THE NAMES A PERSON CALLS ONE BOOKED BILL BY, resolved to the reference its supplier rows hold
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      billWords(number, day) → the sentence's name for a bill from its own paper, never an id (pure) · shownRef(handle, entity, items, ref) → the bill's number as people read it (never a raw id) · shownRefs(handle, entity, items, refs?) → the same for many bills in two reads (the dues rows' bill_no) · namedRef(handle, entity, items, typed) → the ref of the supplier's bill that `typed` names, or null: the stored ref · ev:expense:<client_ref> (AW-F-05) · the entry's id · the entry's number (MJ/2026-27/000001) · the bill's own number (lib/bill-no.js, the ONE reader)
 * CALLED BY lib/books-debit-check.js (a debit note names its bill); lib/books.js writeStatus via heldBill (a dispute names its bill, ACC-414) and refuseReleaseUnderDispute (a hand Release under an open rail dispute is refused); the same answer Payables lists under
 * CARD      14-accounting/README
 * FLOW      typed → the stored ref's two spellings (no read) → an entry id (no read) → ONE read of the entries' numbers and ONE of the rail bills' numbers (books-store.billNos) → compared the way people read a number (billNoOf)
 * ⚠️ Money is never decided here: this only says WHICH bill; books-debit-check.openOf still says how much is open.
 */
const { billNoOf, refWithoutParty } = require('./bill-no');
const KEYED_REF = /^ev:[a-z_]+:/;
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
/** the entry number of each keyed ref ('ev:<kind>:<client key>': the source_ref of the entry a typed document posted): the one number such a document has when it was given none */
async function keyedEntryNos(handle, entity, refs) {
  if (!refs.length) return {};
  const found = await handle.query('SELECT source_ref, entry_no FROM journal_entry WHERE entity_id = $1 AND source_ref = ANY($2::text[])', [entity, refs]);
  return Object.fromEntries(found.rows.map((row) => [row.source_ref, row.entry_no]));
}
const same = (one, other) => !!one && billNoOf({ bill_no: one }) === billNoOf({ bill_no: other });
/** the reference of the bill `typed` names among `items` (a supplier's party rows), or null; `typed` is as the person gave it */
async function namedRef(handle, entity, items, typed, picked) {
  if (!billNoOf({ bill_no: typed })) return null;
  const bills = billsOf(items), refs = Array.from(bills.keys());
  /* a reference the books gave out, sent back exactly, is that bill; a typed number two bills carry is asked about (books-bill-twins.askWhich). `picked`: the caller sends a row's own reference */
  if (refs.includes(typed) && (picked || refWithoutParty(typed) !== typed || UUID.test(typed))) return typed;
  const asked = await require('./books-bill-twins').askWhich(handle, entity, items, typed);
  if (asked) return asked;
  const direct = refs.find((ref) => same(refWithoutParty(ref), typed) || same(refWithoutParty(ref), 'ev:expense:' + typed) ||(UUID.test(typed) && bills.get(ref) === typed.toLowerCase()));
  if (direct) return direct;
  const numbers = await entryNos(handle, entity, Array.from(new Set(Array.from(bills.values()).filter(Boolean))));
  const railNos = await require('./books-store').billNos(handle, entity, refs);
  return refs.find((ref) => same(numbers[bills.get(ref)], typed) || same(railNos[ref], typed)) || null;
}
/**
 * FIN-173 · shownRefs(handle, entity, items, refs?) → { [ref]: the number people read | null } for MANY bills at once: ONE read of the rail bills' numbers (books-store.billNos) and ONE of the entries' numbers, however many refs (none per row).
 * A ref a person typed reads as itself; a keyed ref ('ev:<kind>:<key>') says its key without the wire prefix; a rail bill is its own paper's number, else its entry number; a bill nothing names is null — NEVER an id.
 * `refs` default: every bill (positive document) of `items`; `known` = the rail bills' numbers already read by the caller (then only the entry numbers are read, at most one trip). The ONE reader: shownRef (one bill, a sentence) and the dues rows' bill_no both come from here.
 */
async function shownRefs(handle, entity, items, refs, known) {
  const entries = billsOf(items), wanted = Array.from(new Set((refs || Array.from(entries.keys())).map(String)));
  const ofIds = wanted.filter((ref) => UUID.test(refWithoutParty(ref))), ids = Array.from(new Set(ofIds.map(refWithoutParty)));
  const railNos = known || (ids.length ? await require('./books-store').billNos(handle, entity, ids) : {}); /* `known`: the paper numbers the caller already read (proposeFor, party bills) — no second read of them */
  const entryIds = Array.from(new Set(ofIds.filter((ref) => !railNos[refWithoutParty(ref)] && entries.get(ref)).map((ref) => entries.get(ref))));
  const numbers = await entryNos(handle, entity, entryIds), keyedNos = await keyedEntryNos(handle, entity, wanted.map(refWithoutParty).filter((ref) => KEYED_REF.test(ref)));
  const said = {};
  wanted.forEach((ref) => {
    const base = refWithoutParty(ref);
    const own = UUID.test(base) ? railNos[base] || numbers[entries.get(ref)] : KEYED_REF.test(base) ? keyedNos[base] : base; /* a keyed ref ('ev:<kind>:<client key>') with no number of its own: never the client key (it showed as "web-..."), its entry number, else null */
    said[ref] = own && !UUID.test(String(own)) ? String(own) : null;
  });
  return said;
}
/**
 * P2-12 · shownRef(handle, entity, items, ref) → the words a person reads for the bill held under `ref`: its own number on the paper, else its entry number, else the ref when that is already readable;
 * NEVER the raw id a rail bill is held under (the narration of a debit note read "against bill 24db6514-..."). The ONE reverse of namedRef: the bill is the same, only said the way people call it (shownRefs, for one).
 */
async function shownRef(handle, entity, items, ref) {
  return (await shownRefs(handle, entity, items, [ref]))[String(ref)] || UNNAMED_BILL; /* never the id itself, even when nothing names the bill */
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
  const ref = await namedRef(handle, entity, items, typed, true); /* the Hold button sends the row's own reference */
  if (!ref) throw refuse('There is no bill ' + typed + ' of this party in this shop. Give the number on the bill or its reference. Nothing was changed.', 'BOOKS_NOT_FOUND');
  if (entryEvent.status === 'disputed' && !(require('./books-debit-check').openOf(items, ref, require('./books-engines').receivables()) > 0)) throw refuse('Bill ' + typed + ' is already settled, so there is nothing to hold. Nothing was changed.', 'BOOKS_BAD_REQUEST');
  return ref;
}
/**
 * DISHOLD (the owner, 24 Dec 2026): a hand Release cannot lift a hold the RAIL placed. Asked by writeStatus right after it wrote an `undisputed` row, in the same transaction: when the
 * engine's one flag still reads disputed (the open rail dispute's derived row is read last, lib/books-rail-held.js), the write is refused 409 BOOKS_CONFLICT and rolls back with it,
 * so the screen never says "Released — payable again" about a bill Pay still refuses. No second check: the same rows, the same flag.
 */
async function refuseReleaseUnderDispute(handle, entity, entryEvent, acct, ref) {
  if (entryEvent.status !== 'undisputed') return;
  const items = await require('./books').partyItems(handle, entity, entryEvent.party, acct.account_id);
  const bill = require('./books-engines').receivables().outstanding(items).by_ref[ref];
  if (!bill || !bill.disputed) return;
  const said = await shownBill(handle, entity, items, ref); /* "bill INV-7", or "an earlier bill": never an id */
  throw Object.assign(new Error(said.charAt(0).toUpperCase() + said.slice(1) + ' is in an open dispute, so it stays held. Resolve the dispute to release it. Nothing was changed.'), { code: 'BOOKS_CONFLICT', status: 409 }); /* no `refused` mark: the books' answer table reads 409 as BOOKS_CONFLICT (lib/books-contract.js) */
}
module.exports = { namedRef, shownRef, shownRefs, shownBill, refWords, billWords, heldBill, refuseReleaseUnderDispute };
