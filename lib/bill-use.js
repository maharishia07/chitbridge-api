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
 * ── lib/bill-use.js · WHAT THE MATERIALS ARE FOR (Athi, 2026-10-01) ──────────────────────────────────────────────────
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
const EXPENSE_CLASS = /^[a-z_]{2,40}$/; /* a role of the country pack's expense_classes (checked against the pack in set) */
const OPEN = /^(pending|delivered|read)$/;
const isUse = (v) => USES.indexOf(String(v)) >= 0;

/** the stored choice on a copy, cleaned — never more than the three words */
function chosenOf(bj) {
  const u = bj && bj.use && typeof bj.use === 'object' ? bj.use : {};
  const lines = {};
  if (u.lines && typeof u.lines === 'object') for (const k of Object.keys(u.lines)) if (isUse(u.lines[k])) lines[k] = u.lines[k];
  const o = { bill: isUse(u.bill) ? u.bill : null, lines };
  /* an asset bill also says WHAT KIND of asset and the day it was put to use (the register's two facts); absent for every other bill */
  if (typeof u.asset_class === 'string' && /^[a-z_]{2,30}$/.test(u.asset_class)) o.asset_class = u.asset_class;
  if (typeof u.put_to_use === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(u.put_to_use)) o.put_to_use = u.put_to_use;
  /* a bill for the shop's own use may name the expense class it lands on (a firm's fee on accounting fees); absent = the shop's use_class, as before */
  if (typeof u.expense_class === 'string' && EXPENSE_CLASS.test(u.expense_class)) o.expense_class = u.expense_class;
  return o;
}

/** is this line a product my catalogue sells? (the one matcher; an ambiguous name is still "in the catalogue") */
function inCatalogue(line, cat) {
  const name = String((line && (line.particulars || line.name)) || '').trim();
  if (!name || !cat || !Array.isArray(cat.items) || !cat.items.length) return false;
  const m = require('./itemmatch').match(name, '', cat);
  return !!(m && !m.unmatched);
}

/** a service line: the line says so (is_service) or its code is a SAC (service accounting codes begin 99) */
const isServiceLine = (item) => !!item && (item.is_service === true || /^99/.test(String(item.hsn || item.hsn_code || '')));

/** a rail invoice line's default use: a service line is `use` (an expense), any other is `resale`, each said by its source */
function railUseOf(item) {
  return isServiceLine(item) ? { use: 'use', source: 'service' } : { use: 'resale', source: 'default' };
}

/** one line's use and where it came from: the line's own choice, else the bill's, else the rail default, else the catalogue guess */
function useOfLine(item, id, chosen, cat, opts) {
  if (id && chosen.lines[id]) return { use: chosen.lines[id], source: 'line' };
  if (chosen.bill) return { use: chosen.bill, source: 'bill' };
  if (opts && opts.rail) return railUseOf(item);
  return { use: inCatalogue(item, cat) ? 'resale' : 'use', source: 'catalogue' };
}

/**
 * effective(copy, cat, opts) → { bill, lines: [{ index, line_id, name, use, source: 'line'|'bill'|'catalogue'|'service'|'default' }], uses: [...] }
 * `lines` is in the copy's order with removed lines left out — the same order lib/tax-lines invoiceFor puts the
 * invoice's ItemList in, so lines[i] is ItemList[i].
 * ⭐ opts.rail (WALK J J-F-06): a RAIL invoice from a supplier is stock unless the buyer said otherwise — no catalogue guess (a first-time resale item is not in my catalogue yet);
 *   the one default is that a SERVICE line (freight, legal fees) is never stock: it is `use`, an expense, not Purchases of stock-in-trade. A choice on the line or the bill still beats it.
 */
function effective(copy, cat, opts) {
  const c = copy || {};
  const ch = chosenOf(c.business_json);
  const lines = (Array.isArray(c.line_items) ? c.line_items : [])
    .filter((item) => item && !item.removed)
    .map((item, index) => {
      const id = item.line_id ? String(item.line_id) : null;
      const decided = useOfLine(item, id, ch, cat, opts);
      return { index, line_id: id, name: String(item.particulars || item.name || ''), use: decided.use, source: decided.source };
    });
  const out = { bill: ch.bill, lines, uses: [...new Set(lines.map((x) => x.use))] };
  if (ch.asset_class) out.asset_class = ch.asset_class;
  if (ch.put_to_use) out.put_to_use = ch.put_to_use;
  if (ch.expense_class) out.expense_class = ch.expense_class;
  return out;
}

