'use strict';
// @stage tested
// CARD 01-rail-core-the-chit/folders
// FLOW INVENTORY rows → docSql / docOf (one classification, SQL and JS) · theirNoSql (their bill number, one spelling) → lib/select COLS, folder views, books-store.billNos
// CALLED BY lib/bill-privacy.js, lib/bill-steps.js, lib/folder-views.js, lib/select.js, routes/chits.js (+1 more)   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// @stage-note THE FOLDER INVENTORY — every system folder a shop has, numbered with its ledger, as ONE data table; the
// @stage-note one classification of a chit copy into a document kind (SQL and JS compiled from the same rows).
/**
 * lib/folder-inventory.js — WHICH FOLDERS A SHOP HAS UNDER ITS WORK, AND WHERE EACH ONE GOES IN THE LEDGER.
 *
 * Athi, 2026-10-01: *"we need to have an inventory of what folders are required under task and possibly number them
 * associated with the ledger number so it goes directly there, so there is a relation as well … if the same has to be in
 * multiple places, it can be showcased in different places if they are tagged."* — and the same day: *"enabled or
 * disabled using a checkbox, so it won't unnecessarily fill the task."*
 *
 * ⭐ A SYSTEM FOLDER IS A VIEW, NOT A PLACE. Its contents are its rule's matches (lib/match.js, the vocabulary every
 * folder rule speaks), so one chit shows in "Bills · Received" AND a supplier's own view folder without being moved —
 * and keeps the single filing (chit_status.folder_id) the person gave it with 📁 Move.
 *
 * ⭐ NOTHING IS SEEDED. A system folder is this table's row plus the shop's on/off switch (policy_flags.system_folders,
 * no migration): there is no per-shop row that could drift from the table, nothing to run, and the folders exist the
 * moment the code does. Its id is fixed per code (sysId) so every folder route (/:id/chits, /:id/rules) takes it as is.
 *
 * ⭐ THE CODE IS THE LEDGER'S NUMBER — `B-2100` is Bills received, posted to 2100 Suppliers (Sundry Creditors) on
 * acceptance. tests/folder-inventory.test.cjs holds every code to lib/accounts-packs.js, so a renumbered chart turns
 * the test red rather than leaving a folder pointing at the wrong ledger.
 */
const crypto = require('crypto');
const { CASH_ROLES } = require('./cash-roles'); /* ONE-FIGURE RC9 */

/**
 * ── THE INVENTORY ─────────────────────────────────────────────────────────────────────────────────────────────
 *   code          shown beside the name; the number is the ledger code of `role` (or the first code of `group`)
 *   role / group  the accounts-packs ROLE (or GROUP) the folder's documents post to; `also` = the other roles it touches
 *   kind          'view' — membership is `when` (lib/match.js) · 'track' — the existing Task / Order list itself
 *   when          the rule. ⚠️ `doc` is the ONE classification below; the inbox reads the same one.
 *   leaves_inbox  its documents are not tasks: they leave the Task / Order lists whether the folder is on or off
 *   on            the default switch for a shop that has never chosen (Settings › Folders, owner only)
 *   side          the Bills tab it is (received · issued)
 *   msg           ⭐ THE MESSAGING LEVEL of the steps this folder OWNS (Athi, 2026-10-01): 'external' — written to my history
 *                 AND the other party's · 'internal' — my history only · 'none' — no message written at all. The value
 *                 here is the platform's CEILING: a shop may only RESTRICT it (external → internal → none, owner only),
 *                 never widen it. The level of the folder of the party who TOOK the step decides. Default: a payment
 *                 against a bill (R-1400) is external, like a remittance advice; goods checked and the bill accepted
 *                 (B-2100), the seller's own steps (B-1300), expenses and returns are internal and can never be made
 *                 external. The dispute (DSP) is external and cannot be restricted. lib/bill-privacy reads it.
 */
