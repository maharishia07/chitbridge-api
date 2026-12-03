'use strict';
/**
 * lib/tax-id-shape.js — W-34 (Walk 2 Dec 2026): a pack's tax number is checked AT ENTRY with a message that names what is wrong.
 * OWNER     cb-country
 * CARD      15-tax-and-country-packs/country-setup-and-country-lab
 * RISK      money
 * OWNS      shapeOf(pack) → { length (the longest), numeric, min? (only where the pack takes a range: NZ IRD 8 or 9) } | null (read from the pack's taxId: `format` when the pack carries one, else the "NN digits" its own hint states); explain(shape, typed, word) → the sentence or null
 * CALLED BY lib/profile.taxIdRefusal (the one server check, every writer of the number) · lib/country-setup.countries() (serves `tax.id_shape` so the web explains the same way)
 * FLOW      pack.taxId → shapeOf → explain: "Only digits. 'ep' isn't allowed" · "11 digits needed, 9 typed" → then the pack's own check (checksum: ABN modulus 89, TRN, GSTIN) says the rest
 * GAP       the packs carry no machine `taxId.format` yet: the shape is read from the hint ("ABN · 11 digits"). When engines adds `format { length, numeric }`, shapeOf reads it first (already does). Spaces and dashes are ignored, as the packs' own checks do.
 */
/** the typed number without the spaces and dashes the packs' own checks ignore */
const cleaned = (typed) => String(typed == null ? '' : typed).replace(/[\s-]/g, '');

/** the pack's number shape { length, numeric } from its `format`, else from the "NN digits" its hint states; null when it states none */
function shapeOf(pack) {
  const id = pack ? require('./country').taxId(pack) : null;
  if (!id) return null;
  if (id.format && Number(id.format.length) > 0) return { length: Number(id.format.length), numeric: id.format.numeric === true };
  const said = /(?:(\d{1,3})\s+or\s+)?(\d{1,3})\s+digits/i.exec(String(id.hint || ''));
  if (!said) return null;
  const longest = Number(said[2]), shortest = said[1] ? Number(said[1]) : longest;
  return shortest < longest ? { length: longest, min: shortest, numeric: true } : { length: longest, numeric: true };
}
/** the sentence for what is wrong with a typed number, or null when its shape is right (the pack's checksum is asked after this) */
function explain(shape, typed) {
  const text = cleaned(typed);
  if (!shape || !text) return null;
  if (shape.numeric) {
    const wrongChars = [...new Set(text.replace(/\d/g, '').split(''))];
    if (wrongChars.length) return 'Only digits. ' + wrongChars.map((char) => "'" + char + "'").join(', ') + (wrongChars.length > 1 ? " aren't" : " isn't") + ' allowed.';
  }
  const shortest = shape.min || shape.length; /* a pack that takes a range (NZ IRD: 8 or 9) says both */
  if (text.length < shortest || text.length > shape.length) return (shortest < shape.length ? shortest + ' or ' + shape.length : shape.length) + ' digits needed, ' + text.length + ' typed.';
  return null;
}
/** the sentence for what is wrong with a typed number under this pack's shape, or null (the one call taxIdRefusal makes) */
function whyNot(pack, typed) {
  return explain(shapeOf(pack), typed);
}
/** the pack's words for a number that is wrong: its shape first, then its own checksum (ABN modulus 89, TRN), then the column's length; null when it is fine */
function whyBad(pack, typed, normalized) {
  const shapeWhy = whyNot(pack, typed);
  if (shapeWhy) return shapeWhy;
  const id = pack ? require('./country').taxId(pack) : null;
  const checked = id && id.check ? id.check(typed) : null;
  if (checked && !checked.ok) return checked.why || 'That tax number does not check out.';
  return normalized && normalized.length > COLUMN_LENGTH ? 'That tax number is too long: it takes up to ' + COLUMN_LENGTH + ' letters and digits.' : null; /* AE-F-02: the column holds 15 characters */
}
const COLUMN_LENGTH = 15;
module.exports = { shapeOf, explain, whyNot, whyBad };
