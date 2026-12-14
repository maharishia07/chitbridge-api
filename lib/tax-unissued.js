/**
 * tax-unissued.js — the bank receipts counted in a return that are NO issued invoice (IN-new-5 PR 2): their marker id, and the two things the engine's file must not say about them.
 * OWNER     cb-accounting
 * RISK      tax: it only hides a count and a sentence about documents the shop never issued; no figure is changed
 * OWNS      UNISSUED (the id prefix) · unissuedCount(monthLedger) · withoutUnissuedWords(warnings)
 * CALLED BY lib/typed-sales.js (the id) · lib/tax-lines.js gstr1 (the count and the words)
 * FLOW      a ledger row with unissued:true ──▶ its id starts with UNISSUED (ends in letters: the engine puts it in no series of Table 13) ──▶ the file's invoice count loses it and the engine's one warning quoting that id is dropped
 * CARD      14-accounting/gst-return
 * ⚠️ A workaround for an engine that wants a ref on every document: the proper fix is an engines release with an aggregate-only document (docs/critique/L1-IN-NEW-5.md §11). Never invent a number for these.
 */
'use strict';
const UNISSUED = 'unissued:';
const unissuedCount = (monthLedger) => ((monthLedger && monthLedger.rows) || []).filter((row) => row.unissued === true).length;
const NO_SERIES = 'does not end in a number, so it is in no series'; // the engine's one sentence about a ref that is in no series (gst-returns.js documents issued)
const withoutUnissuedWords = (warnings) => (warnings || []).filter((line) => !(String(line).indexOf(UNISSUED) >= 0 && String(line).indexOf(NO_SERIES) >= 0)); // any other engine word that quotes the id (a document left out) stays
/**
 * the one sentence for a month whose file holds sales from bank receipts and no issued document: the portal refuses the file until its documents-issued table lists the documents the shop issued, and a bank receipt is none. A warning only: no number is made up, no figure changes, nothing is refused. The engine says nothing for an empty table (checked: it warns only for a ref that is in no series and for numbers left out as too long), so this is the one place it is said. → the sentence, or null
 */
function emptyIssuedTableWords(monthLedger, json) {
  const docs = json && json.doc_issue && Array.isArray(json.doc_issue.doc_det) ? json.doc_issue.doc_det : null;
  if (unissuedCount(monthLedger) === 0 || docs === null || docs.length > 0) return null;
  return 'This month\'s file holds sales taken from bank receipts but lists no documents issued. The portal refuses the file until that table lists the documents you issued. A sale of 200 rupees or more needs an invoice with its own number; for smaller sales to people who did not ask for one, list the consolidated invoice you issue at the close of each day. No number has been made up for you.';
}
module.exports = { UNISSUED, unissuedCount, withoutUnissuedWords, emptyIssuedTableWords };
