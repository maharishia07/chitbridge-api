// routes/folders-totals.js — the cross-chit sums of /api/folders
// OWNS      GET /groupsum · GET /reconcile · GET /mis: what a pile of chits adds up to, whether the folders add up to the track, and the MIS view.
// PART OF  routes/folders.js (mounted there with router.use at the end, so every path keeps its order under /api/folders). Moved verbatim with its leading comments (MNT-59); the only changes to the moved code are the one-line require and `ent` declarations each part needs and, in routes/folders.js, `checked`, PAGE_DEFAULT and PAGE_MAX (now from lib/folders-contract.js). The short names PL, ent, INV are renamed here to pageLimit, entityIdOf, folderInventory (alpha-equal, MNT-59 cleanup).
// CALLED BY routes/folders.js (router.use), the web group-sum pane, the metrics pane and the MIS screens.
// FLOW      auth → schema check → select.rows → lib/measure through costView → res.json; a refusal → problem(req, res, said(...) | failed(...))
// CARD      01-rail-core-the-chit/folders
const express = require('express');
const router = express.Router();
const { withEntity } = require('../db');
const { problem } = require('../lib/problem');
const { queryDay } = require('../middleware/validate');
const { said, failed, routeChecks: checked } = require('../lib/folders-contract');
const { UUID } = require('../lib/namedentity');
const auth = require('../middleware/auth');
const folderInventory = require('../lib/folder-inventory');
const docSide = require('../lib/doc-side');
const select = require('../lib/select');
const cost = require('../lib/cost');
const costView = require('../lib/cost-view');
const policy = require('../lib/policy');

/** the caller's shop (declared as a function so the endpoint card reads it as its own body) */
function entityIdOf(req) {
  return auth.entityOf(req);
}
const groupsum = require('../lib/groupsum');
const { textOf } = require('../lib/input-hygiene');
/** the rows of one read by their folder, and how many sit in none */
function groupByFolder(rows) {
  const byFolder = new Map();
  let unfiled = 0;
  for (const row of rows) {
    if (!row.folder_id) {
      unfiled++;
      continue;
    }
    byFolder.set(row.folder_id, (byFolder.get(row.folder_id) || []).concat([row]));
  }
  return { byFolder, unfiled };
}
/** treeRows(folderId): the rows filed in a folder plus everything beneath it, so `tree` is this folder and its descendants */
function treeRowsOf(folders, byFolder) {
  const kids = {};
  folders.forEach((item) => {
    (kids[item.parent_id || 'root'] = kids[item.parent_id || 'root'] || []).push(item);
  });
  /* a folder that is its own ancestor (a parent_id loop) is counted once, not followed round again: the loop used to overflow the stack and answer 500 */
  const treeRows = (folderId, walked = new Set()) => {
    if (walked.has(folderId)) return [];
    walked.add(folderId);
    return (byFolder.get(folderId) || []).concat((kids[folderId] || []).flatMap((item) => treeRows(item.folder_id, walked)));
  };
  return treeRows;
}
/** a segment: lib/measure's figures for a list, plus how many of it are assigned to a person (⚠️ ASSIGNED vs UNASSIGNED is a SEGREGATION, not a status: conflating them hides the pile nobody has picked up, the one worth seeing) */
function segmentOf(measureSeg, list) {
  return Object.assign(measureSeg(list), {
    assigned: list.filter((row) => row.assigned_to_actor_id).length,
    unassigned: list.filter((row) => !row.assigned_to_actor_id).length
  });
}
/** one folder's line: what is filed in it directly (own), what is in it and beneath it (tree), and its segments */
function folderLine(item, byFolder, treeRows, segmentFor) {
  const own = byFolder.get(item.folder_id) || [];
  return { folder_id: item.folder_id, parent_id: item.parent_id, name: item.name, own: own.length, tree: treeRows(item.folder_id).length, segments: segmentFor(own) };
}
/** how many unfiled copies are bills (they sit in the Bills folders, not the inbox): the folder inventory's LEAVES over doc_kind */
function unfiledBills(rows) {
  const leaves = new Set(folderInventory.LEAVES);
  return rows.filter((row) => !row.folder_id && leaves.has(row.doc_kind)).length;
}
/**
 * the reconcile answer from ONE read: the track's rows, the folders and the measurer. ⭐ THE BILLS LEFT THE INBOX, SO THEY ARE COUNTED, NOT LOST (2026-10-01): an unfiled bill is in the Bills folders,
 * not in Task: unfiled = inbox + in_bills, by the same classification the inbox uses (lib/folder-inventory LEAVES over doc_kind).
 */
