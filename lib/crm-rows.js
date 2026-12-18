'use strict';
/**
 * @stage tested
 * lib/crm-rows.js — the CRM's party read: the two list statements (customers, suppliers), the walk-ins, the shop's day and the consent rows, in one transaction
 * OWNER     cb-crm
 * RISK      plain
 * OWNS      rows(owner, { party?, stages?, consent?, noEmail? }) → the raw rows of both lists · shopRule (the shop's own high-value rule) · LIST_CAP — split out of lib/crm.js, no rule of its own: it reads and returns, lib/crm.js assemble() decides who is listed
 * CALLED BY lib/crm.js (list, one, and its re-exports rows · shopRule)
 * FLOW      owner ──▶ one transaction: customers (segment SQL, savepoint) ──▶ lead stages ──▶ suppliers ──▶ walk-ins ──▶ shop zone ──▶ consent ──▶ { cust, sup, walk, country, prefs, truncated }
 * CARD      11-crm-and-marketing/crm-parties
 */
const LIST_CAP = 5000;
const dbModule = () => require('../db');
const withEntity = (entity, fn) => dbModule().withEntity(entity, fn);
const trySavepoint = (db, fn, fallback) => dbModule().trySavepoint(db, fn, fallback);

/** the shop's own rule for high value, if it set one (identities.policy_flags.crm — the slot system_folders already uses) */
async function shopRule(db, owner) {
  const row = await trySavepoint(db, () => db.query(`SELECT to_jsonb(i.policy_flags)->'crm' AS crm FROM identities i WHERE i.identity_id = $1`, [owner]), {
    rows: []
  });
  const customer = (row.rows[0] && row.rows[0].crm) || {};
  return { pct: customer.high_value_pct, minBills: customer.high_value_min_bills };
}

/** the columns every party read shares: who they are, and what the SQL says about trading with them */
function partyColumns(emailMigrated) {
  const L = require('./local-identity'),
    T = require('./istest');
  /* the e-mail is the shop's own party_contact value (one fragment, lib/party-contact), never another shop's */
  return `i.identity_id AS party_id, i.display_name, i.user_id, i.bridge_id, ${require('./party-contact').emailSql('i', '$1', emailMigrated)} AS email, i.phone, i.otp_contact, i.gstn, i.status,
       i.entity_kind::text AS entity_kind, i.city::text AS city,
       ${L.onRailSql('i')} AS on_rail, ${T.sameWorldSql('i', '$1')} AS same_world`;
}

/** is the shop's party e-mail store (b839) there? A caller that never shows the address (remove) skips the schema ask */
async function emailStoreAsked(opt) {
  return !opt.noEmail && (await require('./party-contact').ready());
}

/**
 * rows(owner, { party? }) → { cust, sup, walk, truncated } — the raw rows of both lists (merged / hidden / other worlds
 * still in them: assemble() decides). Two statements for the whole shop, never one per party. `party` narrows both to one id.
 */
async function rows(owner, opt) {
  const options = opt || {},
    args = options.party ? [owner, options.party] : [owner];
  /* every statement of the read runs in this one transaction (one trip per list, never one per party) */
  return withEntity(owner, async (db) => {
    const { cust, stagesOn, emailMigrated } = await readCustomers(db, owner, options, args);
    const supplierRows = await readSuppliers(db, options, args, emailMigrated);
    const walkRead = await readWalkIns(db, owner, options);
    /* the shop's zone (else its country) → its day, for what is late (one rule: crm-followups isLate; books-hooks.dayOf reads either — M210). A plain read of the identity row — no savepoint */
    const country = await require('./crm-followups').zoneOfShop(db, owner); /* T2-NATDEF: unstated → dayOf's UTC, never India's day */
    /* consent (MKT-SRV1 G1 · G5): the newest b306 row per (party, channel, purpose), ONE statement in this same transaction; null = b306 not run */
    const privacy = require('./privacy');
    const prefs = options.consent ? await trySavepoint(db, () => db.query(privacy.LATEST_SQL(!!options.party), args), null) : null;
    return {
      country,
      leads_ready: stagesOn,
      prefs: prefs ? privacy.contactPrefs(prefs.rows) : null,
      cust: cust.rows,
      sup: supplierRows.rows,
      walk: walkRead.rows,
      truncated: cust.rows.length > LIST_CAP || supplierRows.rows.length > LIST_CAP || !!walkRead.truncated
    };
  });
}

