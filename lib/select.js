// CARD 01-rail-core-the-chit/folders
// OWNS  the one list read over a shop's chit copies (chit_status ⨝ chit_header).
// CALLED BY  lib/open-orders.js · lib/home-facts.js · routes/chits.js lists · folders.
// FLOW  sel → where clauses (every value a $n) → one SELECT → rows
'use strict';
// lib/select.js — WHICH CHITS. One resolver, every caller.
//
// ── ⚠️ WHY THIS EXISTS: FOUR FEATURES TURNED OUT TO BE TWO OPERATIONS ────────────────────────────────────────────
// Athi asked for folder metrics, folder rules, a counterparty scorecard, tolerance thresholds and SLA-style clocks,
// and asked what overlaps. Nearly all of it:
//
//     folder metrics       = MEASURE( SELECT by folder )
//     counterparty scorecard = MEASURE( SELECT by counterparty )
//     an SLA / ageing view = MEASURE( SELECT by filter )
//     a folder rule        = MATCH one chit against the same condition shape
//
// So there are two primitives — resolve a SET (here) and measure it (lib/measure.js) — not four features. That is
// the conclusion every reference system reached independently: Gmail, Jira and ServiceNow all hang metrics, rules
// and automation off ONE saved selector rather than building three mechanisms. See SPEC-folder-skills.md.
//
// ── ⚠️ IT ONLY EVER RETURNS THE CALLER'S OWN COPIES ─────────────────────────────────────────────────────────────
// Every query runs inside withEntity() AND names the entity in the WHERE clause. A chit is co-held: the
// counterparty holds their own row with their own status, their own filing and their own read time. Reading theirs
// would be a tenancy breach wearing a feature — and it is also why the scorecard is honest, because it is computed
// only from what we legitimately hold.
const { withEntity } = require('../db');
const counterBill = require('./counter-bill'); /* the ONE pick of a bill's total, as SQL (ACC-206 C2) */
const folderInventory = require('./folder-inventory'); /* the ONE document classification — the inbox reads the same one */

/**
 * ⭐ WHO THE OTHER SIDE IS, as one SQL fragment (MKT 22 Oct 2026) — COLS paints it as `counterparty_id` and the `counterparty_ids` filter matches on the SAME
 * expression, so a COUNTER BILL that names its customer is found by that customer (the single `counterparty_id` filter below still reads recipients only).
 * Over the aliases cs (chit_status) and ch (chit_header). No backticks inside: the COLS template literal embeds it.
 */
/** a copy the shop addressed to ITSELF (a counter bill, a paper bill received at the door): the other side lives in business_json, not on the header */
const SELF_ADDRESSED_SQL = `ch.sender_entity_id = cs.entity_id AND ch.all_recipients->1->>'entity_id' = cs.entity_id::text`;
/** cast only when the value IS a uuid (a typed name in the slot must never 500 the list) */
const UUID_SQL = `'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`;
/* R124 (2026-10-24): a paper bill RECEIVED at the counter is self-addressed too — its supplier is business_json.party (the counter's pick, FIELDS party.party_id + name).
   Unpaid bills › Received named the shop itself (lib/select named a received copy by its sender). Same arm as the customer's, the party's slot. */
/** the customer a bill names: the SQL twin of books-hooks.partyFromCustomer, same slots in the same order (FW24-W07: a sale from the Bank sheet carries party_id, a till bill identity_id) */
const CUSTOMER_ID_SQL = `COALESCE(NULLIF(ch.business_json->'customer'->>'party_id', ''), NULLIF(ch.business_json->'customer'->>'identity_id', ''), NULLIF(ch.business_json->'customer'->>'entity_id', ''))`;
const COUNTERPARTY_ID_SQL = `(CASE WHEN ${SELF_ADDRESSED_SQL}
          AND ${CUSTOMER_ID_SQL} ~* ${UUID_SQL}
       THEN (${CUSTOMER_ID_SQL})::uuid
     WHEN ${SELF_ADDRESSED_SQL}
          AND ch.business_json->'party'->>'party_id' ~* ${UUID_SQL}
       THEN (ch.business_json->'party'->>'party_id')::uuid
     WHEN cs.direction = 'received' THEN ch.sender_entity_id
     ELSE (ch.all_recipients->1->>'entity_id')::uuid END)`;

/**
 * The columns every measurement needs, joined once.
 *
 * `counterparty_*` is resolved HERE rather than by each caller, because "who is the other side" is direction-
 * dependent and getting it backwards is silent: on a RECEIVED copy the other side is the sender; on a SENT copy it
 * is the first receiver in all_recipients. A scorecard that mixed those up would score you against yourself.
 */
