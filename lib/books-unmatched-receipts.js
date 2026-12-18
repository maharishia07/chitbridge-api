// @stage tested
// @stage-note [BOOKS · CASH BASIS · UNMATCHED RECEIPTS] the ONE read of the money a cash-basis shop was paid that no invoice claims, with its kind, so the To do, the Day book list and the BAS note all say the same thing.
'use strict';
/**
 * lib/books-unmatched-receipts.js — THE ONE READER OF RECEIPTS NO INVOICE CLAIMS (docs/requirements/REQ-CASH-UNLINKED-RECEIPTS.md, slice S1; Athi 18 Dec 2026).
 * OWNER     cb-accounting
 * RISK      money (reads only: no figure of any return moves)
 * OWNS      unmatchedReceiptsIn(handle, entity, period, currency, opts) (the rows: one per receipt left unmatched, with its kind) · summaryOf(rows, currency) (count and sum, by kind) · todoWords (the To do sentence) · KINDS
 * CALLED BY lib/books-return-tax-basis.js (unmatchedNotes, excessNote, notesWith: sentence makers over THIS read) · lib/books-todo.js (the receipts_unlinked row) · lib/books-evidence.js (the unlinked list of the Day book's needs-attention)
 * FLOW      party_item credits not (fully) applied in the period ──▶ the assumed-links planner says WHY a moved-in one was not linked (move-in-assumed-links.planAssumed over worldOf) ──▶ each row gets ONE kind ──▶ summary / sentences
 * CARD      14-accounting/README
 * ⭐ ONE READER: `unmatchedNotes` (reg-au R13) and `excessNote` (rule e A) used to read the same money twice; both now read this. `books-engines.unappliedOf` is NOT widened: it serves the cash forecast over in-memory credits, another question.
 * ⭐ KINDS in this slice: unapplied (nothing open to pay) · over_open (more than the contact had open: the #1939 case) · overpaid (an invoice was paid in part by it and money is left) · no_payer (no contact on the receipt).
 *   NOT in this slice (named so nobody thinks they are covered): prepaid (the look-ahead proposal, S3) and unpaired_reversal (the planner drops a reversal with no receipt silently; that file is cb-connect's, REQ O5).
 * ⭐ NO FIGURE: counting a receipt in G1 or 1A is books-cash-docs' job through an allocation; nothing here releases GST. The default of every kind is "not counted, listed".
 */
const moneyOps = require('./books-money-ops'); /* the ONE place minor units are added */
const KINDS = ['unapplied', 'over_open', 'overpaid', 'no_payer'];
const OVER_OPEN_WORD = 'more than the contact has open'; /* the planner's own word (move-in-assumed-links planParty onAccount.why) */

/** the receipts of the period still unmatched, as rows (no kind yet): credit minus what was applied to it; an OPENING entry is not a receipt of the period (a customer credit carried in from the old system: xero3's A$141,267.54 line, 18 Dec) and is left out, so the list, the To do and the note say the same count; a credit note on account is not money received; a payable-side row is a payment made */
async function readRows(handle, entity, period) {
  const found = await handle.query(
    `SELECT p.ref, p.entry_id::text AS entry_id, p.party_id, p.side, p.currency, COALESCE(p.doc_date, p.created_at::date)::text AS day, p.amount_minor AS amount_minor, -SUM(x.amount_minor) AS open_minor
       FROM party_item p JOIN party_item x ON x.entity_id = p.entity_id AND x.against_ref = p.ref
       LEFT JOIN journal_entry opened ON opened.entry_id = p.entry_id
      WHERE p.entity_id = $1 AND opened.is_opening IS NOT TRUE AND p.ref = p.against_ref AND p.ref_kind <> 'status' AND (p.kind IN ('payment', 'receipt') OR (p.ref_kind = 'on_account' AND p.kind IS DISTINCT FROM 'credit_note')) AND COALESCE(p.doc_date, p.created_at::date) BETWEEN $2::date AND $3::date
      GROUP BY p.ref, p.entry_id, p.party_id, p.side, p.currency, p.doc_date, p.created_at, p.amount_minor HAVING SUM(x.amount_minor) < 0 ORDER BY p.ref`,
    [entity, period.start, period.end]
  );
  return found.rows;
}
/** pure: ONE kind for a receivable row; `planned` = Map of ref → the planner's why for the receipts it could not link */
function kindOf(row, planned) {
  if (row.party_id == null) return 'no_payer';
  if (planned && planned.get(String(row.ref)) === OVER_OPEN_WORD) return 'over_open';
  const open = Math.abs(Number(row.open_minor)), whole = Math.abs(Number(row.amount_minor));
  return Number.isFinite(whole) && open < whole ? 'overpaid' : 'unapplied';
}
/** the planner's reasons for the receipts it left on account: Map ref → why (moved-in books only; an empty Map when there is no debtors control or nothing moved in) */
async function plannedWhy(handle, entity, currency, wanted) {
  const out = new Map();
  if (!wanted.length) return out;
  const Links = require('./move-in-assumed-links');
  const chart = await require('./books-store').accounts(handle, entity); /* the shop's own chart, as the move-in reads it: worldOf finds the debtors control by role */
  const events = await Links.worldOf(handle, entity, chart, currency);
  Links.planAssumed(events, currency).onAccount.forEach((one) => out.set(String(one.ref), one.why));
  return out;
}
/**
 * unmatchedReceiptsIn(handle, entity, period, currency) → [{ ref, entry_id, party_id, side, currency, day, open_minor (a Number), kind: KINDS | null (payable side) }]
 * kind is set only on the receivable side: the exceptions are what customers paid. A row keeps its own currency; the caller sums per currency.
 */
