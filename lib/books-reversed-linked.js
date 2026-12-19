// @stage tested
// @stage-note [BOOKS · CASH BASIS · REVERSED BUT STILL LINKED] a customer receipt the bank paid back whose older move-in link still shows invoices paid: named for the owner, one invoice at a time, never dropped.
'use strict';
/**
 * lib/books-reversed-linked.js — THE ONE READER OF INVOICES STILL SHOWN PAID BY A RECEIPT THE BANK GAVE BACK (queue 9zs part b; ATHI-DECISIONS 12 and 14, 18 Dec 2026).
 * OWNER     cb-accounting
 * RISK      money (reads only: no allocation, no figure of any return moves)
 * OWNS      reversedLinkedIn(handle, entity, reversals, currency) (the rows: one per invoice) · pairOf (pure: which receipt each reversal paid back) · notesOf (the sentences, one per invoice) · MAX_NOTES
 * CALLED BY lib/books-return-tax-basis.js excessNote (the return's notes, beside the other kinds of unmatched money)
 * FLOW      the reversals the assumed-links planner left unpaired (books-unmatched-receipts rows of kind unpaired_reversal) ──▶ the assumed allocations of that contact (party_item, note assumed:a|b|c) ──▶ the receipt of exactly that amount, the latest on or before the reversal ──▶ its invoices
 * CARD      14-accounting/README
 * ⭐ WHY A READER OF ITS OWN: an older move-in pass linked the receipt to invoices BEFORE rule u could cancel it against its own reversal (api #1964), so the planner (worldOf) sees a receipt with nothing left and the reversal stays unpaired. worldOf is NOT changed: this reads the stored allocations.
 * ⭐ NOTHING IS DROPPED: the allocation stays; the owner reopens the invoice through receivables release (ATHI-DECISIONS 12). A receipt already set against a reversal (assumed:u) is not named again.
 */
const moneyOps = require('./books-money-ops'); /* the ONE place minor units are added */
const Links = require('./move-in-assumed-links'); /* the planner's own day limit and day count: one definition of how far apart a receipt and its reversal may be */
const MAX_NOTES = 20; /* one sentence per invoice up to here; the next sentence counts the rest */
const LINKED = 'assumed:'; /* the stamp of move-in-assumed-links (isAssumed is the one reader; the SQL needs the prefix) */
const SETTLED = 'assumed:u'; /* rule u: the receipt was set against its own reversal */

/** the stored assumed allocations of these contacts, with the receipt's own total and day and the invoice's entry: one row per allocation */
async function allocationsOf(handle, entity, parties) {
  const found = await handle.query(
    `SELECT a.party_id::text AS party_id, a.ref AS receipt_ref, a.against_ref AS invoice_ref, a.note, (-a.amount_minor) AS minor, r.total_minor, r.day AS receipt_day, i.entry_id::text AS invoice_entry
       FROM party_item a
       JOIN (SELECT ref, (-amount_minor) AS total_minor, COALESCE(doc_date, created_at::date)::text AS day FROM party_item
              WHERE entity_id = $1 AND side = 'receivable' AND ref = against_ref AND ref_kind IN ('on_account', 'advance') AND party_id = ANY($2::uuid[]) AND ${require('./books-allocation-sql').notCreditNoteSql('party_item')}
                AND NOT EXISTS (SELECT 1 FROM journal_entry o WHERE o.entry_id = party_item.entry_id AND o.is_opening IS TRUE)) r ON r.ref = a.ref
       LEFT JOIN party_item i ON i.entity_id = a.entity_id AND i.ref = a.against_ref AND i.ref = i.against_ref AND i.ref_kind = 'bill'
      WHERE a.entity_id = $1 AND a.side = 'receivable' AND a.ref_kind = 'allocation' AND a.ref <> a.against_ref AND a.party_id = ANY($2::uuid[]) AND a.note LIKE $3
        AND NOT ${require('./books-allocation-sql').reversedSql('a')}
      ORDER BY a.item_id`,
    [entity, parties, LINKED + '%']
  );
  return found.rows;
}
/**
 * pure: reversals = [{ ref, party_id, day, amount }] (amount positive), allocations = allocationsOf rows → [{ reversal, receipt_ref, receipt_day, links: [{ invoice_ref, invoice_entry, minor }] }].
 * A reversal takes the LATEST receipt of its contact with exactly its amount dated on or before it (the test rule u and the planner use); a receipt is taken once; a receipt rule u already settled is never taken.
 */