/** the two stored paths a document's OWN date is read from (the invoice block's DocDtls object, and the counter's billed_at): selected whole, read by tax-lines.documentDayOf and nowhere else. ONE fragment for COLS and COUNT_COLS (REPORT-AGE-DOCDATE-1). */
/** a row with its document's own day made (doc_day, YYYY-MM-DD or null) by the ONE date reader tax-lines.documentDayOf; the two stored paths are dropped so no wide row carries them */
function withDocDay(row) {
  const { doc_dtls: stored, billed_at: billed, ...rest } = row;
  return { ...rest, doc_day: require('./tax-lines').documentDayOf({ doc_dtls: stored, billed_at: billed }) };
}
const DOC_DATE_SQL = `ch.business_json->'invoice'->'DocDtls' AS doc_dtls, ch.business_json->>'billed_at' AS billed_at`;
const COLS = `
  cs.chit_id, cs.current_status, cs.direction, ch.role AS role, cs.folder_id, cs.read_at, cs.archived_at,
  /* ⚠️ ASSIGNED vs UNASSIGNED is a SEGREGATION, not a status — a chit can be open-and-unassigned or
     open-and-assigned, and conflating them hides the pile nobody has picked up, which is the one worth seeing. */
  cs.assigned_to_actor_id, cs.assigned_to_actor_display_name,
  cs.created_at AS filed_at, cs.updated_at AS touched_at,
  /* ⚠️ THE SUBJECTS ARE NOT OPTIONAL. Without them the subject and text rule terms could never match — the matcher
     would compare against undefined and quietly return false for every chit, so a rule would look enabled and file
     nothing. Caught by the preview showing "(no subject)" against 154 real matches.
     (No backticks in this comment: COLS is a template literal.) */
  ch.manual_subject, ch.auto_subject,
  /* M179: the column is timestamp WITHOUT zone (now() in the session zone) - node would read it in ITS zone, a 5½ h slip on an IST box. Pin it to the session zone so the instant is right everywhere. */
  (ch.created_at AT TIME ZONE current_setting('TimeZone')) AS created_at, ch.purpose, ch.sender_entity_id, ch.sender_entity_display_name,
  ${DOC_DATE_SQL},
  ch.all_recipients, ch.summary_json,
  (ch.business_json ? 'job') AS is_job_chit,
  ${counterBill.billTotalSql('ch')} AS value,
  ch.summary_json->>'currency_code'          AS currency,
  /* ⚠️ COMPUTED, NOT A COLUMN. open_dispute_count/resolved_dispute_count look like fields on chit_header because
     the API returns them under those names — they are subqueries in routes/chits.js. Reading them as columns 500s.
     Same subquery here so a folder, a scorecard and the chit list all count a dispute the same way. */
  (SELECT COUNT(*) FROM chit_disputes cd WHERE cd.chit_id = ch.chit_id AND cd.entity_id = ch.entity_id AND cd.status = 'open')     AS open_disputes,
  (SELECT COUNT(*) FROM chit_disputes cd WHERE cd.chit_id = ch.chit_id AND cd.entity_id = ch.entity_id AND cd.status = 'resolved') AS resolved_disputes,
  /* ⚠️ WX-O2C (2026-10-13): a COUNTER BILL is addressed to the shop itself (recipient = the holder) — its customer is business_json.customer.
     Unpaid bills › Issued named every credit bill "Simulated Stores". A self-addressed copy now names that customer (a uuid only when it is one). */
  ${COUNTERPARTY_ID_SQL}          AS counterparty_id,
  CASE WHEN ${SELF_ADDRESSED_SQL}
            AND COALESCE(ch.business_json->'customer'->>'name', '') <> ''
         THEN ch.business_json->'customer'->>'name'
       /* R124: my receipt of a LOCAL supplier's paper bill — the party the counter picked or the name typed at the door */
       WHEN ${SELF_ADDRESSED_SQL}
            AND COALESCE(ch.business_json->'party'->>'name', '') <> ''
         THEN ch.business_json->'party'->>'name'
       WHEN cs.direction = 'received' THEN ch.sender_entity_display_name
       ELSE ch.all_recipients->1->>'display_name' END               AS counterparty_name,
  /* ⭐ WHAT KIND OF DOCUMENT THIS COPY IS (lib/folder-inventory docSql) — a system folder's rule (doc) reads it, and the
     Task/Order lists leave out the same kinds, so a folder and the inbox cannot disagree about what is a bill. */
  (${folderInventory.docSql('ch', 'cs')}) AS doc_kind,
  /* R124: the number a bill is known by — MINE (bill_no: the counter's sale, a rail bill) else THEIRS on a paper bill received at the door
     (their_bill.no, the one slot for it; never business_json.invoice, which is the FROZEN tax invoice — tax-copy.freezeOnComplete) */
  COALESCE(ch.business_json->>'bill_no', NULLIF(${folderInventory.theirNoSql('ch')}, '')) AS bill_no,
  /* the amount a chit carries when summary_json has no total (a payment advice: the payment; an expense: its amount; an invoice: the grand total) -
     read by the CRM chits list, which showed such chits as 0.00 (small-fixes round) */
  COALESCE((ch.business_json->'payment_advice'->>'amount')::numeric, (ch.business_json->'expense'->>'amount')::numeric, (ch.business_json->'invoice'->>'grand_total')::numeric) AS alt_value,
  ch.business_json->>'kind'                  AS biz_kind,
  /* TO1: the DECLARED side of an order ('buy' | 'sell' | null) - lib/open-orders sideOf reads it; the work list needs it for every order without a second read */
  ch.business_json->>'side'                  AS biz_side`;

