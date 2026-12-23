// @stage tested
// @stage-note [BOOKS · MOVE IN · MATCH PROOF] every import keeps its proof: per document, per party, per account, per tax code, what landed,
// @stage-note what was held and why, the source country and their company id (DECISIONS 2026-10-18:64; move-in W1.10 · W1.4).
'use strict';
/**
 * lib/move-in-proof.js — THE MATCH PROOF OF A MOVE-IN (MOVE-IN-GAPS-REQUIREMENT W1.10 · W1.4, 2026-10-18). Migration b765 (a FILE — the owner runs it).
 * OWNS      build(plan, applied, ctx) → the proof (pure) · store(h, entity, rec) — one insert-only row in move_in_import, on the import's own
 *           transaction (rolled back with it) · companies(h, entity, source) — their company ids already moved in (W1.4) · partiesWorld(h, entity) — the parties a dry run reads (tax IDs, phones, list ids, their ids) · list(h, entity) — read back
 * CALLED BY lib/move-in.js apply() (build + store) and world() (companies) · routes/books.js GET /move-in/imports (list)
 * CARD      14-accounting/move-in-from-xero-quickbooks · 23-connectors-and-integrations/xero-quickbooks-myob
 * FLOW      plan → apply → build(plan, applied) → store → { proof, proof_stored, import_id }
 * ⭐ NOTHING HERE COMPUTES MONEY: the amounts are the plan's own minor units (lib/move-in toMinor — money.round, the one rounder); the only
 *    subtraction is THEIR value against OURS, to SHOW a sub-minor-unit rounding ("rounded 0.004"), never to change what lands (DECISIONS:65).
 * ⚠️ BEFORE b765 RUNS: build() still answers the proof in the import's reply; store() answers { stored: false } and the reply says so in words.
 */
const { waiting } = require('./not-migrated');
const schema = require('./schema');
const money = require('./money');

const TABLE = 'move_in_import';
const NOT_STORED = waiting('The saved proof', false, 'It is shown here but not kept; run the move-in again after the update to keep it.');
const LIST_MAX = 20;
/** the hold codes a plan row may carry (FIELDS.md "move-in hold codes") */
const HOLD_CODES = ['country', 'tax_code', 'rounding', 'bill_key', 'unit', 'price', 'currency', 'doc_type', 'side', 'party', 'unbalanced', 'account', 'amount', 'date', 'date_range', 'refused', 'before_start', 'group', 'invoice', 'payment', 'credit_note', 'overpayment']; /* + the payment links' (lib/move-in-pay-links HOLD) + the journals' (lib/move-in-ledger HOLD) */

const count = (value) => Number(value || 0);
const orNull = (value) => (value == null ? null : value);
/** their decimal value against our minor units → the part the one rounder took away, as a decimal string ('0.004'), or null when none */
function rounded_(theirs, oursMinor, currency) {
  if (theirs === '' || theirs == null) return null;
  const places = money.decimals(currency),
    given = Number(String(theirs).replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(given)) return null;
  const roundedAway = Number((given - oursMinor / Math.pow(10, places)).toFixed(6));
  return roundedAway === 0 ? null : String(roundedAway);
}
/** our signed amount for a document (Dr +), or null when it carries none */
function oursMinor_(data) {
  return data.dr_minor || data.cr_minor ? count(data.dr_minor) - count(data.cr_minor) : null;
}
/** one document row (open invoices and bills) */
function docRow_(row, currency) {
  const data = row.data || {},
    ours = count(data.dr_minor) || count(data.cr_minor);
  return {
    line: row.line,
    what: row.what,
    action: row.action,
    code: row.code || null,
    why: row.why,
    bill_ref: data.bill_ref || null,
    ref_given: orNull(data.ref_given),
    party_id: data.party_id || null,
    ours_minor: oursMinor_(data),
    rounded: data.theirs != null ? rounded_(data.theirs, Math.abs(ours), currency) : null
  };
}
/** per party: what the documents landed for each (minor, Dr +) */
function perParty_(docs) {
  const byParty = new Map();
  docs
    .filter((doc) => doc.party_id && doc.action === 'add')
    .forEach((doc) => {
      const party = byParty.get(doc.party_id) || { party_id: doc.party_id, documents: 0, net_minor: 0 };
      party.documents++;
      party.net_minor += count(doc.ours_minor);
      byParty.set(doc.party_id, party);
    });
  return Array.from(byParty.values());
}
/** per tax code seen in the file: what our pack made of it (from the plan's taxCodes) */
function perTaxCode_(plan) {
  return (plan.tax_codes || []).map((seen) => ({ code: seen.code, verdict: seen.verdict, kind: seen.kind || null, rate: orNull(seen.rate) }));
}
/** per account (chart and trial balance rows) */
function perAccount_(plan) {
  if (plan.kind !== 'accounts' && plan.kind !== 'trial_balance') return [];
  return plan.rows
    .filter((row) => row.data && (row.data.code || row.data.group_code || row.data.account_id))
    .map((row) => ({
      line: row.line,
      what: row.what,
      action: row.action,
      our_code: row.data.code || null,
      their_code: row.data.source_code || null,
      dr_minor: orNull(row.data.dr_minor),
      cr_minor: orNull(row.data.cr_minor)
    }));
}
/** per contact: their id beside the row (W1.8) */
function perContact_(plan) {
  if (plan.kind !== 'contacts') return [];
  return plan.rows.map((row) => {
    const data = row.data || {};
    return { line: row.line, what: row.what, action: row.action, source_ref: data.source_ref || (data.sets || {}).source_ref || null };
  });
}
/** the rows held, each with its code and sentence */
function held_(plan) {
  return plan.rows.filter((row) => row.action === 'hold').map((row) => ({ line: row.line, what: row.what, code: row.code, why: row.why }));
}
/** where the books came from: the source, its country and how we know it, the shop's country, their company id */
function origin_(plan) {
  const where = plan.country || {};
  return {
    source: plan.source,
    source_country: where.source || null,
    country_how: where.how || null,
    shop_country: where.shop || null,
    company_id: plan.company_id || null
  };
}

