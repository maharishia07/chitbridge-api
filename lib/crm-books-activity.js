/**
 * crm-books-activity.js — A BOOKS-ONLY BILL, RECEIPT OR JOURNAL MOVES THE PARTY'S CRM ACTIVITY (boundary walk 4 Dec 2026, BW-01/02/07)
 * OWNER     cb-crm
 * RISK      plain
 * OWNS      the books posting → customer_list.txn_count / last_txn_at, through crm.traded (the one writer)
 * CALLED BY lib/books.js putItems (every write of an entry's party items) · routes/chits.js · lib/chits-send-bill.js · routes/catalogue.js (countedCustomer)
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
  const crmLib = require('./crm');
  for (const [party, mine] of tally) await crmLib.traded(db, owner, party, mine.latest, { bills: mine.bills.size });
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
/** after an entry's party items are written (lib/books.js putItems): the party's CRM activity, in a savepoint — a CRM write never fails a posting */
const touched = (db, owner, items) => require('../db').trySavepoint(db, () => touchFromItems(db, owner, items), null);
||||||| parent of 81c2d3813 (Chit, order and catalogue auto-adds count through crm.countedCustomer -> crm.traded (BW-02): golden re-frozen on sit-in; one-writer guard)
/** the ONE door for writing an entry's party items: the rows (books-store.insertItems), then the party's CRM activity — in a savepoint, a CRM write never fails a posting */
async function insertItems(store, db, owner, items) {
  await store.insertItems(db, owner, items);
  await require('../db').trySavepoint(db, () => touchFromItems(db, owner, items), null);
}
module.exports = { insertItems, touchFromItems, tallyByParty };
/* (BW-02 follow-up) the other doors that count a bill — a sent chit, an order, a catalogue order — live beside the books door, both through crm.traded */
/**
 * ⭐ A CUSTOMER WHOSE BILL IS COUNTED (BW-02 follow-up): on the list → traded() counts it; not on the list → added with that first bill (txn_count 1). The auto-adds of
 * a sent chit, an order and a catalogue order all come here, so txn_count has ONE writer. A lost race (the row appeared between the two statements) counts through traded().
 */
async function countedCustomer(db, owner, party_id, customerType, addedVia) {
  const crmLib = require('./crm');
  const bumped = await crmLib.traded(db, owner, party_id);
  if (bumped) return bumped;
  const made = await db.query(
    `INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, added_via, txn_count, last_txn_at) VALUES ($1, $2, $3, $4, 1, NOW())
     ON CONFLICT (owner_entity_id, customer_identity_id) DO NOTHING RETURNING customer_identity_id AS party_id, txn_count, last_txn_at`,
    [owner, party_id, customerType, addedVia]
  );
  return made.rows[0] || crmLib.traded(db, owner, party_id);
}

module.exports = { countedCustomer, touched, touchFromItems, tallyByParty };