/** the customer list rows (segment SQL with the shop's own rule, else the base segment) and, when asked, every lead's stage → { cust, stagesOn, emailMigrated } */
async function readCustomers(db, owner, options, args) {
  const customerGroups = require('./customer-groups'),
    memberships = require('./memberships');
  const rule = await shopRule(db, owner),
    emailMigrated = await emailStoreAsked(options);
  const custSql = (seg) => `SELECT ${partyColumns(emailMigrated)}, cl.customer_list_id, cl.customer_type, cl.added_via, cl.txn_count, cl.last_txn_at,
           to_jsonb(cl)->'groups' AS groups, ${seg} AS segment, cl.segment_override,
           to_jsonb(cl)->>'merged_into' AS merged_into, to_jsonb(cl)->>'hidden_at' AS hidden_at, to_jsonb(cl)->>'party_no' AS party_no
      FROM customer_list cl JOIN identities i ON i.identity_id = cl.customer_identity_id
     WHERE cl.owner_entity_id = $1 AND cl.customer_identity_id <> $1${options.party ? ' AND cl.customer_identity_id = $2' : ''}
     ORDER BY lower(i.display_name) LIMIT ${LIST_CAP + 1}`;
  /* high_value reads party_item; before b273 that is 42P01 → the segment without it, never a failure */
  let cust = await trySavepoint(db, () => db.query(custSql(customerGroups.segmentSql(rule)), args), null);
  if (!cust) cust = await db.query(custSql(customerGroups.SEGMENT_SQL_BASE), args);
  /* a lead's stage lives in memberships (b297); absent = nobody has one yet. The Leads list always asks (it must say so); a record only when it is a lead */
  const ids = cust.rows.filter((item) => item.added_via === 'lead').map((item) => item.party_id);
  const stagesOn = !!options.stages && (options.stages === 'always' || ids.length > 0) && (await memberships.ready());
  if (stagesOn) {
    /* ONE statement for every lead's stage, in this same transaction */
    const stages = ids.length ? await memberships.latest(db, owner, 'lead_stage', ids) : new Map();
    cust.rows.forEach((item) => {
      const stage = stages.get(String(item.party_id));
      if (stage) {
        item.lead_stage = stage.group;
        item.lead_at = stage.at;
      }
    });
  }
  return { cust, stagesOn, emailMigrated };
}

/** the supplier list rows */
function readSuppliers(db, options, args, emailMigrated) {
  return db.query(
    `SELECT ${partyColumns(emailMigrated)}, sl.supplier_list_id, sl.category, sl.preferred, sl.supply_kind, sl.added_via,
           to_jsonb(sl)->>'notes' AS notes,
           to_jsonb(sl)->>'merged_into' AS merged_into, to_jsonb(sl)->>'hidden_at' AS hidden_at, to_jsonb(sl)->>'party_no' AS party_no
      FROM supplier_list sl JOIN identities i ON i.identity_id = sl.supplier_entity_id
     WHERE sl.owner_entity_id = $1 AND sl.supplier_entity_id <> $1${options.party ? ' AND sl.supplier_entity_id = $2' : ''}
     ORDER BY lower(i.display_name) LIMIT ${LIST_CAP + 1}`,
    args
  );
}

/** walk-ins: a phone that holds points and nobody has claimed (the net of a claimed phone is 0) — only on the whole list */
function readWalkIns(db, owner, options) {
  if (options.party) return { rows: [], truncated: false };
  const rewardStore = require('./reward-store');
  return trySavepoint(
    db,
    async () => rewardStore.walkIns(db, owner) /* ONE reader: what the till would spend (lib/reward-store.walkIns) */,
    { rows: [], truncated: false }
  );
}

module.exports = { LIST_CAP, shopRule, rows };