/**
 * COUNT_COLS — the columns the Home counts read, and no more (lane homeNarrow, 1129). Home's in / out / tasks / stuck / open come from
 * work-rows.classify + workflow.tabOf/kindOf/stageOf and lib/measure (money:false); those read exactly COUNT_FIELDS (tests/home-narrow-fields.test.cjs
 * traces it: a rule that reads a field not listed fails the test). Same expressions as COLS for every column kept; left out are the wide jsonb
 * (summary_json, all_recipients), the two dispute subselects, the bill total and the counterparty CASEs. business_json is read as paths only.
 */
const COUNT_FIELDS = ['chit_id', 'current_status', 'direction', 'role', 'read_at', 'touched_at', 'created_at', 'doc_day', 'purpose', 'sender_entity_id', 'is_job_chit', 'doc_kind', 'biz_side'];
const COUNT_COLS = `
  cs.chit_id, cs.current_status, cs.direction, ch.role AS role, cs.read_at, cs.updated_at AS touched_at,
  (ch.created_at AT TIME ZONE current_setting('TimeZone')) AS created_at, ch.purpose, ch.sender_entity_id,
  ${DOC_DATE_SQL},
  (ch.business_json ? 'job') AS is_job_chit,
  (${folderInventory.docSql('ch', 'cs')}) AS doc_kind,
  ch.business_json->>'side'                  AS biz_side`;

/** `status` = one current_status; ORD-FIX O2 `status_not:[…]` leaves those out (open-orders: a rejected / cancelled order is not a task) */
function putStatus(selection, addClause) {
  if (selection.status) addClause('cs.current_status = $?', String(selection.status));
  if (Array.isArray(selection.status_not) && selection.status_not.length) addClause('cs.current_status <> ALL($?::text[])', selection.status_not.map(String));
}
/** Either direction of trade with one counterparty. The OR is the point: a scorecard that only counted what they sent you would miss every order you placed with them. */
function putCounterparty(where, args, counterpartyId) {
  args.push(counterpartyId);
  const n = '$' + args.length;
  where.push(`( (cs.direction = 'received' AND ch.sender_entity_id = ${n}::uuid)
              OR  (cs.direction = 'sent'     AND ch.all_recipients @> jsonb_build_array(jsonb_build_object('entity_id', ${n}::text))) )`);
}
/** the WHERE of one list read: every value a $n, keys matched against a fixed list → { where: [conditions], args } */
function whereOf(entity_id, selector) {
  const where = ['cs.entity_id = $1', 'cs.deleted_at IS NULL'];
  const args = [entity_id];
  const put = (sql, val) => {
    args.push(val);
    where.push(sql.replace('$?', '$' + args.length));
  };

  where.push(selector.archived ? 'cs.archived_at IS NOT NULL' : 'cs.archived_at IS NULL');
  if (selector.folder_id) put('cs.folder_id = $?::uuid', selector.folder_id);
  if (selector.chit_id) put('cs.chit_id = $?::uuid', selector.chit_id); /* TO1: one chit's copies (a self-chit has two) */
  if (selector.direction === 'sent' || selector.direction === 'received') put('cs.direction = $?', selector.direction);
  putStatus(selector, put);
  if (selector.since) put('ch.created_at >= $?::timestamp', selector.since);
  if (selector.until) put('ch.created_at < $?::timestamp', selector.until); /* MKT: the window's far edge (exclusive) */
  /* MKT: any of these people, counter bills that NAME the customer included (counterparty_id above cannot see those) */
  if (Array.isArray(selector.counterparty_ids)) put(`${COUNTERPARTY_ID_SQL} = ANY($?::uuid[])`, selector.counterparty_ids.map(String));
  if (selector.purpose) put('ch.purpose = $?', String(selector.purpose));
  /* ⭐ WX-O2C (2026-10-13): own_bills:false leaves MY counter bills out AT THE DATABASE. lib/open-orders read the 300 most recent 'order' heads and
     dropped the bills afterwards — a counter busier than 300 bills in 120 days (the three-year shop: ~1,100) never saw its online orders at the till. */
  where.push(require('./assign-register').seatClosedSql('ch', 'cs')); /* H-h1-008: a seat's lists leave out a client job another person holds (rows, totals and counts alike): the list twin of mayReadJob */
  if (selector.own_bills === false) where.push("NOT (COALESCE(ch.business_json ? 'bill_no', false) AND ch.sender_entity_id = cs.entity_id)");
  /* one or more document kinds (a system folder's own pre-filter; its rule is still matched over the rows) */
  if (Array.isArray(selector.docs) && selector.docs.length) put(`(${folderInventory.docSql('ch', 'cs')}) = ANY($?::text[])`, selector.docs.map(String));
  if (selector.counterparty_id) putCounterparty(where, args, selector.counterparty_id);

  return { where, args };
}