/**
 * build(plan, applied, ctx) → the proof of ONE import (one file, one kind): { source, source_country, country_how, shop_country, company_id, kind, side,
 * as_at, currency, counts, landed, held[], documents[], parties[], accounts[], tax_codes[], contacts[], differences }. `differences` = rows that did not
 * land as planned (held + skipped): 0 when everything that belongs landed and every held item says why (a nil journal counts as skipped).
 */
function build(plan, applied, ctx) {
  const context = ctx || {},
    landed = applied || {},
    currency = context.currency || null;
  const docs = plan.kind === 'open_bills' ? plan.rows.map((row) => docRow_(row, currency)) : [];
  return Object.assign(origin_(plan), {
    kind: plan.kind,
    side: plan.side || null,
    as_at: context.as_at || null,
    currency,
    counts: plan.counts,
    landed: { added: count(landed.added), merged: count(landed.merged), skipped: count(landed.skipped), held: count(landed.held) },
    held: held_(plan),
    documents: docs,
    parties: perParty_(docs),
    accounts: perAccount_(plan),
    tax_codes: perTaxCode_(plan),
    contacts: perContact_(plan),
    differences: count(landed.skipped) + count(landed.held),
    links_waiting: !!(landed.assumed && landed.assumed.deferred) /* PLAN-ONCE-1222: this file left the payment links for the last file */
  });
}

const HISTORY_KINDS = ['general_ledger', 'proof_trial_balance', 'payment_links'];
/** does the table's kind CHECK take this kind yet (b930)? read from the catalogue, no write, no failed statement inside the import's transaction */
async function kindAllowed_(conn, kind) {
  const found = await conn.query("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'move_in_import_kind_check' AND conrelid = 'move_in_import'::regclass");
  return !found.rows.length || String(found.rows[0].def).includes("'" + kind + "'");
}
/** who imported, when a firm seat did: { grant_id, name, firm } from the live grant the request acts under (lib/reqctx, set only by the grant front), or null for the owner; set HERE after the proof is built, so nothing a body carries can name it */
function importedBy_() {
  const reqctx = require('./reqctx'), grant = reqctx.actingGrantId();
  if (!grant) return null;
  const who = reqctx.actingWho() || {};
  return { grant_id: grant, name: who.name || null, firm: who.firm || null };
}
/** store(conn, entity, rec) — one row on the import's transaction → { stored, import_id, why } (before b765: stored false, said) */
async function store(conn, entity, rec) {
  if (!(await schema.hasTable(TABLE))) return { stored: false, import_id: null, why: NOT_STORED };
  const proof = Object.assign({}, rec.proof, { imported_by: importedBy_() });
  if (HISTORY_KINDS.includes(proof.kind) && !(await kindAllowed_(conn, proof.kind))) return { stored: false, import_id: null, why: NOT_STORED }; /* b930 not run yet */
  const inserted = await conn.query(
    `INSERT INTO move_in_import (entity_id, source, company_id, source_country, country_how, kind, side, as_at, counts, proof, created_by)
                           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11) RETURNING import_id`,
    [
      entity,
      proof.source,
      proof.company_id,
      proof.source_country,
      proof.country_how,
      proof.kind,
      proof.side,
      proof.as_at,
      JSON.stringify(proof.landed),
      JSON.stringify(proof),
      rec.by || null
    ]
  );
  return { stored: true, import_id: inserted.rows[0].import_id, why: null };
}
/** their company ids already moved in for this shop and system (W1.4) — [] before b765 */
async function companies(conn, entity, source) {
  if (!(await schema.hasTable(TABLE))) return [];
  const found = await conn.query(`SELECT DISTINCT company_id FROM move_in_import WHERE entity_id = $1 AND source = $2 AND company_id IS NOT NULL`, [
    entity,
    source
  ]);
  return found.rows.map((row) => row.company_id);
}
/** the sentence a cash-basis return carries while the last general ledger file of an ordered move-in has not come */
const LINKS_WAITING_WORDS = 'Waiting for the last move-in file: sales not yet linked to payments. Until it comes these sales read as unpaid, so the figures are not ready to lodge.';
/** linksWaiting(conn, entity) → true when the NEWEST general ledger import was sent `later` (its payment links wait for a last file); a `last` or any later general ledger file clears it; false before b765 */
async function linksWaiting(conn, entity) {
  if (!(await schema.hasTable(TABLE))) return false;
  const found = await conn.query("SELECT proof->>'links_waiting' AS waiting FROM move_in_import WHERE entity_id = $1 AND kind = 'general_ledger' ORDER BY created_at DESC, import_id DESC LIMIT 1", [entity]);
  return !!found.rows.length && found.rows[0].waiting === 'true';
}
/** the keys a cash-basis return carries while the links wait: { links_waiting: true, words } or {} (the return puts `words` first among its notes) */
async function linksWaitingKeys(conn, entity) {
  return (await linksWaiting(conn, entity)) ? { links_waiting: true, words: LINKS_WAITING_WORDS } : {};
}
/** the latest imports with their proofs → { ready, why, imports[] } */
async function list(conn, entity) {
  if (!(await schema.hasTable(TABLE))) return { ready: false, why: NOT_STORED, imports: [] };
  const found = await conn.query(
    `SELECT import_id, source, company_id, source_country, country_how, kind, side, as_at, counts, proof, created_at FROM move_in_import
                           WHERE entity_id = $1 ORDER BY created_at DESC LIMIT ${LIST_MAX}`,
    [entity]
  );
  return { ready: true, why: null, imports: found.rows };
}

