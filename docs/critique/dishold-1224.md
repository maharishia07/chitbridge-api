# Critique · dishold-1224 · a dispute on a bill we owe HOLDS it from payment (Athi 24 Dec 2026, docs master e3ff91b16 PM/ATHI-DECISIONS.md; Fable FW24-D01)

Written before any code. Owner: cb-finance (payment path) with cb-rail (lib/books-rail-held.js, the guard).

## (a) What the brief assumes, checked against develop 6fdedea78
- TRUE · "Hold this bill" is POST /parties/:id/dispute (routes/books.js:1573): it stores a `disputed` status row; the engine freezes that bill (lib/receivables.js:308-321 propose skips it, :423 confirm refuses it).
- TRUE · the pay proposal is lib/books.js:785 proposeFor; it already leaves out `item.disputed` (books.js:801) and reads the party's rows through partyItems (lib/books-payment-advice.js:34).
- TRUE · an OPEN rail dispute reaches the books only as ONE derived in-memory status row (lib/books-rail-held.js railHeldRows), fed to Dues and the cash view through lib/books-side-items.js. Guard G1 forbids it on the payment path (2 Dec ruling).
- TRUE · every "can this be paid" reader asks the engine's ONE flag (`by_ref[].disputed`) over partyItems: proposeFor, writeAllocation (books.js:1092, confirmItems), planItems (books.js:715), lib/bank-open.js:26 (the bank sheet's open documents), books-pay-side.
- TRUE · receivables side: reminders and the on-account cover (books-engines.netOpen) read the Dues seam, which already carries the derived row for both sides. Same reading; nothing to add.
- FALSE (small) · lib/books-rail-held.js says "books-engines.itemRow refuses derived:true": no such refusal exists (grep `derived` lib/books-engines.js: 0). The protection is that the engine returns only NEW rows and itemOf drops the key. The header is corrected; the test proves no status row is written.

## (b) Conflicts
- Guard G1 (tests/disputed-one-writer.guard.test.cjs) encodes the superseded ruling: updated to the new rule with the decision cited, never bypassed. G2-G4 stand (no file but books-rail-held sets `derived: true`; disputesOf has one caller).
- "ONE act" could be built as the rail WRITING a books status row at raise and resolve. Refused: two stored states drift (a hand Release while the dispute is open), and the status writer must stay the one rail writer. The derived row keeps one fact (the dispute) and one reading (the engine's flag).

## (c) The simpler way (taken)
Widen the ONE row reader of the payment path, partyItems: for the PAYABLE side it appends railHeldRows' derived row before the engine reads. No new check anywhere: proposeFor, the Pay preview, the one-call record, POST /payments allocations, the bank sheet's open documents all follow because they already read `disputed`. Resolve = the dispute is no longer open = no derived row = released.

## (d) Risks
- Money: payables only. A customer who pays a bill they dispute must still be able to settle it (RAIL-242 stays open for the receivable freeze); partyItems filters `side === 'payable'`.
- A stored hand Release cannot lift a rail hold (the derived row is dated last, by design): the dispute must be resolved on the rail. Said in the PR for the web lane (disfix-1224): a label, not built here.
- A failed dispute read: logged, the books flag only (as on Dues). The hold then fails open for that read; refusing every supplier payment on a read failure is worse.
- Trips: +3 statements (SAVEPOINT, one joined read, RELEASE) per supplier-side partyItems with an open chit bill (none with no open payable). Stated in the PR.
- Lanes: bankfix2-1224 edits books-side-items.js and guard G2 (not touched here; G1 lines only). disfix-1224 is web. No migration, no engines change, no contract key (proposal[].disputed exists).

## (e) VERDICT: BUILD AS BRIEFED (payables only; receivable freeze stays with RAIL-242)

## Test strategy
Stored test tests/dispute-holds-payable.test.cjs, red first: Juniper's figures (FB-201 440.00 disputed, FB-202 + FB-203 = 440.00; 880.00 before and after resolve), the confirm refusal, the bank sheet's open list, the customer side unmoved, nothing written. Proof on sit-x5 with the seat's own data, before and after.