/**
 * rows(entity_id, sel) — resolve a selector to the caller's own chit copies.
 *
 * sel:
 *   { folder_id }        everything filed in one folder
 *   { chit_id }          one chit's own copies (the work sheet)
 *   { counterparty_id }  everything traded with one other entity (either direction)
 *   { direction }        'sent' | 'received'
 *   { status }           one current_status
 *   { since }            ISO date — chits created on or after
 *   { until }            ISO date — chits created before (MKT: with since, a window)
 *   { counterparty_ids } [uuid] — chits whose OTHER SIDE is any of these, a counter bill's named customer included (MKT)
 *   { archived }         false (default) | true
 *   { counts_only }      true → only COUNT_FIELDS (Home's counts); never for a list that paints a row
 *   { own_bills }        false → leave out MY counter bills (business_json.bill_no, sender = me): a record, never an open order (WX-O2C)
 *
 * ⚠️ EVERY VALUE IS PARAMETERISED. This builds SQL from a caller-supplied object, which is exactly the shape that
 * becomes an injection hole the first time someone concatenates "just this one" — so nothing here is ever
 * interpolated: keys are matched against a fixed list, values always become $n.
 */
async function rows(entity_id, sel = {}) {
  const { where, args } = whereOf(entity_id, sel);
  const rowCap = Math.max(1, Math.min(5000, Number(sel.limit) || 2000));
  const answer = await withEntity(entity_id, (db) =>
    db.query(
      `SELECT ${sel.counts_only ? COUNT_COLS : COLS}
       FROM chit_status cs
       JOIN chit_header ch ON ch.chit_id = cs.chit_id AND ch.entity_id = cs.entity_id AND ch.direction = cs.direction
      WHERE ${where.join(' AND ')}
      ORDER BY ch.created_at DESC
      LIMIT ${rowCap}`,
      args
    )
  );
  return answer.rows.map(withDocDay);
}

/**
 * counterparties(entity_id, opts) — everyone this entity has actually traded with, newest first.
 *
 * Derived from the chits themselves, NOT from a contacts list: a scorecard should describe who you really deal
 * with, and a saved supplier you have never traded with has nothing to score.
 */
async function counterparties(entity_id, opts = {}) {
  const list = await rows(entity_id, { since: opts.since, limit: 5000 });
  const traded = new Map();
  for (const chit of list) {
    if (!chit.counterparty_id || chit.counterparty_id === entity_id) continue; // self-chits have no other side
    const partyId = String(chit.counterparty_id);
    if (!traded.has(partyId)) traded.set(partyId, { counterparty_id: partyId, name: chit.counterparty_name, chits: 0, last_at: chit.created_at });
    const party = traded.get(partyId);
    party.chits++;
    if (new Date(chit.created_at) > new Date(party.last_at)) party.last_at = chit.created_at;
  }
  return [...traded.values()].sort((first, second) => second.chits - first.chits);
}

module.exports = { rows, counterparties, withDocDay, COUNT_FIELDS };