function reconcileAnswer(track, rows, folders, measureSeg) {
  const { byFolder, unfiled } = groupByFolder(rows);
  const treeRows = treeRowsOf(folders, byFolder);
  const segmentFor = (list) => segmentOf(measureSeg, list);
  const out = folders.map((item) => folderLine(item, byFolder, treeRows, segmentFor));
  const filed = rows.length - unfiled;
  const summed = out.reduce((total, item) => total + item.own, 0);
  const inBills = unfiledBills(rows);
  const inbox = unfiled - inBills;
  return {
    scope: track.scope,
    direction: track.direction,
    total: rows.length,
    unfiled,
    inbox,
    in_bills: inBills,
    filed,
    folders: out,
    overall: segmentFor(rows),
    // ⚠️ The assertion, returned rather than described: `filed` counted from the chits must equal the sum of the folders' own counts. If it does not, a chit is filed into a folder this entity cannot see.
    reconciles: filed === summed && inbox + inBills + filed === rows.length,
    /* S34: named, not spread: present only when a chit is unaccounted for (undefined is left out of the answer) */
    discrepancy: filed === summed ? undefined : { filed, sum_of_folders: summed, missing: filed - summed }
  };
}
/**
 * GET /groupsum?scope=task|order&folder_id= — 🧮 WHAT DOES THIS PILE ADD UP TO?
 *
 * Athi, 2026-08-11: *"sum all the tasks and find out the total requirement… say 10 parties ordered 1000Kg, on
 * click the down below need to know who are all asked."*
 *
 * ⚠️ OMIT folder_id AND IT SUMS THE WHOLE TRACK, across every folder — Athi: *"at task level, we can ask for that
 * total sum irrespective of the folders."*  That falls out of select.rows() applying no folder predicate unless
 * asked, which is also why reconcile can see 157 while the inbox shows 34.
 *
 * ⚠️ NO ARITHMETIC LIVES HERE. The requirement is lib/consolidate.js (proved 27/0), the matching is
 * lib/itemmatch.js, the value is lib/measure.js. This route chooses the rows and nothing else.
 */
// @does Track, optional folder and ticked chits in -> we add up the lines and money across those chits you hold -> one combined sum, cost-blind for readers who may not see costs.
router.get('/groupsum', auth, ...checked('GET /groupsum'), async (req, res) => {
  try {
    const shopId = entityIdOf(req);
    const flags = await policy.get(shopId);
    const folderId = textOf(req.query.folder_id);
    /* ⭐ Optional ticked selection. ⚠️ VALIDATE THE SHAPE AND CAP THE COUNT before it reaches the lib: only
       well-formed uuids pass, so a junk id can never reach a query, and 500 is far above any real selection
       (paging is 50) while keeping an unbounded list out of the request. The lib INTERSECTS these with the
       caller's own rows, so this parameter can only ever narrow what they could already see. */
    const ids = textOf(req.query.chit_ids, { trim: false })
      .split(',')
      .map((item) => item.trim())
      .filter((item) => UUID.test(item))
      .slice(0, 500);
    const sum = await groupsum.requirement(shopId, {
      scope: req.query.scope === 'order' ? 'order' : 'task',
      folder_id: UUID.test(folderId) ? folderId : null,
      archived: req.query.archived === '1',
      chit_ids: ids.length ? ids : undefined,
      overdue_days: flags.overdue_days,
      blind: await cost.isCostBlind(req, shopId) /* RAIL-146g: ONE cost read; a blind actor's sum counts the shop's sales only */
    });
    /* S34: every key lib/groupsum requirement answers (selected and selection_requested only for a ticked selection) */
    // prettier-ignore
    res.json({ scope: sum.scope, folder_id: sum.folder_id, selected: sum.selected, selection_requested: sum.selection_requested, chits: sum.chits, chits_with_lines: sum.chits_with_lines, chits_without_lines: sum.chits_without_lines, has_catalogue: sum.has_catalogue, requirement: sum.requirement, flags: sum.flags, money: sum.money, cost_hidden: sum.cost_hidden });
  } catch (err) {
    console.error('groupsum:', err.message);
    problem(req, res, failed(err, req, 'Group sum failed'));
  }
});
/**
 * GET /reconcile?scope=task|order — ⭐ DOES THE ARITHMETIC ADD UP?
 *
 * Athi, 2026-08-10: *"total number of tasks in the database should be the sum of all the tasks under the folder,
 * according to its status. so the possible segregation is assigned, unassigned, status like act, open, close,
 * folder and its subfolders list."*
 *
 * ⚠️ THIS IS A RECONCILIATION, NOT A REPORT. Filing moves a chit OUT of the Task list and INTO a folder, so the
 * moment folders exist the headline count stops being the whole truth: Task says 34 while 180 more sit in folders.
 * Anyone reading the list would conclude the work had shrunk. The invariant is
 *
 *        TOTAL  =  unfiled  +  Σ(every folder)
 *
 * and it is ASSERTED here rather than assumed — `reconciles` is false if a single chit is unaccounted for. A
 * number that only balances by accident is a number that will one day not.
 *
 * ⚠️ SUBFOLDERS ROLL UP. A parent that reported only its own rows would make the tree total larger than the sum of
 * its visible branches — so each folder carries `own` (filed directly here) and `tree` (this folder and everything
 * under it). Both are given, because collapsing them loses the ability to check either.
 */
