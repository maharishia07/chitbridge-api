/**
 * crm-books-activity.js — A BOOKS-ONLY BILL, RECEIPT OR JOURNAL MOVES THE PARTY'S CRM ACTIVITY (boundary walk 4 Dec 2026, BW-01/02/07)
 * OWNER     cb-crm
 * RISK      plain
 * OWNS      the books posting → customer_list.txn_count / last_txn_at, through crm.traded (the one writer)
 * CALLED BY lib/books.js (every write of an entry's party items)
 * FLOW      the party_item rows of one entry ──▶ touchFromItems ──▶ tallyByParty ──▶ crm.traded({ bills })
 * CARD      04-crm/crm-party-list
 */
'use strict';
/**
 * BOOKS-ONLY ACTIVITY (BW-01/02/07, boundary walk 2026-12-04): a sale, receipt, credit note or journal keyed in the books moves the party's CRM facts the same
 * way a counter bill does. Customer side only; one bill document counts once (distinct party + ref); an opening balance, a reversal row and an entry a chit made
 * (the chit path counts it already) count as nothing, but a dated receipt or credit still marks last activity. A party with no customer_list row is left alone
 * (UPDATE only). The caller wraps it in a savepoint: a CRM write never fails a posting.
 */
async function touchFromItems(db, owner, items) {
  const rows = (items || []).filter((item) => item && item.side === 'receivable' && !item.reverses && item.party_id);
  if (!rows.length) return;
  const made = rows[0].entry_id ? (await db.query(`SELECT source_chit_id FROM journal_entry WHERE entity_id = $1 AND entry_id = $2`, [owner, rows[0].entry_id])).rows[0] : null;
  const tally = tallyByParty(rows, !!(made && made.source_chit_id));
  const crm = require('./crm');
  for (const [party, mine] of tally) await crm.traded(db, owner, party, mine.latest, { bills: mine.bills.size });
}
/** party_item rows -> per party: the distinct bill documents to count (none when a chit made the entry) and the latest document day */
function tallyByParty(rows, byChit) {
  const tally = new Map();
  for (const item of rows) {
    const key = String(item.party_id);
    tally.set(key, addRow(tally.get(key) || { bills: new Set(), latest: null }, item, byChit));
  }
  return tally;
}
/** one party_item row into its party's tally: a bill document counts once, the document day only ever moves later */
function addRow(mine, item, byChit) {
  const countsAsBill = item.ref_kind === 'bill' && item.kind !== 'opening_balance' && Number(item.amount_minor) > 0;
  if (countsAsBill && !byChit) mine.bills.add(String(item.ref));
  const docDay = item.doc_date ? require('./books-engines').ymd(item.doc_date) : null;
  if (docDay && (!mine.latest || docDay > mine.latest)) mine.latest = docDay;
  return mine;
}
/** the ONE door for writing an entry's party items: the rows (books-store.insertItems), then the party's CRM activity — in a savepoint, a CRM write never fails a posting */
async function insertItems(store, db, owner, items) {
  await store.insertItems(db, owner, items);
  await require('../db').trySavepoint(db, () => touchFromItems(db, owner, items), null);
}
module.exports = { insertItems, touchFromItems, tallyByParty };
