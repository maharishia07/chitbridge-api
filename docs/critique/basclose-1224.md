# Critique · basclose-1224 · BAS 1B of a closed quarter moves after a late reversal (living demo finding 3, P1)

Written before any code. Evidence: docs repo branch demo5-1224, `PM/demo/RISK-CIRCLE-LIVING-DEMO.md` row 3; state-r5 `q1_before` / `q1_after` (sit-grund, api 8202b9dc).

## (a) What the brief assumes, checked
- "1B 380 against a ledger of 980 is a fault": FALSE. Hand figures for the cafe's Jul-Sep: rent 3 x A$2,200.00 incl (GST 200.00 each = 600.00), beans 3 x A$1,100.00 (100.00 each = 300.00), menu design A$880.00 (80.00): ledger input tax 980.00.
  The beans and the design came over the rail (the chit is the tax invoice, lib/books-evidence.js:66); the three rents are own expense chits over the pack's threshold with no tax invoice held, so their 600.00 waits (lib/books-credit-waits.js, DECISIONS 4 Dec 2026; the pack cites GST Act 1999 s.29-10(3), lib/reg-au-v105.js:26). 980.00 - 600.00 = 380.00. The answer itself names it: `credit_waiting` 3 entries, 600.00.
- "the reversal is dated into the closed period": FALSE. lib/books.js:1379 (writeReversal, postingDateFor) dates it in the original's month only when open, else on the first open day; the answer carries `moved`.
- "the return is recomputed live instead of read from what was closed": TRUE in part. A closed period is read again from the ledger plus the ids its close stored (books-credit-waits.js:13). The fault: needInvoice (books-credit-waits.js:40) asks books-evidence.flagOf, and assessable (books-evidence.js:34) drops an entry once it is reversed. The reversed July rent leaves the standing, so adjust no longer takes it out of Q1: Q1 "claims" 200.00 it never claimed (380.00 -> 580.00) and the reversal's -200.00 lands in the open quarter. The waiting list drops from 3 to 2 at the same moment (state-r5 diff).
- "expense chit into a locked month posted with no flag, same door": UNKNOWN as a cause here; it is the posting-date move (postingDateFor), not this read. Not changed in this round; noted for the report.

## (b) Conflicts
- One calculation: the standing is the one finder for the return, the close and the bridge. The fix widens it; no second read, no stored copy of the boxes.
- flagOf stays the one threshold rule (the Day book flag must still leave a reversed entry alone): the standing asks it for the entry as it was posted.

## (c) Simpler way
- Storing each close's boxes and reading them back would hide the fault and add a second home for the figures. Not taken.

## (d) Risks
- Cash-basis bills are placed by the engine (applyToCash). A taken-back bill keeps today's behaviour exactly (marked as a document, nothing told to the engine); only the accrual reading and expenses change.
- REVERSALS_SQL (books-store.js:401) gains one column (the reversal's posting day); its three other readers name their columns.
- The Q1 answer's `credit_waiting` list is what waits now; it will show 2 after the reversal while the boxes, the net and the reconciliation line stay. The demo's whole-answer compare must compare the figures.
- A never-claimed credit that is reversed must not be clawed back in the open quarter either (it was in no return): the reversal's lines leave the open quarter's boxes with it. A credit that WAS claimed stays in its period and the reversal reduces the open quarter.

## (e) VERDICT: BUILD WITH CHANGES
1. No change to the 380.00 (decided rule); the report says why and shows the hand figures.
2. No change to reversal dating (already right).
3. Fix in lib/books-credit-waits.js only (+ the reversal's day in the one lines read).
