// lib/rate-as-at.js — THE RATE OF A SHOPS OWN TAX SLAB AS AT A DAY: which saved version holds, and the words when none does.
// OWNS      which saved version of a shop's own tax rate holds on a day, the credit note's rate, and the refusals when there is none
// CALLED BY lib/tax-shelf.js (every door reads its rates there), lib/tax-lines.js, routes/catalogue.js and routes/chits.js
// FLOW      shelf rows with their saved versions + the shop's day ──▶ onDay() puts the version in force in `rules` ──▶ the doors resolve as always
// OWNER     cb-rail
// RISK      a bill at a rate that is not in force, or at no tax; a credit note at a rate its bill did not carry
// CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
'use strict';
const shopClock = require('./shop-clock');
const CODE = 'TAX_RATE_STARTS_LATER';
const CREDIT_CODE = 'CREDIT_RATE_UNKNOWN';

const statedDay = (version) => String((version && version.rules && version.rules.effective_from) || '');
const chargeOf = (version) => [version && version.rules && version.rules.rate, (version && version.rules && version.rules.cess) || 0].map(Number).join('/');

/**
 * startOf(version, before, zone) → the day this version begins. The first: its own start day, else always (''). A later one: its start day; with none, or with
 * the day the version before already had (the form sends it back) while the charge changed, the day it was saved on the shop's calendar, or that day if it is still ahead.
 */
function startOf(version, before, zone) {
  const stated = statedDay(version);
  if (!before) return stated;
  const saved = shopClock.bizDay(version.at, zone);
  if (!stated) return saved;
  const carried = stated === statedDay(before) && chargeOf(version) !== chargeOf(before);
  return carried && stated < saved ? saved : stated;
}

/**
 * inForce(history, day, zone) → the version that holds on `day`, or null. A version that had not begun when a newer one was saved never comes into force;
 * of the others, the newest whose start day has come. definition_version is append-only by grant, so the history is whole.
 */
function inForce(history, day, zone) {
  const ordered = [...history].sort((one, two) => one.v - two.v);
  const starts = ordered.map((version, at) => startOf(version, ordered[at - 1], zone));
  const replaced = (at) => ordered.slice(at + 1).some((newer) => starts[at] > shopClock.bizDay(newer.at, zone));
  for (let at = ordered.length - 1; at >= 0; at--) if (starts[at] <= day && !replaced(at)) return ordered[at];
  return null;
}

/** a rate's name with its figure made that of the rate in force: "GST 15%" saved for later is not printed beside today's 10 */
const nameOn = (name, rules) => String(name || '').replace(/\d+(\.\d+)?(?=\s*%)/, String(Number(rules.rate)));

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

/** resolved → resolved; a rate with no version in force on the day refuses the line in words (409): neither a later day's rate nor no tax at all */
function refuseNotYet(resolved) {
  if (!resolved || !resolved.pending || resolved.rate === null || resolved.rate === undefined) return resolved;
  throw refusal(CODE, 'Tax rate not in force yet', 'The rate ' + resolved.rate + '% starts on ' + resolved.effective_from + ' and there is no rate for today. Ask the owner or a manager to set today’s rate in Setup, Taxes.');
}

const unrated = (line) => line && line.gst_rate == null && line.rate == null;
const keyOf = (line) => String(line.item_id || line.name || line.particulars || '').trim().toLowerCase();

/** creditLines(lines, billLines) → a credit note's unrated lines take the rate of the same line on its bill */
function creditLines(lines, billLines) {
  const billed = new Map((billLines || []).filter((line) => line && line.gst_rate != null).map((line) => [keyOf(line), line]));
  return lines.map((line) => {
    const from = unrated(line) ? billed.get(keyOf(line)) : null;
    return from ? Object.assign({}, line, { gst_rate: from.gst_rate }, from.cess_rate ? { cess_rate: from.cess_rate } : {}) : line;
  });
}

/** the lines of the bill a note names (business_json.against: its chit id or its bill number), as the shop holds them; none when that is not exactly one bill */
async function billLines(query, entity, business) {
  const against = business && business.against;
  const named = against && typeof against === 'object' ? against : { bill_no: against };
  if (!named.chit_id && !named.bill_no) return [];
  const found = await query(
    `SELECT d.line_items FROM chit_header h JOIN chit_detail d ON d.chit_id = h.chit_id AND d.entity_id = h.entity_id
      WHERE h.entity_id = $1 AND (h.chit_id::text = $2 OR h.business_json->>'bill_no' = $3) LIMIT 2`,
    [entity, String(named.chit_id || ''), String(named.bill_no || '')]
  );
  return found.rows.length === 1 ? found.rows[0].line_items || [] : [];
}

/** a credit note never takes today's rate: a line the shelf would have rated that its bill could not answer is refused */
function refuseTodaysRate(noteLines, shelfLines) {
  const at = noteLines.findIndex((line, index) => unrated(line) && shelfLines[index] && shelfLines[index].gst_rate != null);
  if (at < 0) return noteLines;
  const name = String(noteLines[at].name || noteLines[at].particulars || 'line ' + (at + 1)).slice(0, 60);
  throw refusal(CREDIT_CODE, 'Bill rate not found', 'The tax rate on the bill for "' + name + '" could not be read, so the credit note was not made. Make the credit note from the bill itself.');
}

/** noteLines(lines, { purpose, business_json, entity, queryAs, rate }) → any other purpose unchanged; a credit note's lines at its bill's rates; `rate` shows what today's shelf would stamp, which is never taken */
async function noteLines(lines, note) {
  if (note.purpose !== 'credit_note') return lines;
  const billed = await billLines((text, params) => note.queryAs(note.entity, text, params), note.entity, note.business_json);
  const carried = creditLines(lines, billed);
  return refuseTodaysRate(carried, note.rate(lines));
}

/** startsLater(db, slabId, slab) → the rate a takeover would hand the citers has not begun on the calendar of the shop that owns `slabId` */
async function startsLater(db, slabId, slab) {
  if (!slab.effective_from) return false;
  const owner = await db.query('SELECT country, timezone FROM identities WHERE identity_id = (SELECT entity_id FROM definition WHERE definition_id = $1)', [slabId]);
  return String(slab.effective_from) > shopClock.today(owner.rows[0]);
}

module.exports = { CODE, CREDIT_CODE, startOf, inForce, onDay, refuseNotYet, billLines, creditLines, refuseTodaysRate, noteLines, startsLater };
