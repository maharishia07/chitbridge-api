/* lib/bill-use.js — what the materials on a bill I received are for: resale, use or asset, decided by the buyer
 * OWNER     cb-operations
 * OWNS      the use of a received bill or line (USES, chosenOf, inCatalogue, effective, needsCatalogue, catalogueOf, forCopy, validate, set, linkParty)
 * FLOW      buyer choice -> validate -> set (per bill or per line) -> effective use read by stock and books
 * CALLED BY lib/books-hooks.js, lib/chit-move.js, lib/stock-from-chit.js, routes/chits.js (grep)
 * CARD      12-suppliers-and-procurement/functions/purchase-order-and-goods-receipt.md
 * RISK      money
 */
// @stage tested
// @stage-note WHAT A BILL I RECEIVED IS FOR — resale · use · asset — decided by the buyer before acceptance, per bill or per line.
'use strict';
/**
 * ── lib/bill-use.js · WHAT THE MATERIALS ARE FOR (the owner, 2026-10-01) ──────────────────────────────────────────────────
 *
 * A bill another business sold me is not always stock. Brake pads a workshop resells are; the oil it burns servicing its
 * own van is not; a compressor is an asset. Which one decides the posting (Purchases · an expense · an asset) and whether
 * goods-in puts it on the shelf — so it is the BUYER's fact, chosen on THEIR copy before they accept it:
 *
 *   business_json.use = { bill: 'resale'|'use'|'asset'|null, lines: { <line_id>: 'resale'|'use'|'asset' }, by, at }
 *
 * ⭐ NOTHING CHOSEN → THE CATALOGUE DECIDES, per line: a product my own catalogue sells (the one matcher, lib/itemmatch —
 *   name or a declared synonym) is `resale`; anything else is `use`. A line's own choice beats the bill's; the bill's beats
 *   the catalogue.
 * ⚠️ CHANGEABLE UNTIL ACCEPTED, NEVER AFTER: once the purchase has posted, a different answer would be a different entry —
 *   that is a correction (a reversal), not an edit of a choice.
 * ⚠️ A catalogue that cannot be READ is not an empty one — strict, so the hook parks the bill with the reason instead of
 *   quietly posting every line as an expense.
 */
const USES = ['resale', 'use', 'asset'];
const OPEN = /^(pending|delivered|read)$/;
const isUse = (word) => USES.indexOf(String(word)) >= 0;
const ASSET_CLASS = /^[a-z_]{2,30}$/; /* the asset kind: lower-case words and underscores */
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/; /* a day, YYYY-MM-DD */

/** the lines of a stored choice, cleaned: only the three words survive */
function chosenLines(rawLines) {
  const lines = {};
  if (rawLines && typeof rawLines === 'object') for (const lineId of Object.keys(rawLines)) if (isUse(rawLines[lineId])) lines[lineId] = rawLines[lineId];
  return lines;
}

/** the asset's two facts of a stored choice (its kind and the day put to use), only the well-formed ones */
function chosenAssetFacts(stored) {
  const facts = {};
  if (typeof stored.asset_class === 'string' && ASSET_CLASS.test(stored.asset_class)) facts.asset_class = stored.asset_class;
  if (typeof stored.put_to_use === 'string' && ISO_DAY.test(stored.put_to_use)) facts.put_to_use = stored.put_to_use;
  return facts;
}

/** the stored choice on a copy, cleaned — never more than the three words */
function chosenOf(businessJson) {
  const stored = businessJson && businessJson.use && typeof businessJson.use === 'object' ? businessJson.use : {};
  /* an asset bill also says WHAT KIND of asset and the day it was put to use (the register's two facts); absent for every other bill */
  return Object.assign({ bill: isUse(stored.bill) ? stored.bill : null, lines: chosenLines(stored.lines) }, chosenAssetFacts(stored));
}

/** is this line a product my catalogue sells? (the one matcher; an ambiguous name is still "in the catalogue") */
function inCatalogue(line, catalogue) {
  const name = String((line && (line.particulars || line.name)) || '').trim();
  if (!name || !catalogue || !Array.isArray(catalogue.items) || !catalogue.items.length) return false;
  const matched = require('./itemmatch').match(name, '', catalogue);
  return !!(matched && !matched.unmatched);
}

/** a service line: the line says so (is_service) or its code is a SAC (service accounting codes begin 99) */
const isServiceLine = (item) => !!item && (item.is_service === true || /^99/.test(String(item.hsn || item.hsn_code || '')));

/** a rail invoice line's default use: a service line is `use` (an expense), any other is `resale`, each said by its source */
function railUseOf(item) {
  return isServiceLine(item) ? { use: 'use', source: 'service' } : { use: 'resale', source: 'default' };
}