const INVENTORY = [
  /* code       name                 role / group                                kind     rule                       leaves  on    */
  {
    code: 'B-2100',
    name: 'Bills · Received',
    role: 'creditors',
    kind: 'view',
    when: { doc: 'bill_received' },
    leaves_inbox: true,
    on: true,
    side: 'received',
    msg: 'internal'
  },
  {
    code: 'B-1300',
    name: 'Bills · Issued',
    role: 'debtors',
    kind: 'view',
    when: { doc: 'bill_issued' },
    leaves_inbox: true,
    on: true,
    side: 'issued',
    msg: 'internal'
  },
  {
    code: 'R-1400',
    name: 'Receipts',
    role: 'cash',
    also: CASH_ROLES.filter((cash) => cash !== 'cash'),
    kind: 'view',
    when: { doc: 'receipt' },
    leaves_inbox: false,
    on: true,
    msg: 'external'
  },
  { code: 'E-6000', name: 'Expenses', group: 'indirect_expenses', kind: 'view', when: { doc: 'expense' }, leaves_inbox: false, on: false, msg: 'internal' },
  {
    code: 'RT-4090',
    name: 'Returns',
    role: 'sales_returns',
    also: ['purchase_returns'],
    kind: 'view',
    when: { doc: 'return' },
    leaves_inbox: false,
    on: false,
    msg: 'internal'
  },
  { code: 'T', name: 'Tasks', kind: 'track', scope: 'task', fixed: true, on: true },
  { code: 'O', name: 'Orders', kind: 'track', scope: 'order', fixed: true, on: true },
  /* the dispute: not a folder of its own, the one record both parties of a bill always share — listed so the flag is SEEN */
  { code: 'DSP', name: 'Disputes', kind: 'dispute', fixed: true, on: true, msg: 'external', msg_fixed: true }
];

/**
 * ── WHAT KIND OF DOCUMENT A COPY IS — the ONE classification, as data ─────────────────────────────────────────
 * First row that holds wins. `sender`: 'me' (the holder sent it — its own counter bill), 'other' (another business
 * sent it), 'none' (no sender). `counter_bill`: a bill number from a till (tax-copy.counterIssued). `kind`: the
 * business_json kind. Compiled to SQL (docSql) for the inbox and every folder read, and to JS (docOf) for tests and
 * any caller holding a row — one table, so the two cannot be edited apart.
 *   ⚠️ These are the same tests the ledger makes: tax-copy.billReceived (invoice or a counter bill, sent by another) and
 *   tax-copy.counterIssued (bill_no + till.id). tests/folder-inventory.test.cjs holds docOf to both.
 */
const ORDERISH = ['order', 'offer', 'subscription'];
const DOC_RULES = [
  { doc: null, when: { sender: 'none' } },
  { doc: 'bill_issued', when: { purpose: ORDERISH, counter_bill: true, sender: 'me' } },
  { doc: 'bill_received', when: { purpose: ORDERISH, counter_bill: true, sender: 'other' } },
  { doc: 'bill_received', when: { purpose: ['invoice'], sender: 'other' } },
  { doc: 'return', when: { purpose: ['credit_note'] } },
  /* ⭐ F10: a counter receipt carrying the supplier's bill (their bill no. AND total) IS the supplier bill — Bills · Received, accepted
     like one (lib/books-hooks buyerGate); without their bill it stays a goods receipt (the next row). tax-copy.capturedBill is this test. */
  { doc: 'bill_received', when: { purpose: ['receipt'], their_bill: true } },
  { doc: 'receipt', when: { purpose: ['receipt'] } },
  { doc: 'receipt', when: { purpose: ['general'], kind: 'payment_received' } },
  { doc: 'expense', when: { purpose: ['expense'] } }
];