async function unmatchedReceiptsIn(handle, entity, period, currency, opts) {
  const rows = await readRows(handle, entity, period);
  const sales = rows.filter((row) => row.side === 'receivable');
  const planned = opts && opts.classify === false ? null : await plannedWhy(handle, entity, currency, sales); /* a sentence that needs no kind (unmatchedNotes) does not read the planner */
  return rows.map((row) => ({
    ref: row.ref, entry_id: row.entry_id, party_id: row.party_id, side: row.side, currency: row.currency || currency, day: row.day, open_minor: Number(row.open_minor),
    planned: !!(planned && planned.has(String(row.ref))), kind: row.side === 'receivable' ? kindOf(row, planned) : null /* with classify:false the kind is the row's own (no_payer, overpaid, unapplied), never over_open */
  }));
}
/** pure: the receivable exceptions in the shop's currency → { count, minor, by_kind: { kind: { count, minor } } } | null when none (one other currency never joins the sum: it is counted in `other` and said) */
function summaryOf(rows, currency) {
  const mine = rows.filter((row) => row.kind && row.currency === currency);
  const other = rows.filter((row) => row.kind && row.currency !== currency).length;
  if (!mine.length && !other) return null;
  const by_kind = {};
  KINDS.forEach((kind) => {
    const list = mine.filter((row) => row.kind === kind);
    if (list.length) by_kind[kind] = { count: list.length, minor: moneyOps.sumMinor(list, currency, (row) => row.open_minor) };
  });
  return { currency, count: mine.length, minor: moneyOps.sumMinor(mine, currency, (row) => row.open_minor), by_kind, other };
}
const NOTE_TAIL = ' They may be payment of invoices from before the books started, which the cash basis does not count. The aged receivables report as at the day before the books start would settle it.';
const countWord = (count) => (count === 1 ? '1 receipt' : count + ' receipts');
/**
 * pure: the return's sentences for the receipts the assumed-links planner left on account, ONE PER KIND PRESENT, each with its own count and sum (rows with planned: true, in the shop's currency):
 * unapplied → "A$X in N receipts with nothing open to match." · over_open → "A$Y in M receipts more than the customer had open." A kind with none is not mentioned; no rows, no sentence.
 */
function kindNotes(rows, currency, moneyWords) {
  const planned = rows.filter((row) => row.planned && row.kind && row.currency === currency);
  const part = (list, words) => (list.length ? moneyWords(moneyOps.sumMinor(list, currency, (row) => row.open_minor)) + ' in ' + countWord(list.length) + ' ' + words + '.' + NOTE_TAIL : null);
  return [part(planned.filter((row) => row.kind !== 'over_open'), 'with nothing open to match'), part(planned.filter((row) => row.kind === 'over_open'), 'more than the customer had open')].filter(Boolean);
}
/** the receipts of a cash shop that no invoice claims, in a range, for the Day book's needs-attention list: { keys: { unlinked_receipts: { count, minor, by_kind } }, ids: entry ids } (empty when the kind is not asked, the shop is not on cash, none, or the read failed: the strip is left as it was) */
async function listFor(handle, entity, currency, from, to, kind) {
  const none = { keys: {}, ids: [] };
  if (kind !== 'unlinked') return none; /* the list is read only when asked: the strip's counts cost no extra read (the To do row carries the count from the same helper) */
  try {
    if (!(await require('./books-return-tax-basis').isCashNow(handle, entity))) return none;
    const rows = await unmatchedReceiptsIn(handle, entity, { start: from, end: to }, currency), summary = summaryOf(rows, currency);
    return summary ? { keys: { unlinked_receipts: { count: summary.count, minor: summary.minor, by_kind: summary.by_kind } }, ids: rows.filter((row) => row.kind && row.entry_id).map((row) => row.entry_id) } : none;
  } catch (err) {
    require('./logger').fellBack('books unmatched receipts: the list could not be read — the count is left out', err);
    return none; /* fail-closed: a read that fails shows no list and no count, never a wrong one */
  }
}
/** the To do's fact: the cash shop's unmatched receipts in the range (this year so far) as a summary, or null; a read that fails leaves the row out (fail-closed) and never aborts the To do's own transaction */
async function todoFact(handle, entity, currency, range) {
  await handle.query('SAVEPOINT todo_unlinked');
  try {
    const found = (await require('./books-return-tax-basis').isCashNow(handle, entity)) ? summaryOf(await unmatchedReceiptsIn(handle, entity, range, currency), currency) : null;
    await handle.query('RELEASE SAVEPOINT todo_unlinked');
    return found;
  } catch (err) {
    await handle.query('ROLLBACK TO SAVEPOINT todo_unlinked').catch(require('./logger').orElse('books unmatched receipts: the rollback after the To do read failed', undefined));
    require('./logger').fellBack('books unmatched receipts: the To do row could not be read — the row is left out', err);
    return null;
  }
}
/** the To do sentence (S1: nothing to answer yet, so it points at the list) */
function todoWords(summary, moneyWords) {
  const word = summary.count === 1 ? '1 receipt' : summary.count + ' receipts';
  return moneyWords(summary.minor) + ' in ' + word + ' is not matched to an invoice, so the cash basis does not count ' + (summary.count === 1 ? 'it' : 'them') + ' in your return yet. Open the list to see each one.';
}
module.exports = { kindNotes, unmatchedReceiptsIn, listFor, todoFact, summaryOf, todoWords, kindOf, KINDS };