// @does Task or Order track in -> we count every chit on the track once and check total equals unfiled plus each folder -> the counts per folder and whether they reconcile.
router.get('/reconcile', auth, ...checked('GET /reconcile'), async (req, res) => {
  try {
    const shopId = entityIdOf(req);
    const scope = req.query.scope === 'order' ? 'order' : 'task';
    const direction = scope === 'order' ? 'sent' : 'received';
    const flags = await policy.get(shopId);

    // ONE read of every copy on this track — filed and unfiled alike. Counting the pieces separately is how two
    // numbers come to disagree; here they are literally partitions of the same array.
    const rows = await select.rows(shopId, { direction, limit: 5000 });
    const measureSeg = await costView.measurerFor(req, shopId, rows, { overdue_days: flags.overdue_days }); /* RAIL-146k: ONE side read for overall and every segment */
    const folders = (await withEntity(shopId, (db) => db.query(`SELECT folder_id, parent_id, name FROM folder WHERE entity_id = $1 ORDER BY sort, name`, [shopId])))
      .rows;

    res.json(reconcileAnswer({ scope, direction }, rows, folders, measureSeg));
  } catch (err) {
    problem(req, res, failed(err, req, 'Reconcile failed'));
  }
});
/**
 * ⭐⭐ GET /api/folders/mis — THE SAME MEASUREMENT MIS WAS COMPUTING FOR ITSELF (backlog 29).
 *
 * Athi, 2026-08-16: *"if we have it in MIS, we have to reuse"* → *"backlog metrics, bring uniformity."*
 *
 * There were THREE implementations of "open / overdue / ageing / unread". Two already agreed, because
 * lib/measure.js is shared by the folder Metrics pane and the counterparty scorecard — with the reason written
 * on the endpoint: so a folder and a supplier can never disagree about what open or overdue means. MIS was the
 * third, computing from `inbox`/`sent` in the browser.
 *
 * ⚠️⚠️ AND THE DRIFT WAS ALREADY REAL, not hypothetical. `overdue` is a POLICY — `overdue_days`, set in
 * Settings, obeyed by the folder pane and the scorecard. **MIS never mentioned overdue at all.** The screen
 * titled "What is stuck?" did not know what late meant, so setting overdue to 3 days changed every other
 * surface and left MIS exactly as it was.
 *
 * ⚠️ THE DIRECTION ONLY GOES ONE WAY. MIS consumes the server's measurement; the logic is NOT moved into the
 * browser to be "shared" there, because that would take the folder pane and the scorecard off the definition
 * they already agree on. One authority, three consumers.
 *
 * ⚠️ Both directions in ONE response, measured over ONE read. `all` is not the sum of `received` and `sent` —
 * it is measure() over the whole array, so medians and rates are computed across the real population rather
 * than averaged from two halves, which is the classic way a "combined" figure becomes quietly wrong.
 */
// @does An optional since-date in -> we measure the chits you received and sent from that date, overdue by the rail's one rule -> the MIS figures for both sides.
router.get('/mis', auth, queryDay('since'), ...checked('GET /mis'), async (req, res) => {
  try {
    const shopId = entityIdOf(req);
    const flags = await policy.get(shopId);
    const opts = { overdue_days: flags.overdue_days };
    /* ⚠️ THE PERIOD MUST TRAVEL WITH THE QUESTION. MIS has a window selector (all · 30d · 90d). If it showed
       "last 30 days" beside a figure measured over all time, wiring MIS to this endpoint would fix one
       disagreement by creating another — and a subtler one, because both numbers would look authoritative.
       Validated as a date; anything unparseable is ignored rather than guessed at. */
    const sinceRaw = textOf(req.query.since);
    const since = sinceRaw && !Number.isNaN(Date.parse(sinceRaw)) ? sinceRaw : undefined;
    /* ⚠️ ONE read, then partitioned — counting the halves separately is how two numbers come to disagree.
       Same discipline as /reconcile above, and the same limit. */
    const rows = await select.rows(shopId, { limit: 5000, since });
    const measured = await costView.measurerFor(req, shopId, rows, opts); /* RAIL-146k: the reader sides ride in opts.sides */
    const { received, sent } = docSide.partitionBySide(rows); /* REPORTS-DOC-DIRECTION-1: by whose document it is (doc_kind), not the copy's direction: an invoice the shop issued is held as a copy to its own shop */
    /* T3-P4-ACCOUNT: `overdue` follows the rail's one rule (lib/home-facts railMeasure — the shop's own notes are never overdue), so CB Finance › Reports'
       overdue opens CB CRM's stuck list and counts the same chits as Home's rail. Every other figure is lib/measure's own, as before. */
    const measureRows = (list) => require('../lib/home-facts').railMeasure(list, shopId, measured.opts);
    res.json({
      overdue_days: flags.overdue_days,
      /* ⚠️ Echoed back so the caller can prove the window it asked for is the window it got — an ignored `since`
         would otherwise be indistinguishable from an empty one. */
      since: since || null,
      truncated: rows.length >= 5000 /* T3-P4-ACCOUNT: a count over a cut read is said, never painted as the whole */,
      all: measureRows(rows),
      received: measureRows(received),
      sent: measureRows(sent)
    });
  } catch (err) {
    console.error('mis:', err.message);
    problem(req, res, failed(err, req, 'MIS failed'));
  }
});

module.exports = router;
