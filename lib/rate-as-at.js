// lib/rate-as-at.js — THE RATE OF A SHOPS OWN TAX SLAB AS AT A DAY: which saved version holds, and the words when none does.
// OWNS      which saved version of a shop's own tax rate holds on a day, the credit note's rate, and the refusals when there is none
// CALLED BY lib/tax-shelf.js (every door reads its rates there), lib/tax-lines.js, routes/catalogue.js and routes/chits.js
// FLOW      shelf rows with their saved versions + the shop's day ──▶ onDay() puts the version in force in `rules` ──▶ the doors resolve as always
// OWNER     cb-rail
// RISK      a bill at a rate that is not in force, or at no tax; a credit note at a rate its bill did not carry
// CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
'use strict';
const shopClock = require('./shop-clock');
const taxSlab = require('./tax-slab');
const CODE = 'TAX_RATE_STARTS_LATER';
const CREDIT_CODE = 'CREDIT_RATE_UNKNOWN';

const statedDay = (version) => String((version && version.rules && version.rules.effective_from) || '');
/** a saved version's rate and cess as the slab reader states them: a rate that states no cess has cess 0; a figure that is there and is no number is null (not known), never 0 */
function partsOf(version) {
  const read = taxSlab.slabOf({ id: 'saved', rules: (version && version.rules) || {} });
  return read.cess_unreadable ? { rate: read.rate, cess: null, cess_unreadable: true } : { rate: read.rate, cess: read.cess };
}
/** what a version charges, as words to compare: a figure that is not known keeps what was typed, so it never equals a 0 */
function chargeOf(version) {
  const rules = (version && version.rules) || {};
  const parts = partsOf(version);
  return JSON.stringify([parts.rate === null ? rules.rate : parts.rate, parts.cess === null ? rules.cess : parts.cess]);
}

/**
 * startOf(version, before, zone, beforeStart) → the day this version begins. The first: its own start day, else always (''). One that says the same day and charges the same as the version before (only a name or a code changed; the form sends everything back)
 * begins where that one began. Else its start day; with none, or with the day the version before already had while the charge changed, the day it was saved on the shop's calendar, or that day if it is still ahead.
 */
function startOf(version, before, zone, beforeStart) {
  const stated = statedDay(version);
  if (!before) return stated;
  const sameDay = stated === statedDay(before), sameCharge = chargeOf(version) === chargeOf(before);
  if (sameDay && sameCharge && beforeStart !== undefined) return beforeStart;
  const saved = shopClock.bizDay(version.at, zone);
  if (!stated) return saved;
  return sameDay && !sameCharge && stated < saved ? saved : stated;
}
/** startsOf(ordered, zone) → each version's start, oldest first */
function startsOf(ordered, zone) {
  const starts = [];
  ordered.forEach((version, at) => starts.push(startOf(version, ordered[at - 1], zone, starts[at - 1])));
  return starts;
}

/**
 * inForce(history, day, zone) → the version that holds on `day`, or null. A version that had not begun when a newer one was saved never comes into force;
 * of the others, the newest whose start day has come. definition_version is append-only by grant, so the history is whole.
 */
function inForce(history, day, zone) {
  const ordered = [...history].sort((one, two) => one.v - two.v);
  const starts = startsOf(ordered, zone);
  const replaced = (at) => ordered.slice(at + 1).some((newer) => starts[at] > shopClock.bizDay(newer.at, zone));
  for (let at = ordered.length - 1; at >= 0; at--) if (starts[at] <= day && !replaced(at)) return ordered[at];
  return null;
}

/** a rate's name with its figure made that of the rate in force: "GST 15%" saved for later is not printed beside today's 10 */
function nameOn(name, rules) {
  const { rate } = partsOf({ rules });
  return rate === null ? String(name || '') : String(name || '').replace(/\d+(\.\d+)?(?=\s*%)/, String(rate));
}

/** nextAfter(history, day, zone) → the next rate to take over after `day` ({ effective_from, rate, cess }) or null; the counter switches to it by itself, offline too */
function nextAfter(history, day, zone) {
  const starts = startsOf([...history].sort((one, two) => one.v - two.v), zone);
  for (const start of starts.filter((from) => from > day).sort()) {
    const held = inForce(history, start, zone);
    if (held && chargeOf(held) !== chargeOf(inForce(history, day, zone))) return { effective_from: start, ...partsOf(held) };
  }
  return null;
}

/** withNext(slabs, rows, day, zone) → the same indexed slabs, each with `next` where the shop has saved one */
function withNext(slabs, rows, day, zone) {
  for (const row of rows.filter((each) => each.kind === 'tax' && Array.isArray(each.history))) {
    const next = slabs.get(String(row.definition_id)) && nextAfter(row.history, day, zone);
    if (next) slabs.get(String(row.definition_id)).next = next;
  }
  return slabs;
}

/** the day a shelf judges rates on: what the caller handed in (a day, or (zone) → day), else today on the shop's calendar */
const dayFor = (given, zone) => (typeof given === 'function' ? given(zone) : given) || shopClock.today(zone);

/** onDay(rows, day, zone) → the shelf rows, each tax row's rules and name those in force on the day. A rate with no version in force keeps its current rules (it resolves `pending`). */
function onDay(rows, day, zone) {
  return rows.map((row) => {
    const held = row.kind === 'tax' && Array.isArray(row.history) ? inForce(row.history, day, zone) : null;
    if (!held) return row;
    const changed = chargeOf(held) !== chargeOf(row);
    return Object.assign({}, row, { rules: held.rules, name: changed ? nameOn(row.name, held.rules) : row.name });
  });
}