function pairOf(reversals, allocations) {
  const receipts = new Map();
  allocations.forEach((row) => {
    const key = row.party_id + '|' + row.receipt_ref;
    if (!receipts.has(key)) receipts.set(key, { party_id: row.party_id, ref: row.receipt_ref, day: row.receipt_day, total: Number(row.total_minor), settled: false, links: [] });
    const receipt = receipts.get(key);
    if (row.note === SETTLED) receipt.settled = true;
    else receipt.links.push({ invoice_ref: row.invoice_ref, invoice_entry: row.invoice_entry || null, minor: Number(row.minor) });
  });
  const open = [...receipts.values()].filter((receipt) => !receipt.settled && receipt.links.length);
  const sorted = reversals.slice().sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : String(a.ref) < String(b.ref) ? -1 : 1));
  const out = [];
  sorted.forEach((reversal) => {
    const twins = open.filter((receipt) => receipt.party_id === String(reversal.party_id) && receipt.total === Number(reversal.amount) && receipt.day <= reversal.day && Links.writtenBefore(receipt.ref, reversal.ref) && Links.daysApart(receipt.day, reversal.day) <= Links.MAX_TWIN_DAYS);
    twins.sort((a, b) => (Number(b.day === reversal.day) - Number(a.day === reversal.day)) || (Links.numberRank(a.ref) < Links.numberRank(b.ref) ? 1 : Links.numberRank(a.ref) > Links.numberRank(b.ref) ? -1 : a.day < b.day ? 1 : a.day > b.day ? -1 : 0)); /* the receipt of the reversal's own day first, then the highest journal number (the planner's reading), then the latest day */
    const twin = twins[0];
    if (!twin) return;
    open.splice(open.indexOf(twin), 1);
    out.push({ reversal, receipt_ref: twin.ref, receipt_day: twin.day, links: twin.links });
  });
  return out;
}
/**
 * reversedLinkedIn(handle, entity, reversals, currency) → [{ invoice_ref, invoice_entry, party_id, party_no, minor, currency, receipt_ref, receipt_day, reversal_ref, reversal_day }]
 * reversals = the unpaired-reversal rows books-unmatched-receipts already read ({ ref, party_id, day, open_minor }): the planner is NOT read a second time. Empty when none, or when no allocation was stored.
 */
async function reversedLinkedIn(handle, entity, reversals, currency) {
  const mine = (reversals || []).filter((row) => row.party_id != null && row.currency === currency).map((row) => ({ ref: row.ref, party_id: row.party_id, day: row.day, amount: Math.abs(Number(row.open_minor)) }));
  if (!mine.length) return [];
  const parties = [...new Set(mine.map((row) => String(row.party_id)))];
  const pairs = pairOf(mine, await allocationsOf(handle, entity, parties));
  if (!pairs.length) return [];
  const numbers = new Map();
  for (const party of [...new Set(pairs.map((pair) => String(pair.reversal.party_id)))]) numbers.set(party, await require('./books-store-parties').partyNoOf(handle, entity, party));
  return pairs.flatMap((pair) => pair.links.map((link) => ({
    invoice_ref: link.invoice_ref, invoice_entry: link.invoice_entry, party_id: String(pair.reversal.party_id), party_no: numbers.get(String(pair.reversal.party_id)) || null, minor: link.minor, currency,
    receipt_ref: pair.receipt_ref, receipt_day: pair.receipt_day, reversal_ref: pair.reversal.ref, reversal_day: pair.reversal.day
  })));
}
/** pure: the sentences, ONE PER INVOICE (the first MAX_NOTES, then one that counts the rest and their sum), each with the reminder; names = { party_id: name }, moneyWords(minor) = the one money wording */
function notesOf(rows, names, moneyWords) {
  const shown = rows.slice(0, MAX_NOTES).map((row) => {
    const who = (names[row.party_id] || 'a customer') + (row.party_no ? ' (' + row.party_no + ')' : '');
    return 'Invoice ' + row.invoice_ref + ' of ' + who + ' still shows ' + moneyWords(row.minor) + ' paid by the receipt ' + row.receipt_ref + ' of ' + row.receipt_day + ', but that money was paid back on ' + row.reversal_day +
      '. Check it, and if the customer still owes it reopen the invoice through receivables release. Nothing was changed for you.';
  });
  const rest = rows.slice(MAX_NOTES);
  if (rest.length) shown.push(rest.length + ' more invoices (' + moneyWords(moneyOps.sumMinor(rest, rest[0].currency, (row) => row.minor)) + ') show paid by receipts that were paid back. Open receivables to see each one.');
  return shown;
}
module.exports = { reversedLinkedIn, pairOf, notesOf, MAX_NOTES };
