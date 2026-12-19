// @stage tested
// @stage-note [BOOKS · CASH BASIS · UNMATCHED RECEIPTS] the ONE read of the money a cash-basis shop was paid that no invoice claims, with its kind, so the To do, the Day book list and the BAS note all say the same thing.
'use strict';
/**
 * lib/books-unmatched-receipts.js — THE ONE READER OF RECEIPTS NO INVOICE CLAIMS (docs/requirements/REQ-CASH-UNLINKED-RECEIPTS.md, slice S1; the owner 18 Dec 2026).
 * OWNER     cb-accounting
 * RISK      money (reads only: no figure of any return moves)
 * OWNS      unmatchedReceiptsIn(handle, entity, period, currency, opts) (the rows: one per receipt left unmatched, with its kind) · summaryOf(rows, currency) (count and sum, by kind) · todoWords (the To do sentence) · KINDS
 * CALLED BY lib/books-return-tax-basis.js (unmatchedNotes, excessNote, notesWith: sentence makers over THIS read) · lib/books-todo.js (the receipts_unlinked row) · lib/books-evidence.js (the unlinked list of the Day book's needs-attention)
 * FLOW      party_item credits not (fully) applied in the period ──▶ the assumed-links planner says WHY a moved-in one was not linked (move-in-assumed-links.planAssumed over worldOf) ──▶ each row gets ONE kind ──▶ summary / sentences
 * CARD      14-accounting/README
 * ⭐ ONE READER: `unmatchedNotes` (reg-au R13) and `excessNote` (rule e A) used to read the same money twice; both now read this. `books-engines.unappliedOf` is NOT widened: it serves the cash forecast over in-memory credits, another question.
 * ⭐ KINDS: unapplied (nothing open to pay) · prepaid (a later invoice of the same contact and exact amount: PROPOSED only, from the planner's prepaidProposals) · over_open (more than the contact had open: the #1939 case) · overpaid (an invoice was paid in part by it and money is left) · no_payer (no contact).
 *   unpaired_reversal = money paid BACK that cancelled no receipt (the planner's `unpaired`): listed beside the receipts, counted apart (`reversals`), never added to what was received. An OPENING entry is not a receipt of the period.
 * ⭐ NO FIGURE: counting a receipt in G1 or 1A is books-cash-docs' job through an allocation; nothing here releases GST. The default of every kind is "not counted, listed".
 */
const moneyOps = require('./books-money-ops'); /* the ONE place minor units are added */
const KINDS = ['unapplied', 'prepaid', 'over_open', 'overpaid', 'no_payer', 'unpaired_reversal'];
const REVERSAL = 'unpaired_reversal'; /* money paid BACK with no receipt of that contact and amount behind it: listed with the receipts, never added to what was received */
const OVER_OPEN_WORD = 'more than the contact has open'; /* the planner's own word (move-in-assumed-links planParty onAccount.why) */