/** the refusal every door answers in words */
const refusal = (code, title, words) => Object.assign(new Error(words), { refused: true, status: 409, code, title });

/** resolved → resolved; a rate with no version in force on the day refuses the line in words (409): neither a later day's rate nor no tax at all. A buyer reads these words too, so they name no coming rate and no day. */
function refuseNotYet(resolved) {
  if (!resolved || !resolved.pending || resolved.rate === null || resolved.rate === undefined) return resolved;
  throw refusal(CODE, 'No tax rate for today', 'An item has no tax rate for today, so this was not made. Nothing was saved. The shop sets today’s rate in Setup, Taxes.');
}

const NOTE_PURPOSES = ['credit_note', 'debit_note'];
const unrated = (line) => line && line.gst_rate == null && line.rate == null;
const keyOf = (line) => String(line.item_id || line.name || line.particulars || '').trim().toLowerCase();

/** what a bill's line says about its tax, as words to compare; '' when it says nothing */
const taxSaid = (line) => (unrated(line) && !line.tax_kind && !line.nil_kind ? '' : JSON.stringify([unrated(line) ? null : chargeOf({ rules: { rate: line.gst_rate ?? line.rate, cess: line.cess_rate } }), line.tax_kind || null, line.nil_kind || null]));

/**
 * creditLines(lines, billLines) → a note's lines with no rate take what the same line says on its bill: its rate, or none (then with the bill's kind). A line not on the bill is left as it came,
 * and so is one the bill has twice at different rates, cess or kinds: the note cannot say which, so it is refused and no rate is picked for it.
 */
function creditLines(lines, billLines) {
  const billed = new Map(), twoWays = new Set();
  for (const line of (billLines || []).filter(Boolean)) {
    const key = keyOf(line), held = billed.get(key);
    if (held && taxSaid(held) && taxSaid(line) && taxSaid(held) !== taxSaid(line)) twoWays.add(key);
    if (!held || !unrated(line)) billed.set(key, line);
  }
  return lines.map((line) => (unrated(line) && billed.has(keyOf(line)) && !twoWays.has(keyOf(line)) ? Object.assign({}, line, answerOf(billed.get(keyOf(line)))) : line));
}

/** what a bill's line answers a note's line with; `bill_line` marks a line the bill has, so it is neither refused nor stamped from today */
const answerOf = (billed) => Object.fromEntries(['gst_rate', 'cess_rate', 'hsn', 'tax_kind', 'nil_kind'].filter((key) => billed[key] != null && billed[key] !== '').map((key) => [key, billed[key]]).concat([['bill_line', true]]));

/** a note never takes today's rate: a line its bill could not answer, and that states no tax of its own, is refused */
function refuseUnanswered(lines) {
  const at = lines.findIndex((line) => unrated(line) && !line.bill_line && !line.tax_kind && !line.nil_kind);
  if (at < 0) return lines;
  const name = String(lines[at].name || lines[at].particulars || 'line ' + (at + 1)).slice(0, 60);
  throw refusal(CREDIT_CODE, 'Bill rate not found', 'The tax rate on the bill for "' + name + '" could not be read, so the note was not made. Make the note from the bill itself.');
}

/** noteLines(lines, { purpose, business_json, entity, queryAs, today }) → another purpose: today's stamping (`today`); a credit or debit note: its bill's rates only, today's shelf never, else refused */
async function noteLines(lines, note) {
  if (!NOTE_PURPOSES.includes(note.purpose)) return note.today ? note.today(lines) : lines;
  const db = { query: (text, params) => note.queryAs(note.entity, text, params) };
  const bill = await require('./credit-original').billRowOf(db, note.entity, note.business_json).catch(require('./logger').orElse('rate-as-at: the bill a note names was not read', null));
  return refuseUnanswered(creditLines(lines, bill && bill.lines)).map(({ bill_line, ...line }) => line);
}

/** the day a document is dated, for tax-shelf: (zone) → the date on its face, else its billed moment on the shop's calendar; null = today (a note keeps its bill's rate) */
const dayOfDocument = (business, purpose) => (zone) => {
  const taxLines = require('./tax-lines');
  const invoice = business && business.invoice;
  return taxLines.documentDayOf({ doc_dtls: invoice && invoice.DocDtls }) || taxLines.billDayOf(business, purpose, null, zone);
};

/** startsLater(db, slabId, slab) → the rate a takeover would hand the citers has not begun on the calendar of the shop that owns `slabId` */
async function startsLater(db, slabId, slab) {
  if (!slab.effective_from) return false;
  const rateRow = await db.query('SELECT entity_id FROM definition WHERE definition_id = $1', [slabId]);
  const shop = rateRow.rows[0] && rateRow.rows[0].entity_id;
  const owner = await require('../db').queryAs(shop, 'SELECT country, timezone FROM identities WHERE identity_id = $1', [shop]);
  return String(slab.effective_from) > shopClock.today(owner.rows[0]);
}

module.exports = { CODE, CREDIT_CODE, startOf, inForce, nextAfter, withNext, dayFor, onDay, refuseNotYet, creditLines, noteLines, dayOfDocument, startsLater };