/** one line's use and where it came from: the line's own choice, else the bill's, else the rail default, else the catalogue guess */
function useOfLine(item, id, chosen, catalogue, opts) {
  if (id && chosen.lines[id]) return { use: chosen.lines[id], source: 'line' };
  if (chosen.bill) return { use: chosen.bill, source: 'bill' };
  if (opts && opts.rail) return railUseOf(item);
  return { use: inCatalogue(item, catalogue) ? 'resale' : 'use', source: 'catalogue' };
}

/**
 * effective(copy, cat, opts) → { bill, lines: [{ index, line_id, name, use, source: 'line'|'bill'|'catalogue'|'service'|'default' }], uses: [...] }
 * `lines` is in the copy's order with removed lines left out — the same order lib/tax-lines invoiceFor puts the
 * invoice's ItemList in, so lines[i] is ItemList[i].
 * ⭐ opts.rail (WALK J J-F-06): a RAIL invoice from a supplier is stock unless the buyer said otherwise — no catalogue guess (a first-time resale item is not in my catalogue yet);
 *   the one default is that a SERVICE line (freight, legal fees) is never stock: it is `use`, an expense, not Purchases of stock-in-trade. A choice on the line or the bill still beats it.
 */
function effective(copy, catalogue, opts) {
  const billCopy = copy || {};
  const chosen = chosenOf(billCopy.business_json);
  const lines = (Array.isArray(billCopy.line_items) ? billCopy.line_items : [])
    .filter((item) => item && !item.removed)
    .map((item, index) => {
      const id = item.line_id ? String(item.line_id) : null;
      const decided = useOfLine(item, id, chosen, catalogue, opts);
      return { index, line_id: id, name: String(item.particulars || item.name || ''), use: decided.use, source: decided.source };
    });
  const effectiveUse = { bill: chosen.bill, lines, uses: [...new Set(lines.map((line) => line.use))] };
  if (chosen.asset_class) effectiveUse.asset_class = chosen.asset_class;
  if (chosen.put_to_use) effectiveUse.put_to_use = chosen.put_to_use;
  return effectiveUse;
}

/** does deciding this copy need the catalogue at all? (every line already chosen → no read) */
function needsCatalogue(copy) {
  const chosen = chosenOf((copy || {}).business_json);
  if (chosen.bill) return false;
  return (Array.isArray(copy && copy.line_items) ? copy.line_items : []).some(
    (item) => item && !item.removed && !(item.line_id && chosen.lines[String(item.line_id)])
  );
}

/** my catalogue, read strictly (see the note above); tests replace it */
async function catalogueOf(entity) {
  return require('./itemmatch').loadCatalogue(entity, { strict: true });
}

/** forCopy(entity, copy) → effective(...) with the catalogue read only when something is undecided */
async function forCopy(entity, copy) {
  /* ⭐ J-F-06: a bill that is NOT a counter bill is a rail invoice — the one rule (effective opts.rail), whoever asks (the screen, goods-in, the books), so the screen shows what posts */
  const opts = { rail: !require('./tax-copy').counterIssued((copy || {}).business_json || {}) };
  const catalogue = !opts.rail && needsCatalogue(copy) ? await module.exports.catalogueOf(entity) : null; /* a rail invoice never reads the catalogue */
  return effective(copy, catalogue, opts);
}

/** a refusal of an answer: always a 400 with the message that says what is wanted */
const refuseAnswer = (message) => ({ ok: false, status: 400, message });

/** is a field of the answer given at all? (null counts as not given) */
const isGiven = (value) => value !== undefined && value !== null;

/** the bill-level use of an answer: a refusal, or null when fine (the use goes onto `taken`) */
function takeBillUse(answer, taken) {
  if (!isGiven(answer.use)) return null;
  if (!isUse(answer.use)) return refuseAnswer('use must be resale, use or asset');
  taken.bill = answer.use;
  return null;
}

/** the line-level uses of an answer: only lines the copy has, only the three words; a refusal, or null when fine */
function takeLineUses(answer, taken, copy) {
  if (!isGiven(answer.lines)) return null;
  if (typeof answer.lines !== 'object' || Array.isArray(answer.lines)) return refuseAnswer('lines must be { line_id: use }');
  const known = new Set((Array.isArray(copy && copy.line_items) ? copy.line_items : []).map((item) => item && item.line_id && String(item.line_id)).filter(Boolean));
  taken.lines = {};
  for (const lineId of Object.keys(answer.lines)) {
    if (!known.has(String(lineId))) return refuseAnswer('No line ' + lineId + ' on this bill');
    if (!isUse(answer.lines[lineId])) return refuseAnswer('use must be resale, use or asset');
    taken.lines[String(lineId)] = answer.lines[lineId];
  }
  return null;
}

