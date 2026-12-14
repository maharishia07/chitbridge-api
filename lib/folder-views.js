'use strict';
// @stage tested
// CALLED BY routes/folders.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// FLOW folder id / entity → members (the rule's matches) or folderOwned (the shop's own folder, asked before a write stores a folder id) → rows
// CARD 01-rail-core-the-chit/folders
// @stage-note VIEW FOLDERS — a folder whose contents are its rule's matches (system ones from the inventory, a shop's own from
// @stage-note its folder_rule rows), so one chit shows in several folders and keeps its one filing.
/**
 * lib/folder-views.js — WHAT IS IN A VIEW FOLDER, AND HOW MANY ARE STILL OPEN.
 *
 * A FILED folder holds what was moved into it (chit_status.folder_id — the person's own filing, one per copy).
 * A VIEW folder holds what its rule matches, read fresh every time:
 *   · a SYSTEM folder (lib/folder-inventory) — its rule is the inventory row's `when`, fixed in code, because the Task/Order
 *     lists leave out the same documents and the two must never disagree; on/off per shop (policy_flags.system_folders);
 *   · a shop's OWN view folder (folder.kind = 'view', b275) — its rules are its folder_rule rows, ORed (each rule is AND).
 * ⚠️ The rule is matched by lib/match.js over lib/select.js rows — the SAME matcher, vocabulary and preview every filing
 * rule already uses. A view folder's rules never FILE anything (lib/folder-rules fileArrival skips them).
 *
 * ALSO OWNS folderOwned() — the ONE answer to "is this folder THIS shop's?" that every write which stores a folder id in another table's column must ask
 * first (SEC-100: Postgres checks a foreign key without RLS, so the column would otherwise take another shop's folder and tell a foreign id from an unknown one).
 * CALLED BY (folderOwned) routes/folders.js (create under a parent, move under a parent) · lib/folder-rules.js (create a rule) · routes/entities.js (PUT /routing).
 */
const inventory = require('./folder-inventory');
const { UUID } = require('./namedentity'); /* the one uuid shape */
const log = require('./logger');
const select = require('./select');
const match = require('./match');
const billSteps = require('./bill-steps');
const policy = require('./policy');

/** the shop's switches, every inventory row → on/off (a shop that never chose gets the defaults) */
/** the shop's policy flags (the folder switches and messaging levels live in system_folders) — defaults when unreadable */
async function flagsOf(entity_id) {
  try {
    return await policy.get(entity_id);
  } catch (e) {
    log.fellBack('folder-views flagsOf: failed — answered with an empty set', e);
    return {};
  }
}
async function switchesOf(entity_id) {
  return inventory.switches(await flagsOf(entity_id));
}

/** the rules (ANDed terms, ORed rows) a view folder is defined by */
async function whensOf(entity_id, folder) {
  if (folder.system) return [folder.when];
  const r = await require('./folder-rules').list(entity_id, folder.folder_id);
  return (r.rules || []).filter((x) => x.enabled !== false && x.when && typeof x.when === 'object').map((x) => x.when);
}

/** rows(entity_id, whens, opts) — every copy that meets ANY of the rules. Pre-filtered in SQL by document kind when every rule names one. */
async function rowsFor(entity_id, whens, opts = {}) {
  if (!whens.length) return [];
  const docs = whens.every((item) => item.doc) ? [...new Set(whens.map((item) => item.doc))] : undefined;
  const rows = await select.rows(entity_id, { archived: !!opts.archived, limit: opts.limit || 2000, docs });
  return rows.filter((item) => whens.some((w) => match.match(item, w)));
}

/**
 * members(entity_id, folder, { archived, state }) — the folder's chits; a bill carries its lifecycle (`bill`, lib/bill-steps).
 * state: 'open' (default) · 'closed' · 'all' — a bill is open until its step is Closed; a chit with no lifecycle is open.
 */
async function members(entity_id, folder, opts = {}) {
  const rows = await billSteps.steps(entity_id, await rowsFor(entity_id, await whensOf(entity_id, folder), opts));
  const isOpen = (r) => !r.bill || r.bill.open;
  /* REQ-UNPAID-BILLS: a received bill the books do not hold yet is not open and not closed: it WAITS TO POST (To do), counted apart so the list can point to it */
  const waiting = rows.filter((r) => r.bill && r.bill.waiting_to_post).length;
  const counts = { open: rows.filter(isOpen).length, closed: rows.filter((item) => !isOpen(item) && !(item.bill && item.bill.waiting_to_post)).length, waiting, total: rows.length };
  const st = opts.state === 'closed' || opts.state === 'all' ? opts.state : 'open';
  const list = st === 'all' ? rows : rows.filter((item) => (st === 'open') === isOpen(item) && (st === 'open' || !(item.bill && item.bill.waiting_to_post)));
  return { chits: list, counts, state: st };
}