/** does deciding this copy need the catalogue at all? (every line already chosen → no read) */
function needsCatalogue(copy) {
  const ch = chosenOf((copy || {}).business_json);
  if (ch.bill) return false;
  return (Array.isArray(copy && copy.line_items) ? copy.line_items : []).some(
    (item) => item && !item.removed && !(item.line_id && ch.lines[String(item.line_id)])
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
  const cat = !opts.rail && needsCatalogue(copy) ? await module.exports.catalogueOf(entity) : null; /* a rail invoice never reads the catalogue */
  return effective(copy, cat, opts);
}

/**
 * validate(body, copy) → { ok, use } | { ok: false, status, message } — { use?: 'resale'|'use'|'asset', lines?: { id: use } }
 * Only lines the copy has; only the three words; at least one thing said.
 */
function validate(body, copy) {
  const b = body || {};
  const out = {};
  if (b.use !== undefined && b.use !== null) {
    if (!isUse(b.use)) return { ok: false, status: 400, message: 'use must be resale, use or asset' };
    out.bill = b.use;
  }
  if (b.lines !== undefined && b.lines !== null) {
    if (typeof b.lines !== 'object' || Array.isArray(b.lines)) return { ok: false, status: 400, message: 'lines must be { line_id: use }' };
    const known = new Set(
      (Array.isArray(copy && copy.line_items) ? copy.line_items : []).map((item) => item && item.line_id && String(item.line_id)).filter(Boolean)
    );
    out.lines = {};
    for (const k of Object.keys(b.lines)) {
      if (!known.has(String(k))) return { ok: false, status: 400, message: 'No line ' + k + ' on this bill' };
      if (!isUse(b.lines[k])) return { ok: false, status: 400, message: 'use must be resale, use or asset' };
      out.lines[String(k)] = b.lines[k];
    }
  }
  if (b.asset_class !== undefined && b.asset_class !== null) {
    if (!/^[a-z_]{2,30}$/.test(String(b.asset_class)))
      return { ok: false, status: 400, message: 'asset_class is one of the asset kinds (buildings, plant, furniture, vehicles, office, computers)' };
    out.asset_class = String(b.asset_class);
  }
  if (b.put_to_use !== undefined && b.put_to_use !== null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.put_to_use))) return { ok: false, status: 400, message: 'put_to_use is the day it was put to use, YYYY-MM-DD' };
    out.put_to_use = String(b.put_to_use);
  }
  if (b.expense_class === null) out.expense_class = null; /* null clears the class (back to the shop's use_class) */
  else if (b.expense_class !== undefined) {
    if (!EXPENSE_CLASS.test(String(b.expense_class))) return { ok: false, status: 400, message: 'expense_class is one of your expense accounts (for a firm fee: professional)' };
    out.expense_class = String(b.expense_class);
  }
  /* FX-F10W: which supplier MY receipt of their bill is from — one of my own suppliers, by its party no. (or its exact name when it has none) */
  if (b.party !== undefined && b.party !== null) {
    const pn = b.party && b.party.party_no != null ? String(b.party.party_no).trim() : '',
      nm = b.party && b.party.name != null ? String(b.party.name).trim() : '';
    if (typeof b.party !== 'object' || (!pn && !nm) || pn.length > 40 || nm.length > 200)
      return { ok: false, status: 400, message: 'party is { party_no } or { name } of one of your suppliers' };
    out.party = pn ? { party_no: pn } : { name: nm };
  }
  if (out.bill === undefined && !out.lines && !out.asset_class && !out.put_to_use && !out.party && out.expense_class === undefined)
    return { ok: false, status: 400, message: 'Say what it is for: use, or lines' };
  return { ok: true, use: out };
}

/**
 * set(entity, chit_id, body, by, deps) — the ONE writer of business_json.use, on MY received copy of a bill I bought, and
 * only while it is still to accept. Merge, never replace: a bill-level answer keeps the lines already chosen, and a line
 * answer keeps the rest (feedback-partial-writes-merge-patch).
 * → { ok, use, effective } | { ok: false, status, message }
 */