/** the receipts of the period still unmatched, as rows (no kind yet): credit minus what was applied to it; an OPENING entry is not a receipt of the period (a customer credit carried in from the old system: xero3's A$141,267.54 line, 18 Dec) and is left out, so the list, the To do and the note say the same count; a credit note on account is not money received; a payable-side row is a payment made */
async function readRows(handle, entity, period) {
  const found = await handle.query(
    `SELECT p.ref, p.entry_id::text AS entry_id, p.party_id, p.side, p.currency, COALESCE(p.doc_date, p.created_at::date)::text AS day, p.amount_minor AS amount_minor, -SUM(x.amount_minor) AS open_minor
       FROM party_item p JOIN party_item x ON x.entity_id = p.entity_id AND x.against_ref = p.ref
       LEFT JOIN journal_entry opened ON opened.entry_id = p.entry_id
      WHERE p.entity_id = $1 AND opened.is_opening IS NOT TRUE AND p.ref = p.against_ref AND p.ref_kind <> 'status' AND (p.kind IN ('payment', 'receipt') OR (p.ref_kind = 'on_account' AND ${require('./books-allocation-sql').notCreditNoteSql('p')})) AND COALESCE(p.doc_date, p.created_at::date) BETWEEN $2::date AND $3::date
      GROUP BY p.ref, p.entry_id, p.party_id, p.side, p.currency, p.doc_date, p.created_at, p.amount_minor HAVING SUM(x.amount_minor) < 0 ORDER BY p.ref`,
    [entity, period.start, period.end]
  );
  return found.rows;
}
/** pure: ONE kind for a receivable row; `planned` = { why: Map ref → the planner's why for the receipts it could not link, prepaid: Set of the refs it found a later invoice for, unpaired } */
function kindOf(row, planned) {
  if (row.party_id == null) return 'no_payer';
  if (planned && planned.prepaid.has(String(row.ref))) return 'prepaid'; /* a later invoice of the same contact and amount exists: a deposit, proposed only */
  if (planned && planned.why.get(String(row.ref)) === OVER_OPEN_WORD) return 'over_open';
  const open = Math.abs(Number(row.open_minor)), whole = Math.abs(Number(row.amount_minor));
  return Number.isFinite(whole) && open < whole ? 'overpaid' : 'unapplied';
}
/** the planner's word on a book (moved-in books only; empty when there is no debtors control or nothing moved in): { why: Map ref → why it left a receipt on account, prepaid: Set of receipt refs with a later invoice of the same amount, unpaired: reversals that cancelled no receipt } */
async function plannedOf(handle, entity, currency, wanted) {
  const out = { why: new Map(), prepaid: new Set(), unpaired: [] };
  if (!wanted.length) return out;
  const Links = require('./move-in-assumed-links');
  const chart = await require('./books-store').accounts(handle, entity); /* the shop's own chart, as the move-in reads it: worldOf finds the debtors control by role */
  const plan = Links.planAssumed(await Links.worldOf(handle, entity, chart, currency), currency);
  plan.onAccount.forEach((one) => out.why.set(String(one.ref), one.why));
  plan.prepaidProposals.forEach((one) => out.prepaid.add(String(one.receipt_ref)));
  out.unpaired = plan.unpaired;
  return out;
}
/** the entry of each reversal the planner found unpaired (the list opens the entry): Map ref → entry_id */
async function entriesOf(handle, entity, refs) {
  if (!refs.length) return new Map();
  const found = await handle.query("SELECT ref, entry_id::text AS entry_id FROM party_item WHERE entity_id = $1 AND ref = ANY($2::text[]) AND ref = against_ref", [entity, refs]);
  return new Map(found.rows.map((row) => [String(row.ref), row.entry_id]));
}
/** the unpaired reversals that fall in the period, as rows (kind unpaired_reversal; open_minor = what was paid back, positive) */
async function reversalRows(handle, entity, planned, period, currency) {
  const inside = planned.unpaired.filter((one) => one.day >= period.start && one.day <= period.end);
  const entries = await entriesOf(handle, entity, inside.map((one) => String(one.ref)));
  return inside.map((one) => ({ ref: one.ref, entry_id: entries.get(String(one.ref)) || null, party_id: one.party_id, side: 'receivable', currency, day: one.day, open_minor: Math.abs(Number(one.amount)), planned: true, kind: REVERSAL }));
}
/**
 * unmatchedReceiptsIn(handle, entity, period, currency) → [{ ref, entry_id, party_id, side, currency, day, open_minor (a Number), kind: KINDS | null (payable side) }]
 * kind is set only on the receivable side: the exceptions are what customers paid. A row keeps its own currency; the caller sums per currency.
 */
async function unmatchedReceiptsIn(handle, entity, period, currency, opts) {
  const rows = await readRows(handle, entity, period);
  const sales = rows.filter((row) => row.side === 'receivable');
  const planned = opts && opts.classify === false ? null : await plannedOf(handle, entity, currency, sales.length ? sales : [{}]); /* a sentence that needs no kind (unmatchedNotes) does not read the planner; the reversals are read even when no receipt is unmatched */ /* a sentence that needs no kind (unmatchedNotes) does not read the planner */
  const receipts = rows.map((row) => ({
    ref: row.ref, entry_id: row.entry_id, party_id: row.party_id, side: row.side, currency: row.currency || currency, day: row.day, open_minor: Number(row.open_minor),
    planned: !!(planned && planned.why.has(String(row.ref))), kind: row.side === 'receivable' ? kindOf(row, planned) : null /* with classify:false the kind is the row's own (no_payer, overpaid, unapplied), never over_open */
  }));
  return planned ? receipts.concat(await reversalRows(handle, entity, planned, period, currency)) : receipts;
}
/** pure: the receivable exceptions in the shop's currency → { count, minor, by_kind: { kind: { count, minor } } } | null when none (one other currency never joins the sum: it is counted in `other` and said) */
function summaryOf(rows, currency) {
  const mine = rows.filter((row) => row.kind && row.currency === currency), received = mine.filter((row) => row.kind !== REVERSAL), reversed = mine.filter((row) => row.kind === REVERSAL);
  const other = rows.filter((row) => row.kind && row.currency !== currency).length;
  if (!mine.length && !other) return null;
  const by_kind = {};
  KINDS.forEach((kind) => {
    const list = mine.filter((row) => row.kind === kind);
    if (list.length) by_kind[kind] = { count: list.length, minor: moneyOps.sumMinor(list, currency, (row) => row.open_minor) };
  });
  const reversals = reversed.length ? { count: reversed.length, minor: moneyOps.sumMinor(reversed, currency, (row) => row.open_minor) } : null; /* money paid back: shown beside the receipts, never added to them */
  return { currency, count: received.length, minor: moneyOps.sumMinor(received, currency, (row) => row.open_minor), by_kind, reversals, other };
}
const NOTE_TAIL = ' They may be payment of invoices from before the books started, which the cash basis does not count. The aged receivables report as at the day before the books start would settle it.';
const countWord = (count) => (count === 1 ? '1 receipt' : count + ' receipts');
/**
 * pure: the return's sentences for the receipts the assumed-links planner left on account, ONE PER KIND PRESENT, each with its own count and sum (rows with planned: true, in the shop's currency):
 * unapplied → "A$X in N receipts with nothing open to match." · over_open → "A$Y in M receipts more than the customer had open." A kind with none is not mentioned; no rows, no sentence.
 */
