'use strict';
// lib/books-rail-held.js — a bill my copy of the chit holds in an OPEN rail dispute reads disputed: shown on Dues, and (a bill WE OWE) HELD from payment (DESIGN-DISPUTED-RAIL-READ s1-s4; the owner, 24 Dec 2026)
// OWNER     cb-rail
// RISK      money (a flag that skips a bill in reminders, the cash view, the pay proposal and every allocation to it) and access (a dispute's reason never reaches a figure)
// OWNS      railHeldRows(db, entity, rows, asOf, settings) → the rows + ONE derived status row per held bill · heldPayableRows(db, entity, rows) → only the derived rows, of the PAYABLE bills
// CALLED BY lib/books-side-items.js (dues, cash view: both sides, as at a day in the shop's zone) · lib/books-payment-advice.js partyItems (the ONE row reader of the payment path: the pay
//           proposal proposeFor, writeAllocation, planItems, the bank sheet's open documents bank-open.js), PAYABLE side only, as at now. NEVER required anywhere else: lib/books.js,
//           books-store.js, books-replay.js, books-hooks.js and the routes read through those two (tests/disputed-one-writer.guard.test.cjs G1)
// FLOW      bill rows (party_item, me) → entry_id → journal_entry.source_chit_id → my chit_disputes in ONE joined statement (dispute-may.disputesOf, named columns only) → dispute-state.stateAt(day)
//           → one in-memory status row 'disputed', derived:true, dated max(day, the ref's latest status row), appended LAST (receivables.applyStatusRow_: equal day, later row wins)
// CARD      03-disputes-service-and-register/disputes-per-party-confidential
// ⭐ ONE ACT (the owner, 24 Dec 2026, PM/ATHI-DECISIONS.md; supersedes the 2 Dec read-only ruling): raising a dispute on a bill we owe IS holding it. The engine freezes a disputed bill
//    (receivables propose skips it, confirmItems refuses it), so the derived row is all the payment path needs; resolving the dispute ends the row and the bill is payable again.
//    A customer's bill is NOT frozen on the payment path (a customer may pay a bill it disputes; RAIL-242 stays open): it only shows disputed and is left out of reminders.
// ⚠️ NOTHING IS WRITTEN. The row is never inserted: the engine hands back only the NEW rows of a write (confirmItems, reverseItems), books-engines.itemOf drops the `derived` key, and
//    no file but this one sets it (guard G2); no writeStatus; the rail's state is not touched. A failed read is logged and gives the books' own flag only (the hold is not invented
//    and not refused). A bill whose dispute was raised BEFORE its acceptance never posts (books-hooks buyerGate's wait): a different rule, a different state.
// A walk-in day entry covering many chits (source_chit_ids) is not one bill's document and is not flagged (backlog).

/** the day a derived row carries: not before `day`, and not before the ref's own latest status row, so it wins the engine's latest-row rule even over a future-dated `undisputed` */
function dayOfRow(day, statusDays) {
  return [String(day)].concat(statusDays.filter(Boolean).map(String)).sort().pop();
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
  const zone = settings; /* books-hooks.dayOf reads the shop's zone from the settings (zoneOf) */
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

/* "open right now" is asked in ONE stated zone on both sides: the clock's day in UTC, and the dispute's raised / resolved days in UTC (dispute-state.stateAt). The answer is the
   one the shop's own day gives on Dues (a dispute is raised on or before now, and ends the moment it is resolved), with no settings read on the payment path. */
const NOW_ZONE = 'UTC';
/** the hold of the PAYMENT path: the derived `disputed` rows of the bills WE OWE (side payable) that are in an open rail dispute right now; [] when none */
async function heldPayableRows(db, entity, rows) {
  const payable = rows.filter((row) => row.side === 'payable');
  if (!payable.length) return [];
  return (await railHeldRows(db, entity, payable, require('./shop-clock').today(NOW_ZONE), NOW_ZONE)).slice(payable.length);
}

module.exports = { railHeldRows, heldPayableRows };