/** the inventory as the API shows it: every row, its ledger, its switch */
/**
 * the inventory as the API shows it: every row, its ledger, its switch, and its MESSAGING LEVEL —
 *   msg_ceiling  the platform's level (the most this folder may ever share) · msg  the shop's effective level ·
 *   msg_choices  the levels this shop may pick (the ceiling and below; [] where it is fixed or a track)
 */
function inventoryRows(flags, country) {
  const switchFlags = inventory.switches(flags || {}),
    levelFlags = inventory.levels(flags || {});
  return inventory.INVENTORY.map((item) => {
    const ledger = inventory.ledgerOf(item, country);
    const governs = item.kind !== 'track';
    return {
      code: item.code,
      name: item.name,
      kind: item.kind,
      side: item.side || null,
      scope: item.scope || null,
      when: item.when || null,
      ledger: ledger,
      fixed: !!item.fixed,
      leaves_inbox: !!item.leaves_inbox,
      on: !!switchFlags[item.code],
      default_on: !!item.on,
      msg_ceiling: governs ? item.msg : null,
      msg: governs ? levelFlags[item.code] : null,
      msg_fixed: !!item.msg_fixed,
      msg_choices: governs ? inventory.LEVELS.filter((l) => inventory.msgAllowed(item, l)) : [],
      folder_id: item.kind === 'view' ? inventory.sysId(item.code) : null
    };
  });
}

/**
 * systemFolders(entity_id) — the ON system folders, shaped like folder rows (system first, by code), each with the count
 * of its OPEN items. ONE select read for all of them (the union of their document kinds), then each is its rule's matches.
 */
async function systemFolders(entity_id) {
  const switchFlags = await switchesOf(entity_id);
  const on = inventory.INVENTORY.filter((item) => item.kind === 'view' && switchFlags[item.code]);
  if (!on.length) return [];
  const all = await billSteps.steps(
    entity_id,
    await rowsFor(
      entity_id,
      on.map((item) => item.when),
      {}
    )
  );
  return on.map((item) => {
    const mine = all.filter((c) => match.match(c, item.when));
    const open = mine.filter((entry) => !entry.bill || entry.bill.open).length;
    const ledger = inventory.ledgerOf(item);
    return {
      folder_id: inventory.sysId(item.code),
      parent_id: null,
      name: item.name,
      code: item.code,
      kind: 'view',
      system: true,
      scope: null,
      side: item.side || null,
      ledger: ledger,
      sort: 0,
      count: open,
      total: mine.length
    };
  });
}

/** the system folder behind an id, if it is one and it is ON for this shop (an OFF folder answers as absent) */
async function systemById(entity_id, id) {
  const f = inventory.byId(id);
  if (!f) return null;
  const sw = await switchesOf(entity_id);
  /* ⚠️ the inventory row FIRST: its `on` is the DEFAULT, and the shop's switch must be the one that survives */
  return Object.assign({}, f, { system: true, on: !!sw[f.code], default_on: !!f.on, folder_id: inventory.sysId(f.code) });
}

/**
 * folderOwned(db, entity_id, folder_id) → true only when the folder is one of THIS shop's own (SEC-100). Asked inside the SAME withEntity as the write,
 * with an explicit entity predicate (never RLS alone). An id of another shop, an unknown id and text that is no uuid all answer false, so the caller
 * can give them one answer: a foreign key is checked without RLS, and a write that skipped this stored a reference to another shop's folder.
 */
async function folderOwned(db, entity_id, folder_id) {
  if (!UUID.test(String(folder_id))) return false;
  const found = await db.query(`SELECT 1 FROM folder WHERE folder_id = $1 AND entity_id = $2`, [folder_id, entity_id]);
  return found.rows.length > 0;
}

module.exports = { folderOwned, flagsOf, switchesOf, whensOf, rowsFor, members, inventoryRows, systemFolders, systemById };
