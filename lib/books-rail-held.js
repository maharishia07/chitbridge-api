'use strict';
// lib/books-rail-held.js — a bill my copy of the chit holds in an OPEN rail dispute is shown disputed, read-only (DESIGN-DISPUTED-RAIL-READ s1-s4, slice 1)
// OWNER     cb-rail
// RISK      money (a flag that skips a bill in reminders, the cash view) and access (a dispute's reason never reaches a figure)
// OWNS      railHeldRows(db, entity, rows, asOf, settings) → the rows + ONE derived status row per held bill
// CALLED BY lib/books-side-items.js (dues, cash view) — the ONE read seam in this slice (the bank sheet, bank-open.js, is the next: its route's trip budget is counted by hand). NEVER lib/books.js, books-payment-advice.js (partyItems, lockedItems,
//           proposeFor, paymentOutcome), books-store.js or books-replay.js: a write path must read raw rows, so no money outcome moves (tests/disputed-one-writer.guard.test.cjs)
// FLOW      bill rows (party_item, me) → entry_id → journal_entry.source_chit_id → my chit_disputes in ONE joined statement (dispute-may.disputesOf, named columns only) → dispute-state.stateAt(day)
//           → one in-memory status row 'disputed', derived:true, dated max(day, the ref's latest status row), appended LAST (receivables.applyStatusRow_: equal day, later row wins)
// CARD      03-disputes-service-and-register/disputes-per-party-confidential
// ⚠️ NOTHING IS WRITTEN. The row is never inserted (books-engines.itemRow refuses derived:true); no writeStatus; the rail's state is not touched. A failed read is NEVER "none":
//    the books flag only, logged. A bill whose dispute was raised BEFORE its acceptance never posts (books-hooks buyerGate's wait): a different rule, a different state.
// A walk-in day entry covering many chits (source_chit_ids) is not one bill's document and is not flagged (backlog).
const hooks = require('./books-hooks');

/** the day a derived row carries: not before `day`, and not before the ref's own latest status row, so it wins the engine's latest-row rule even over a future-dated `undisputed` */
function dayOfRow(day, statusDays) {
  return statusDays.reduce((latest, one) => (one && String(one) > latest ? String(one) : latest), day);
}

/** rows (party_item rows, raw) → rows plus one derived `disputed` status row per OPEN bill whose chit has a dispute open as at `asOf` */
async function railHeldRows(db, entity, rows, asOf, settings) {
  const Engines = require('./books-engines'),
    DisputeMay = require('./dispute-may'),
    State = require('./dispute-state');
  const bills = rows.filter((x) => x.ref_kind === 'bill' && x.ref === x.against_ref && x.entry_id);
  if (!bills.length) return rows;
  const byRef = Engines.receivables().outstanding(rows.map(Engines.itemOf)).by_ref; /* the ONE open figure: the engine's, never a second netting */
  const open = bills.filter((x) => byRef[x.against_ref] && byRef[x.against_ref].kind === 'bill' && byRef[x.against_ref].outstanding_minor !== 0);
  if (!open.length) return rows;
  const disputes = await DisputeMay.disputesOf(db, entity, open.map((x) => String(x.entry_id)));
  if (disputes === null) return rows; /* unreadable: said in the log, never "none" shown as a clean bill */
  const zone = hooks.zoneOf(settings);
  const heldEntries = new Set(disputes.filter((x) => State.stateAt(x, asOf, zone) === 'open').map((x) => String(x.entry_id)));
  const derived = [];
  open.forEach((bill) => {
    if (!heldEntries.has(String(bill.entry_id))) return;
    const own = rows.filter((x) => x.ref_kind === 'status' && x.against_ref === bill.against_ref).map((x) => Engines.itemOf(x).date);
    derived.push({
      item_id: null, entry_id: null, party_id: bill.party_id, account_id: bill.account_id, side: bill.side, ref: bill.against_ref, against_ref: bill.against_ref, ref_kind: 'status', kind: null,
      amount_minor: 0, pending_minor: null, currency: bill.currency, due_date: null, doc_date: dayOfRow(asOf, own), status: 'disputed', created_at: new Date(), derived: true
    });
  });
  return derived.length ? rows.concat(derived) : rows;
}

module.exports = { railHeldRows };