function kindNotes(rows, currency, moneyWords) {
  const planned = rows.filter((row) => row.planned && row.kind && row.currency === currency);
  const part = (kind, words, tail, noun) => {
    const list = planned.filter((row) => row.kind === kind);
    return list.length ? moneyWords(moneyOps.sumMinor(list, currency, (row) => row.open_minor)) + ' in ' + (list.length === 1 ? '1 ' + noun : list.length + ' ' + noun + 's') + ' ' + words + '.' + tail : null;
  };
  const rest = (row) => !['over_open', 'prepaid', REVERSAL].includes(row.kind); /* every other kind of a planned receipt had nothing open to match */
  const nothing = planned.filter(rest);
  return [
    nothing.length ? moneyWords(moneyOps.sumMinor(nothing, currency, (row) => row.open_minor)) + ' in ' + countWord(nothing.length) + ' with nothing open to match.' + NOTE_TAIL : null,
    part('prepaid', 'that a later invoice of the same customer matches exactly, so they may be paid in advance', ' Check them against that invoice.', 'receipt'),
    part('over_open', 'more than the customer had open', NOTE_TAIL, 'receipt'),
    part(REVERSAL, 'paid back that could not be paired with a receipt of that customer and amount (none, or more than 90 days apart)', '', 'reversal')
  ].filter(Boolean);
}
/** the receipts of a cash shop that no invoice claims, in a range, for the Day book's needs-attention list: { keys: { unlinked_receipts: { count, minor, by_kind } }, ids: entry ids } (empty when the kind is not asked, the shop is not on cash, none, or the read failed: the strip is left as it was) */
async function listFor(handle, entity, currency, from, to, kind) {
  const none = { keys: {}, ids: [] };
  if (kind !== 'unlinked') return none; /* the list is read only when asked: the strip's counts cost no extra read (the To do row carries the count from the same helper) */
  try {
    if (!(await require('./books-return-tax-basis').isCashNow(handle, entity))) return none;
    const rows = await unmatchedReceiptsIn(handle, entity, { start: from, end: to }, currency), summary = summaryOf(rows, currency);
    return summary ? { keys: { unlinked_receipts: { count: summary.count, minor: summary.minor, by_kind: summary.by_kind, reversals: summary.reversals } }, ids: rows.filter((row) => row.kind && row.entry_id).map((row) => row.entry_id) } : none;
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
  const back = summary.reversals ? ' ' + moneyWords(summary.reversals.minor) + ' in ' + (summary.reversals.count === 1 ? '1 reversal' : summary.reversals.count + ' reversals') + ' could not be paired with a receipt (none, or more than 90 days apart).' : '';
  const received = summary.count ? moneyWords(summary.minor) + ' in ' + word + ' is not matched to an invoice, so the cash basis does not count ' + (summary.count === 1 ? 'it' : 'them') + ' in your return yet.' : '';
  return (received + back + ' Open the list to see each one.').trim();
}
module.exports = { kindNotes, unmatchedReceiptsIn, listFor, todoFact, summaryOf, todoWords, kindOf, KINDS, REVERSAL };