async function set(entity, chit_id, body, by, deps) {
  const d = deps || {};
  const TC = d.taxCopy || require('./tax-copy');
  const withEntity = d.withEntity || require('../db').withEntity;
  const copy = await TC.copyOf(chit_id, entity);
  if (!copy) return { ok: false, status: 404, message: 'Chit not found' };
  if (!TC.billReceived(copy, entity)) return { ok: false, status: 409, message: 'Only a bill you received says what its goods are for' };
  if (!OPEN.test(String(copy.current_status || ''))) {
    return { ok: false, status: 409, message: 'This bill is already ' + copy.current_status + ' — what it was for is settled' };
  }
  const v = validate(body, copy);
  if (!v.ok) return v;
  /**
   * ⭐ FX-F10W: "IS THIS SRI GANESH PROVISIONS (P-00001)?" — the owner links MY receipt of their bill to a supplier already on the list, instead of
   * adding a second party beside it. Only on a captured receipt (my copy), only while it is still to accept (the gate above). The SERVER resolves
   * the party in MY supplier list — the web sends a number or a name, never an id — and writes business_json.party.party_id (+ its name), the
   * slot the counter's own pick fills (tax-copy.capturedPartyId). The books' next try reads it (receiptFacts). Same transaction as any use write.
   */
  const P = v.use.party || null;
  if (P && !(TC.capturedBill || require('./tax-copy').capturedBill)(copy, entity))
    return { ok: false, status: 409, message: 'Only your receipt of their bill names its supplier here' };
  const onlyParty = !!P && v.use.bill === undefined && !v.use.lines && !v.use.asset_class && !v.use.put_to_use && v.use.expense_class === undefined;
  let party = null;
  if (onlyParty) {
    await withEntity(entity, async (db) => {
      party = await linkParty(db, entity, chit_id, P);
    });
    return party ? { ok: true, party } : { ok: false, status: 404, message: 'That supplier is not on your list' };
  }
  const was = chosenOf(copy.business_json);
  /* the class belongs to lines for the shop's own use: refused beside a bill said to be all resale or asset, and dropped when the bill is switched to one */
  const billAfter = v.use.bill !== undefined ? v.use.bill : was.bill,
    linesAfter = Object.assign({}, was.lines, v.use.lines || {});
  const noUseLine = (billAfter === 'resale' || billAfter === 'asset') && !Object.values(linesAfter).includes('use');
  if (v.use.expense_class && noUseLine) return { ok: false, status: 400, message: 'An expense account is for what you use in the shop. Say "for the shop" first.' };
  if (v.use.expense_class && !(await knownExpenseClass(entity, v.use.expense_class, withEntity)))
    return { ok: false, status: 400, message: 'That expense account is not in your books. Pick one from your list of expenses.' };
  const expenseClass = v.use.expense_class === null || noUseLine ? undefined : v.use.expense_class || was.expense_class;
  const use = {
    bill: v.use.bill !== undefined ? v.use.bill : was.bill,
    lines: Object.assign({}, was.lines, v.use.lines || {}),
    ...(v.use.asset_class || was.asset_class ? { asset_class: v.use.asset_class || was.asset_class } : {}),
    ...(v.use.put_to_use || was.put_to_use ? { put_to_use: v.use.put_to_use || was.put_to_use } : {}),
    ...(expenseClass ? { expense_class: expenseClass } : {}),
    by: (by && by.name) || null,
    at: new Date().toISOString()
  };
  await withEntity(entity, async (db) => {
    if (P && !(party = await linkParty(db, entity, chit_id, P))) return;
    await db.query(
      `UPDATE chit_header SET business_json = COALESCE(business_json, '{}'::jsonb) || jsonb_build_object('use', $1::jsonb)
      WHERE chit_id = $2 AND entity_id = $3`,
      [JSON.stringify(use), chit_id, entity]
    );
  });
  if (P && !party) return { ok: false, status: 404, message: 'That supplier is not on your list' };
  const next = Object.assign({}, copy, { business_json: Object.assign({}, copy.business_json, { use }) });
  return Object.assign({ ok: true, use, effective: await forCopy(entity, next) }, party ? { party } : {});
}
/** is this role one of MY country pack's expense classes (the one list POST /books/events offers)? */
async function knownExpenseClass(entity, role, withEntity) {
  const books = require('./books');
  const setting = await withEntity(entity, (db) => books.settingOf(db, entity));
  const pack = setting && books.packOf(setting);
  return !!pack && (pack.expense_classes || []).some((item) => item.role === role);
}
/** FX-F10W: one supplier of MINE by party no. (or exact name / nickname) → written onto my receipt's party; → { party_id, name, party_no } | null (none, or two).
    STD1: found by THE resolver books-hooks.receiptFacts uses (books-store supplierByName) — one rule for "which supplier is this name". */
async function linkParty(db, entity, chit_id, P) {
  const party = (await require('./books-store').supplierByName(db, entity, P)).one;
  if (!party) return null;
  await db.query(
    `UPDATE chit_header SET business_json = COALESCE(business_json, '{}'::jsonb) || jsonb_build_object('party', COALESCE(business_json->'party', '{}'::jsonb) || $1::jsonb)
      WHERE chit_id = $2 AND entity_id = $3`,
    [JSON.stringify({ party_id: party.party_id, name: party.name }), chit_id, entity]
  );
  return party;
}

module.exports = { USES, chosenOf, inCatalogue, effective, needsCatalogue, catalogueOf, forCopy, validate, set, linkParty };
