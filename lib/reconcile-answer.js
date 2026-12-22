'use strict';
// lib/reconcile-answer.js — the GET /api/folders/reconcile answer from ONE read: every copy counted once, filed or not, and whether the folders add up to the track.
// OWNS      reconcileAnswer(track, rows, folders, measureSeg) · groupByFolder · treeRowsOf · segmentOf · folderLine · unfiledBills
// CALLED BY routes/folders-totals.js (GET /reconcile)
// CARD      01-rail-core-the-chit/folders
// OWNER     cb-reports
// RISK      figures
// FLOW      rows (lib/select) + folders + the costView measurer → groupByFolder → per-folder own/tree/segments → totals that must reconcile → the answer
// @stage tested
// @stage-note moved out of routes/folders-totals.js unchanged in behaviour (REPORTS-DOC-DIRECTION-1: the touch rule); tests/reconcile-answer-1222.test.cjs holds its output to hand-computed figures
const folderInventory = require('./folder-inventory');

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
  const summed = folders.flatMap((item) => byFolder.get(item.folder_id) || []).length; /* the copies filed directly in the folders, counted */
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
module.exports = { reconcileAnswer, groupByFolder, treeRowsOf, segmentOf, folderLine, unfiledBills };
