'use strict';
// OWNS      what each of my bill chits still owes, as the BOOKS say it (the per-bill owed of lib/books-party-bills), so Unpaid bills, the folder door count and the bill step read ONE reader
// FLOW      chit ids ──▶ the party_item rows that hold them (ref = against_ref = chit id) ──▶ ALL that party's items on that control account (one read) ──▶ books-engines.dues (the netted bills) ──▶ owed per chit
// @stage tested
// CALLED BY lib/bill-steps.js (facts)
/**
 * CARD 16-finance/collections-and-dues · REQ-UNPAID-BILLS (docs #181), FABLE-1130-6.
 * ⭐ A BILL IS ON "UNPAID BILLS" WHEN THE BOOKS SAY IT IS OWED, NOT WHEN ITS CHIT STEP IS OPEN. The step (Received → Goods checked → Accepted → Closed) is a goods-and-acceptance
 * fact; payment never closed a received bill, and an accepted bill with the goods in closed with money still owed. The books' netting (a return journal with no chit link, a payment
 * on account) is only visible per PARTY, so the owed of a chit is the party's netted open bill, never the chit's own paid line.
 * Never recomputed: Engines.netOpen is the same netting GET /dues and GET /party/:id/bills read (dues().open).
 */
const Engines = require('./books-engines');

/** owedOfItems(items, asOf) → Map(ref → { owed_minor, amount_minor, date }) for every BILL document in the party items (pure; the engine's own netting) */
function owedOfItems(items, asOf) {
  const rows = (items || []).filter((item) => !item.date || String(item.date) <= asOf);
  const out = new Map();
  if (!rows.length) return out;
  const open = Engines.netOpen(rows).by_ref; /* the engine's own netting: dues().open is this call, without the pack the ageing needs */
  const outstanding = Engines.receivables().outstanding(rows).by_ref;
  Object.keys(outstanding)
    .map((ref) => outstanding[ref])
    .filter((doc) => doc.kind === 'bill')
    .forEach((doc) => {
      const face = Math.abs(Number(doc.bill_minor != null ? doc.bill_minor : doc.outstanding_minor));
      out.set(String(doc.ref), { owed_minor: open[doc.ref] ? open[doc.ref].outstanding_minor : 0, amount_minor: face, date: doc.date || null });
    });
  return out;
}

/**
 * read(db, entity_id, chitIds, asOf) → { on, byChit: Map(chit_id → { owed_minor, amount_minor, date }) }
 * on = the shop keeps books at all (a party_item exists): with none, nothing here says anything and the caller keeps the chit step. A chit with no party_item (an unaccepted received bill) is simply absent.
 */
async function read(db, entityId, chitIds, asOf) {
  const out = { on: false, byChit: new Map() };
  if (!chitIds || !chitIds.length) return out;
  const anyItem = await db.query(`SELECT 1 FROM party_item WHERE entity_id = $1 LIMIT 1`, [entityId]);
  out.on = anyItem.rows.length > 0;
  if (!out.on) return out;
  const holders = await db.query(
    `SELECT DISTINCT i.ref, i.party_id, i.account_id
       FROM party_item i
      WHERE i.entity_id = $1 AND i.ref = i.against_ref AND i.ref_kind = 'bill' AND i.ref = ANY($2::text[])`,
    [entityId, chitIds.map(String)]
  );
  if (!holders.rows.length) return out;
  const parties = [...new Set(holders.rows.map((row) => String(row.party_id)))];
  const accounts = [...new Set(holders.rows.map((row) => String(row.account_id)))];
  const rows = (
    await db.query(
      `SELECT item_id, party_id, account_id, side, ref, against_ref, ref_kind, kind, amount_minor, pending_minor, currency, due_date, doc_date,
              status, reverses, reverses_kind, entry_id, payment_id, note, created_at FROM party_item
        WHERE entity_id = $1 AND party_id = ANY($2::uuid[]) AND account_id = ANY($3::uuid[]) ORDER BY created_at, item_id`,
      [entityId, parties, accounts]
    )
  ).rows;
  /* one engine run per (party, control account): the netting never crosses a party or a side */
  const groups = new Map();
  rows.forEach((row) => {
    const key = row.party_id + '|' + row.account_id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  });
  groups.forEach((list, key) => {
    const owed = owedOfItems(list.map((row) => Engines.itemOf(Object.assign({}, row, { amount_minor: Number(row.amount_minor) }))), asOf);
    owed.forEach((value, ref) => out.byChit.set(ref, value));
  });
  return out;
}

module.exports = { owedOfItems, read };