/** the asset's two facts of an answer (kind, day put to use); a refusal, or null when fine */
function takeAssetFacts(answer, taken) {
  if (isGiven(answer.asset_class)) {
    if (!ASSET_CLASS.test(String(answer.asset_class)))
      return refuseAnswer('asset_class is one of the asset kinds (buildings, plant, furniture, vehicles, office, computers)');
    taken.asset_class = String(answer.asset_class);
  }
  if (isGiven(answer.put_to_use)) {
    if (!ISO_DAY.test(String(answer.put_to_use))) return refuseAnswer('put_to_use is the day it was put to use, YYYY-MM-DD');
    taken.put_to_use = String(answer.put_to_use);
  }
  return null;
}

/** one field of an object as trimmed text ('' when the object or the field is missing) */
const trimmedField = (object, field) => (object && object[field] != null ? String(object[field]).trim() : '');

/** FX-F10W: which supplier MY receipt of their bill is from — one of my own suppliers, by its party no. (or its exact name when it has none); a refusal, or null when fine */
function takeSupplier(answer, taken) {
  if (!isGiven(answer.party)) return null;
  const partyNo = trimmedField(answer.party, 'party_no'),
    partyName = trimmedField(answer.party, 'name');
  if (typeof answer.party !== 'object' || (!partyNo && !partyName) || partyNo.length > 40 || partyName.length > 200)
    return refuseAnswer('party is { party_no } or { name } of one of your suppliers');
  taken.party = partyNo ? { party_no: partyNo } : { name: partyName };
  return null;
}

/**
 * validate(body, copy) → { ok, use } | { ok: false, status, message } — { use?: 'resale'|'use'|'asset', lines?: { id: use } }
 * Only lines the copy has; only the three words; at least one thing said.
 */
function validate(body, copy) {
  const answer = body || {};
  const taken = {};
  for (const take of [takeBillUse, takeLineUses, takeAssetFacts, takeSupplier]) {
    const refused = take(answer, taken, copy);
    if (refused) return refused;
  }
  if (taken.bill === undefined && !taken.lines && !taken.asset_class && !taken.put_to_use && !taken.party) return refuseAnswer('Say what it is for: use, or lines');
  return { ok: true, use: taken };
}

/** the stored use after this answer: the answer wins, what was chosen before stays (merge, never replace) */
function mergedUse(before, answer, by) {
  const asset_class = answer.asset_class || before.asset_class, put_to_use = answer.put_to_use || before.put_to_use;
  return {
    bill: answer.bill !== undefined ? answer.bill : before.bill,
    lines: Object.assign({}, before.lines, answer.lines || {}),
    ...(asset_class ? { asset_class } : {}),
    ...(put_to_use ? { put_to_use } : {}),
    by: (by && by.name) || null,
    at: new Date().toISOString()
  };
}

/** has the purchase of this received bill posted? the books' own lookup by source (books-hooks posts it as 'chit:<id>') */
async function postedOf(entity, chit_id, withEntity) {
  return !!(await withEntity(entity, (db) => require('./books-store').entryBySource(db, entity, 'chit:' + chit_id)));
}

/**
 * a bill past "to accept" is settled (409), except ACC-226: the books ask "which kind of asset?" only AFTER acceptance (books-hooks assetWaitOf), so that ONE answer
 * (the kind and the day put to use) is taken while the purchase has not posted; anything else is settled → the refusal, or null when the answer may be taken
 */
/** the one answer a posted-waiting bill still takes: the asset kind and/or the day put to use, and nothing else */
function onlyAssetAnswer(body) {
  const answers = !!body && (body.asset_class != null || body.put_to_use != null);
  return answers && body.use == null && body.lines == null && body.party == null;
}
async function settledRefusal(copy, body, at) {
  if (OPEN.test(String(copy.current_status || ''))) return null;
  const asks = onlyAssetAnswer(body);
  const posted = asks ? await (at.posted || postedOf)(at.entity, at.chit_id, at.withEntity) : true;
  return !asks || posted ? { ok: false, status: 409, message: 'This bill is already ' + copy.current_status + ' — what it was for is settled' } : null;
}

/** the gates before any answer is taken: the copy must exist, be a bill I received, and still be to accept; a refusal, or null */
async function copyRefusal(copy, body, at) {
  if (!copy) return { ok: false, status: 404, message: 'Chit not found' };
  if (!at.taxCopy.billReceived(copy, at.entity)) return { ok: false, status: 409, message: 'Only a bill you received says what its goods are for' };
  return settledRefusal(copy, body, at);
}

/** the refusal when a supplier is named on a bill that is not my own captured receipt */
const notAReceipt = () => ({ ok: false, status: 409, message: 'Only your receipt of their bill names its supplier here' });

