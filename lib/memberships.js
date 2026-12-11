// @stage tested
// @stage-note [CB CRM L1] The ONE writer of the per-shop memberships table (b297): who belongs to which group, append-only. First kind: lead_stage.
'use strict';
/**
 * lib/memberships.js — "what belongs together", one table, one writer (DECISIONS 2026-10-10).
 *
 * ⭐ APPEND-ONLY. A move is a new row; the latest row of (entity, item, kind) is where the item is now; the older rows are the history.
 * ⭐ ONE WRITER: add() checks the group is in the kind's dictionary, that the item exists AND belongs to this shop, then inserts. Nothing else
 *   writes the table. RLS (entity_id) is the second fence, the database's.
 * ⚠️ BEFORE b297 the table is absent: need() throws 503 { code: 'LEADS_NOT_MIGRATED' } in shopkeeper words; reads answer "not ready" — no jsonb fallback.
 * Trips: add() = 2 statements (item check, insert) inside the caller's transaction; latest() = 1 statement for any number of items.
 * ⭐ CRM-247: the item must be a LIVE party (lib/party-live) — a deleted party takes no stage.
 *
 * OWNS  the memberships table's one writer and its latest-row read
 * CALLED BY  routes/crm.js · lib/crm-leads.js · lib/crm-calls.js
 * FLOW  add / addMany → itemExists (live, this shop) → INSERT · latest → one SELECT
 * CARD  11-crm-and-marketing/crm-parties
 */
/** the kinds in code mirror membership_kind (b297); a new kind = a row there + a line here */
/** the stages a NEW lead can start in; 'customer' (the way back, A-F-46) is a move only: the party is a customer again and leaves the Leads list */
const LEAD_GROUPS = ['lead', 'demo', 'trial', 'parked', 'lost'];
const KINDS = {
  lead_stage: { item_type: 'party', groups: LEAD_GROUPS.concat('customer') }
};
const NOT_READY = 'Lead stages arrive after the next update.';
const refuse = (msg, status, code) => {
  const e = new Error(msg);
  e.status = status || 400;
  if (code) e.code = code;
  return e;
};
const schema = () => require('./schema');

/** is the memberships table there yet? (schema.hasTable: a yes is remembered, a no is asked again within a minute) */
const ready = () => schema().hasTable('memberships');
const live = (alias) => require('./party-live').liveSql(alias);
async function need() {
  if (!(await ready())) throw refuse(NOT_READY, 503, 'LEADS_NOT_MIGRATED');
}

/** does this item exist AND belong to this shop — and is it still LIVE (CRM-247: a deleted party takes no stage)? one statement */
async function itemExists(db, entity, item_type, item_id) {
  if (item_type !== 'party') return false;
  const result = await db.query(
    `SELECT EXISTS (SELECT 1 FROM customer_list c WHERE c.owner_entity_id = $1 AND c.customer_identity_id = $2 AND ${live('c')}) OR
            EXISTS (SELECT 1 FROM supplier_list s WHERE s.owner_entity_id = $1 AND s.supplier_entity_id = $2 AND ${live('s')}) AS ok`,
    [entity, item_id]
  );
  return !!(result.rows[0] && result.rows[0].ok);
}

/** add(db, entity, { kind, item_id, group, by }) → the new row. `db` is the caller's transaction (withEntity). */
async function add(db, entity, spec) {
  const kindDef = KINDS[spec && spec.kind];
  if (!kindDef) throw refuse('That grouping is not known.', 400, 'BAD_KIND');
  if (kindDef.groups.indexOf(spec.group) < 0) throw refuse('That is not one of the stages.', 400, 'BAD_GROUP');
  if (!(await itemExists(db, entity, kindDef.item_type, spec.item_id))) throw refuse('Not your party.', 404, 'NOT_FOUND');
  const result = await db.query(
    `INSERT INTO memberships (entity_id, item_type, item_id, kind, grp, by_user_id) VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING membership_id, item_id, kind, grp, at`,
    [entity, kindDef.item_type, spec.item_id, spec.kind, spec.group, spec.by || null]
  );
  return result.rows[0];
}

/** latest(db, entity, kind, ids?) → Map(item_id → { group, at }) — ONE statement for any number of items (ids omitted = the shop's whole kind) */
async function latest(db, entity, kind, ids) {
  const result = await db.query(
    `SELECT DISTINCT ON (item_id) item_id, grp, at FROM memberships WHERE entity_id = $1 AND kind = $2${ids ? ' AND item_id = ANY($3::uuid[])' : ''}
      ORDER BY item_id, at DESC, membership_id DESC`,
    ids ? [entity, kind, ids] : [entity, kind]
  );
  return new Map(result.rows.map((row) => [String(row.item_id), { group: row.grp, at: row.at instanceof Date ? row.at.toISOString() : String(row.at) }]));
}

/** one statement: every id is a live customer or supplier of this shop, else 404 NOT_FOUND ('Not your party.') */
async function mustAllBeLiveParties(db, entity, ids) {
  const have = await db.query(
    `SELECT customer_identity_id AS id FROM customer_list c WHERE c.owner_entity_id = $1 AND c.customer_identity_id = ANY($2::uuid[]) AND ${live('c')}
     UNION SELECT supplier_entity_id FROM supplier_list s WHERE s.owner_entity_id = $1 AND s.supplier_entity_id = ANY($2::uuid[]) AND ${live('s')}`,
    [entity, ids]
  );
  const owned = new Set(have.rows.map((row) => String(row.id)));
  if (ids.some((id) => !owned.has(id))) throw refuse('Not your party.', 404, 'NOT_FOUND');
}

/**
 * addMany(db, entity, { kind, items: [{ item_id, group }], by }) → the new rows — add() for a SET (L3: a CSV of leads): the same three checks
 * (kind · group · "exists AND is this shop's"), in ONE existence statement and ONE multi-row insert, never one per item.
 */
async function addMany(db, entity, spec) {
  const kindDef = KINDS[spec && spec.kind];
  if (!kindDef) throw refuse('That grouping is not known.', 400, 'BAD_KIND');
  const items = (spec && spec.items) || [];
  if (!items.length) return [];
  for (const entry of items) if (kindDef.groups.indexOf(entry.group) < 0) throw refuse('That is not one of the stages.', 400, 'BAD_GROUP');
  if (kindDef.item_type !== 'party') throw refuse('Not your party.', 404, 'NOT_FOUND');
  const ids = items.map((item) => String(item.item_id));
  await mustAllBeLiveParties(db, entity, ids);
  const result = await db.query(
    `INSERT INTO memberships (entity_id, item_type, item_id, kind, grp, by_user_id)
     SELECT $1, $2, v.id, $3, v.grp, $4 FROM unnest($5::uuid[], $6::text[]) AS v(id, grp)
     RETURNING membership_id, item_id, kind, grp, at`,
    [entity, kindDef.item_type, spec.kind, spec.by || null, ids, items.map((item) => item.group)]
  );
  return result.rows;
}

module.exports = {
  LEAD_GROUPS, KINDS, NOT_READY, ready, need, add, addMany, latest, itemExists };