const sqlLiteral = (senderAlias) => "'" + String(senderAlias).replace(/'/g, "''") + "'"; /* only ever fed the constants above */
/**
 * theirNoSql(header) — the SUPPLIER's number on my receipt of their paper bill (business_json.their_bill.no, the one slot the counter's
 * Receive fills), as SQL text over a chit_header alias: trimmed, '' or NULL when blank. The ONE spelling of "their number": docSql's
 * their_bill term (COALESCE(…, '') <> ''), lib/select bill_no (Unpaid bills › Received, R124) and books-store.billNos (the pay sheet, R123)
 * all read it, each wrapping blank → NULL its own way. ⚠️ docSql's rendering is frozen VERBATIM in migrations/archive/b619 (the
 * notifications feed's dry run, tests/notif-feed-dryrun.test.cjs) — change the bytes here and that file must be regenerated.
 * Never business_json.invoice: that key is the FROZEN tax invoice (tax-copy.freezeOnComplete), not a number.
 */
const theirNoSql = (header) => `btrim(${header || 'ch'}.business_json->'their_bill'->>'no')`;
/** docSql(ch, cs) — the classification as a SQL CASE over a chit_header alias and its chit_status alias */
function docSql(chitAliasArg, senderAliasArg) {
  const chitAlias = chitAliasArg || 'ch',
    senderAlias = senderAliasArg || 'cs';
  /* one rule's term as SQL: the key names the test, the list is what it asks for */
  const term = (k, list) => {
    if (k === 'sender')
      return list === 'none'
        ? `${chitAlias}.sender_entity_id IS NULL`
        : list === 'me'
          ? `${chitAlias}.sender_entity_id = ${senderAlias}.entity_id`
          : `${chitAlias}.sender_entity_id <> ${senderAlias}.entity_id`;
    if (k === 'purpose') return `${chitAlias}.purpose IN (${list.map(sqlLiteral).join(', ')})`;
    if (k === 'counter_bill') return `(COALESCE(${chitAlias}.business_json->>'bill_no', '') <> '' AND COALESCE(${chitAlias}.business_json->'till'->>'id', '') <> '')`;
    if (k === 'kind') return `${chitAlias}.business_json->>'kind' = ${sqlLiteral(list)}`;
    if (k === 'their_bill')
      return `(COALESCE(${theirNoSql(chitAlias)}, '') <> '' AND COALESCE(${chitAlias}.business_json->'their_bill'->>'total', '') <> '')`;
    throw new Error('docSql: unknown term ' + k);
  };
  return (
    'CASE ' +
    DOC_RULES.map(
      (item) =>
        'WHEN ' +
        Object.keys(item.when)
          .map((k) => term(k, item.when[k]))
          .join(' AND ') +
        ' THEN ' +
        (item.doc ? sqlLiteral(item.doc) : 'NULL')
    ).join(' ') +
    ' END'
  );
}
/** a receipt's their_bill names a number AND a total — the same test docSql's `their_bill` term makes (JSON null / '' = absent) */
function theirBill(businessJson) {
  const tb = businessJson && businessJson.their_bill;
  return !!(tb && typeof tb === 'object' && String(tb.no == null ? '' : tb.no).trim() !== '' && tb.total != null && String(tb.total) !== '');
}
/** the `sender` term of docOf: 'none' no sender entity · 'me' my own entity sent it · anything else another entity did */
function senderHolds(senderId, viewerId, wanted) {
  if (wanted === 'none') return !senderId;
  return !!senderId && (wanted === 'me') === (String(senderId) === String(viewerId));
}
/** the `counter_bill` term of docOf: a bill number raised at a counter (a till id) */
function counterBill(businessJson) {
  return !!(businessJson.bill_no && String(businessJson.bill_no) !== '' && businessJson.till && businessJson.till.id && String(businessJson.till.id) !== '');
}
/** docOf(row, me) — the same classification in JS: row { purpose, sender_entity_id, business_json } held by `me` */
function docOf(row, viewerId) {
  const chit = row || {},
    businessJson = chit.business_json && typeof chit.business_json === 'object' ? chit.business_json : {};
  const holds = (k, wanted) => {
    if (k === 'sender') return senderHolds(chit.sender_entity_id, viewerId, wanted);
    if (k === 'purpose') return wanted.indexOf(String(chit.purpose || '')) >= 0;
    if (k === 'counter_bill') return counterBill(businessJson);
    if (k === 'kind') return businessJson.kind === wanted;
    if (k === 'their_bill') return theirBill(businessJson);
    return false;
  };
  for (const r of DOC_RULES) if (Object.keys(r.when).every((item) => holds(item, r.when[item]))) return r.doc;
  return null;
}

/** the document kinds that are not tasks — they leave the Task / Order lists (whatever the switches say) */
const LEAVES = INVENTORY.filter((item) => item.leaves_inbox).map((item) => item.when.doc);
/**
 * ⭐⭐ THE INBOX PREDICATE — the ONE expression the Task and Order lists add, built from the same docSql the folders
 * read through lib/select.js. A copy is in the inbox exactly when it is in no leaving folder; nothing else leaves.
 */
function inboxSql(chitAliasArg, senderAliasArg) {
  return `(COALESCE((${docSql(chitAliasArg, senderAliasArg)}), '') NOT IN (${LEAVES.map(sqlLiteral).join(', ')}) AND ${require('./assign-register').seatClosedSql(chitAliasArg, senderAliasArg)})`; /* H-h1-008: the same list also leaves out a client job another person holds (assign-register seatClosedSql, the list twin of mayReadJob) */
}

/** a fixed id per code — a name-based (v5-shaped) uuid, the same for every shop; only ever read with the caller's entity */
function sysId(code) {
  const b = crypto
    .createHash('sha1')
    .update('chitbridge:system-folder:' + code)
    .digest();
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const x = b.subarray(0, 16).toString('hex');
  return x.slice(0, 8) + '-' + x.slice(8, 12) + '-' + x.slice(12, 16) + '-' + x.slice(16, 20) + '-' + x.slice(20, 32);
}
const BY_ID = new Map(INVENTORY.filter((item) => item.kind === 'view').map((item) => [sysId(item.code), item]));
const byId = (id) => BY_ID.get(String(id || '').toLowerCase()) || null;
const byCode = (code) => INVENTORY.find((item) => item.code === code) || null;

/** the ledger code behind a row, read from the adopted pack — what is shown beside the name */
function ledgerOf(folder, country) {
  const accountsPacks = require('./accounts-packs');
  const pack = accountsPacks.packFor(country || accountsPacks.DEFAULT_COUNTRY);
  if (folder.role) {
    const account = accountsPacks.accountOf(pack, folder.role);
    return account ? { code: account.code, name: account.name, role: folder.role } : null;
  }
  if (folder.group) {
    const group = accountsPacks.groupOf(pack, folder.group);
    return group ? { code: String(group.range[0]), name: group.name, group: folder.group } : null;
  }
  return null;
}

/**
 * switches(policy_flags) → { code: true|false } for every row. A row the shop never chose keeps its default; a track
 * (Tasks, Orders) is always on — the switch cannot hide the lists the work arrives in.
 */
function switches(policyFlags) {
  const said = (policyFlags || {}).system_folders || {};
  const out = {};
  INVENTORY.forEach((item) => {
    const wanted = said[item.code];
    const on = wanted && typeof wanted === 'object' ? wanted.on : wanted === 'on' ? true : wanted === 'off' ? false : undefined;
    out[item.code] = item.fixed ? true : typeof on === 'boolean' ? on : !!item.on;
  });
  return out;
}
/** the three messaging levels, lowest first — a shop moves a folder only DOWN this list from its ceiling */
const LEVELS = ['none', 'internal', 'external'];
const rank = (l) => LEVELS.indexOf(l);
/** may this shop set folder f to level l? — never above the ceiling; never at all where the level is fixed (the dispute) */
function msgAllowed(folder, l) {
  return !!folder && rank(l) >= 0 && !folder.msg_fixed && rank(l) <= rank(folder.msg || 'none');
}
/**
 * levels(policyFlags) → { code: 'external' | 'internal' | 'none' } — the level each folder's steps are written at. The shop's
 * choice (policy_flags.system_folders[code].msg) counts only while it is at or below the ceiling; anything above it (written
 * by hand, or before a ceiling was lowered) falls back to the ceiling — a stored value can restrict, never widen.
 * ⚠️ The older 'on'/'off' string says nothing about messages — the ceiling stands.
 */
function levels(policyFlags) {
  const said = (policyFlags || {}).system_folders || {};
  const out = {};
  INVENTORY.forEach((item) => {
    const wanted = said[item.code];
    const ceil = item.msg || 'none';
    const want = wanted && typeof wanted === 'object' && typeof wanted.msg === 'string' ? wanted.msg : null;
    out[item.code] = want && msgAllowed(item, want) ? want : ceil;
  });
  return out;
}

module.exports = { INVENTORY, DOC_RULES, LEAVES, docSql, docOf, theirBill, theirNoSql, inboxSql, sysId, byId, byCode, ledgerOf, switches, levels, msgAllowed, LEVELS };