/** b766: does customer_list / supplier_list carry their contact id yet? */
async function sourcePairReady() {
  return (await schema.hasColumn('customer_list', 'source_ref')) && (await schema.hasColumn('supplier_list', 'source_ref'));
}
/** one read of a world, in its own savepoint: its rows, or `fallback` when the table cannot be read */
const readOf = (handle, read, fallback) => require('../db').trySavepoint(handle, read, fallback);
/** the tax IDs of the shop's parties */
const taxIdsOf = async (handle, entity) => (await handle.query(`SELECT party_id, scheme, value FROM party_tax_id WHERE owner_entity_id = $1`, [entity])).rows;
/** the customer and supplier list rows: which list each party is on, and its list id */
const listIdsOf = async (handle, entity) =>
  (
    await handle.query(
      `SELECT 'customer' AS side, customer_list_id AS id, customer_identity_id AS party_id FROM customer_list WHERE owner_entity_id = $1
         UNION ALL SELECT 'supplier', supplier_list_id, supplier_entity_id FROM supplier_list WHERE owner_entity_id = $1`,
      [entity]
    )
  ).rows;
/** their contact ids (source system + ref) kept on the list rows (b766) */
const sourceRefsOf = async (handle, entity) =>
  (
    await handle.query(
      `SELECT 'customer' AS side, customer_identity_id AS party_id, source_system, source_ref FROM customer_list WHERE owner_entity_id = $1 AND source_ref IS NOT NULL
         UNION ALL SELECT 'supplier', supplier_entity_id, source_system, source_ref FROM supplier_list WHERE owner_entity_id = $1 AND source_ref IS NOT NULL`,
      [entity]
    )
  ).rows;
/** the phone of each party (its own, else the sign-in contact), the ones that have one */
const phonesOf = async (handle, ids) =>
  (await handle.query(`SELECT identity_id AS party_id, COALESCE(NULLIF(phone, ''), otp_contact) AS phone FROM identities WHERE identity_id = ANY($1::uuid[])`, [ids])).rows.filter((row) => row.phone);
/** the parties side of a world: the shop's parties with their tax IDs, phones, list ids and their ids in the source system (each read in its own savepoint, none when the shop has no party) */
async function partiesWorld(handle, entity) {
  const out = { parties: await readOf(handle, () => require('./books-store').parties(handle, entity), []) };
  const ids = out.parties.map((item) => item.party_id);
  const rowsOf = (read) => readOf(handle, () => read(handle, entity), []);
  out.taxIds = ids.length ? await rowsOf(taxIdsOf) : [];
  out.phones = ids.length ? await readOf(handle, () => phonesOf(handle, ids), []) : [];
  out.listIds = ids.length ? await rowsOf(listIdsOf) : [];
  out.sourceRefs = ids.length && (await sourcePairReady()) ? await rowsOf(sourceRefsOf) : [];
  return out;
}

module.exports = { linksWaiting, linksWaitingKeys, LINKS_WAITING_WORDS, partiesWorld, sourcePairReady, importedBy_, build, store, companies, list, HOLD_CODES, NOT_STORED, TABLE };
