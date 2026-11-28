'use strict';
// OWNS      the LIVE amount still due on a bill, as the books see it TODAY (net of its allocations AND of the party's receipts on account): liveDueByRef — the ONE helper bill-steps reads for "is anything still owed on this bill"
// CALLED BY lib/bill-steps.js (facts: the live `owed` flag and the `money.settled` mark of a bill step). The stored step text ("Paid 300.00 of 1,000.00 · 700.00 due", bill-privacy.billAmounts) is HISTORY of that payment and is never read here or changed.
// FLOW      bill refs → the party items of the parties holding them (books-open-items.rowsSql scoped to those parties, one read) → engine items → books-engines.netOpen per control account → Map(ref → minor still due)
// CARD      16-finance/collections-and-dues
// MR        better: one helper over netOpen (the ONE due figure, walk R73) instead of a SUM(party_item) per bill that ignored a receipt left on account
/**
 * ⭐ DRIFT 8 · dues.bill.due (28 Nov 2026, critic CHANGE): bill-steps counted a bill's open amount as SUM(party_item.amount_minor) per bill — gross of a receipt on account — while Remind, the party bills page and the Cash view
 * read books-engines.netOpen (net of it). The same bill was "still owed" on the Bills folder and "paid" on Remind. Now the folder's live flag reads netOpen too, through this one door.
 * netOpen is PER PARTY: a receipt covers only its own party's bills, so the read is scoped to the parties holding the asked bills and netted per control account (a party that is both customer and supplier keeps two accounts).
 */
const Store = require('./books-store');
const Engines = require('./books-engines');

/**
 * liveDueByRef(db, entity, refs) → Map(ref → minor units still due now, 0 when nothing is). Only the refs that are bills of mine appear;
 * a ref the books hold no bill row for is absent (the caller keeps its own answer). One read of the party items, no per-bill query.
 */
async function liveDueByRef(db, entity, refs) {
  const asked = (refs || []).map(String).filter((ref) => ref);
  const out = new Map();
  if (!asked.length) return out;
  const rows = await Store.openItemsOfBills(db, entity, asked);
  const byAccount = new Map();
  rows.forEach((row) => {
    const key = String(row.account_id);
    if (!byAccount.has(key)) byAccount.set(key, { items: [], bills: new Set() });
    const group = byAccount.get(key);
    group.items.push(Engines.itemOf(row));
    if (row.ref_kind === 'bill' && row.ref === row.against_ref && asked.includes(String(row.ref))) group.bills.add(String(row.ref));
  });
  byAccount.forEach((group) => {
    const net = Engines.netOpen(group.items).by_ref; /* a bill netOpen no longer lists has nothing left to pay */
    group.bills.forEach((ref) => out.set(ref, net[ref] ? net[ref].outstanding_minor : 0));
  });
  return out;
}

module.exports = { liveDueByRef };