/** is this copy my own captured receipt of their bill? (the caller's taxCopy may stand in for the real one) */
const isCapturedReceipt = (taxCopy, copy, entity) => (taxCopy.capturedBill || require('./tax-copy').capturedBill)(copy, entity);

/** is the answer only a supplier link (no use, lines or asset facts)? */
const isSupplierOnly = (use) => !!use.party && use.bill === undefined && !use.lines && !use.asset_class && !use.put_to_use;

/** the answer that links my receipt to a supplier, with nothing else in it → { ok, party } | the 404 when that supplier is not on my list */
async function linkSupplierOnly(at, asked) {
  let party = null;
  await at.withEntity(at.entity, async (db) => {
    party = await linkParty(db, at.entity, at.chit_id, asked);
  });
  return party ? { ok: true, party } : { ok: false, status: 404, message: 'That supplier is not on your list' };
}

/** writes the merged use (and the supplier link when one is asked) in one transaction → the reply of set() */
async function writeUse(at, copy, valid, by) {
  const asked = valid.use.party || null;
  let party = null;
  const storedUse = mergedUse(chosenOf(copy.business_json), valid.use, by);
  await at.withEntity(at.entity, async (db) => {
    if (asked && !(party = await linkParty(db, at.entity, at.chit_id, asked))) return;
    await db.query(
      `UPDATE chit_header SET business_json = COALESCE(business_json, '{}'::jsonb) || jsonb_build_object('use', $1::jsonb)
      WHERE chit_id = $2 AND entity_id = $3`,
      [JSON.stringify(storedUse), at.chit_id, at.entity]
    );
  });
  if (asked && !party) return { ok: false, status: 404, message: 'That supplier is not on your list' };
  const next = Object.assign({}, copy, { business_json: Object.assign({}, copy.business_json, { use: storedUse }) });
  return Object.assign({ ok: true, use: storedUse, effective: await forCopy(at.entity, next) }, party ? { party } : {});
}

/**
 * set(entity, chit_id, body, by, deps) — the ONE writer of business_json.use, on MY received copy of a bill I bought, and
 * only while it is still to accept. Merge, never replace: a bill-level answer keeps the lines already chosen, and a line
 * answer keeps the rest (feedback-partial-writes-merge-patch).
 * → { ok, use, effective } | { ok: false, status, message }
 */
async function set(entity, chit_id, body, by, given) {
  const overrides = given || {};
  const taxCopy = overrides.taxCopy || require('./tax-copy');
  const withEntity = overrides.withEntity || require('../db').withEntity;
  const copy = await taxCopy.copyOf(chit_id, entity);
  const at = { entity, chit_id, posted: overrides.posted, withEntity, taxCopy };
  const gate = await copyRefusal(copy, body, at);
  if (gate) return gate;
  const valid = validate(body, copy);
  if (!valid.ok) return valid;
  /**
   * ⭐ FX-F10W: "IS THIS SRI GANESH PROVISIONS (P-00001)?" — the owner links MY receipt of their bill to a supplier already on the list, instead of
   * adding a second party beside it. Only on a captured receipt (my copy), only while it is still to accept (the gate above). The SERVER resolves
   * the party in MY supplier list — the web sends a number or a name, never an id — and writes business_json.party.party_id (+ its name), the
   * slot the counter's own pick fills (tax-copy.capturedPartyId). The books' next try reads it (receiptFacts). Same transaction as any use write.
   */
  const asked = valid.use.party || null;
  if (asked && !isCapturedReceipt(taxCopy, copy, entity)) return notAReceipt();
  if (isSupplierOnly(valid.use)) return linkSupplierOnly(at, asked);
  return writeUse(at, copy, valid, by);
}
/** FX-F10W: one supplier of MINE by party no. (or exact name / nickname) → written onto my receipt's party; → { party_id, name, party_no } | null (none, or two).
    STD1: found by THE resolver books-hooks.receiptFacts uses (books-store supplierByName) — one rule for "which supplier is this name". */
async function linkParty(db, entity, chit_id, asked) {
  const party = (await require('./books-store').supplierByName(db, entity, asked)).one;
  if (!party) return null;
  await db.query(
    `UPDATE chit_header SET business_json = COALESCE(business_json, '{}'::jsonb) || jsonb_build_object('party', COALESCE(business_json->'party', '{}'::jsonb) || $1::jsonb)
      WHERE chit_id = $2 AND entity_id = $3`,
    [JSON.stringify({ party_id: party.party_id, name: party.name }), chit_id, entity]
  );
  return party;
}

module.exports = { USES, chosenOf, inCatalogue, effective, needsCatalogue, catalogueOf, forCopy, validate, set, linkParty };
