'use strict';
/**
 * lib/bill-no.js — THE ONE READER OF THE NUMBER A BILL CARRIES (AS critic 1129; widened from books-hooks' billNoOf, which moved here so books-hooks holds its size row)
 * OWNS      billNoRawOf (the number as typed) · billNoOf (the same, compared the way people read it: case and spaces aside) · BILL_NO_FIELDS · refWithoutParty / numbersInRefs (the number a typed document's books reference carries)
 * OWNER     cb-accounting with cb-rail
 * FLOW      a document (business_json) ──> first of BILL_NO_FIELDS that is present ──> trimmed text ──> billNoOf: spaces dropped, upper-case
 * CARD      14-accounting/books-posting
 * RISK      money
 * CALLED BY lib/books-hooks.js (a booked receipt against an invoice) · lib/rail-invoice-number.js (the send door's number step)
 * RULE      bill_no, else printed_as (the number the server stamped), else invoice_no (the field id of lib/forms.js and of the move-in rows), else doc_no. Never a second list of these fields.
 */
const BILL_NO_FIELDS = ['bill_no', 'printed_as', 'invoice_no', 'doc_no'];

/** the number a document carries, as typed (trimmed); '' when it carries none */
function billNoRawOf(business) {
  const held = business && typeof business === 'object' ? business : {};
  for (const field of BILL_NO_FIELDS) {
    const given = held[field];
    if ((typeof given === 'string' && given.trim()) || typeof given === 'number') return String(given).trim();
  }
  return '';
}
/** a bill number compared the way people read it: case and spaces aside; '' when none */
const billNoOf = (business) => billNoRawOf(business).replace(/ +/g, '').toUpperCase();

/* A typed document is held under its number; a second party's same number is held under `<number>:<party id>` (lib/books planItems), and one with no number under a wire key */
const PARTY_TAIL = /:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WIRE_REF = /^(ev|pay|wo):/;
const ID_REF = /^[0-9a-f-]{36}$/i;
const WIRE_WITHOUT_KEY = /^(ev(:[a-z_]+)?|pay|wo)$/; /* a wire key that is itself an id is not a party: nothing is cut */
/** the reference a books row is held under, without the party it was told apart by */
const refWithoutParty = (ref) => {
  const held = String(ref),
    base = held.replace(PARTY_TAIL, '');
  return WIRE_WITHOUT_KEY.test(base) ? held : base;
};
/** { ref → the number it carries in itself } for the refs that are a typed number; an id or a wire key carries none and is left out */
const numbersInRefs = (refs) =>
  Object.fromEntries(
    (refs || [])
      .map((ref) => [String(ref), refWithoutParty(ref)])
      .filter(([, base]) => base && !ID_REF.test(base) && !WIRE_REF.test(base))
  );

module.exports = { billNoRawOf, billNoOf, BILL_NO_FIELDS, refWithoutParty, numbersInRefs };
