# L1-ACC-NOLINES-1 · a bill with no lines is not "over by ₹1,180" (laptop1, 14 Dec 2026)

## The fault
A till bill whose invoice holds totals (ValDtls) but no ItemList reached `paymentGapWait` (lib/books-hooks.js) through `ownCounterBillVerdict` and `boughtCounterBillVerdict`. `byRateOf` summed zero lines to a total of 0, so the gap was judged against a "tax invoice ₹0.00": "Bill ... is over by ₹1,180.00: paid ₹1,180.00, tax invoice ₹0.00. Check the payment, or record the difference by hand." A missing figure was said as zero, and the person was sent to check a payment that was right. The supplier invoice already said the truth (invoiceVerdict, AO-F-03/04).

## Step 1 · one check, one sentence (lib/books-no-lines.js)
`classify` asks `noLinesOrHeadsWait` before any total, gap or refund is judged, for: a counter bill (mine or received), a supplier invoice, a credit note, a debit note. `problemOf(invoice)`: no ItemList, a list that is not a list, an empty list, or a line with no AssAmt is NAMED (AssAmt is the figure the books add up: sumIntoRow_ reads line.AssAmt, so a line with only UnitPrice, TotAmt or TotItemVal would still count as 0). AssAmt 0 is known (a free line, or tax only: byRateOf adds its tax): a free bill is judged as before. Every writer sets AssAmt on every line: lib/tax.js:594 (determine()'s one item builder, for IN, AU, AE, every pack, the no-tax shop, and the till's browser build of the same engine); the frozen invoice is never rewritten by an amendment (tax-copy reads it as frozen); receipts (receiptBill) and move-in imports (move-in-ledger) never go through an ItemList.
The side test is one definition, `sentByOther` / `isMine` (counterBillVerdict reads the same function; its inline copy is gone).

What a person can really do (doors read, not guessed):
- **My own till bill:** the person is the sender, so "ask the sender" is wrong. The sender's door that works after acceptance is PUT /api/chits/:chit_id/void (routes/chits.js:6985, "recorded withdrawal by the SENDER; works after acceptance"; the books reverse what it posted through chitWithdrawn), then bill again with its items; or record the sale by hand in the Day book (POST /api/books/events). Words: "Bill C1-0001 has a total of ₹1,180.00 but no lines, so nothing can be posted from it. Withdraw it and bill it again with its items, or record it by hand in the Day book."
- **A counter bill or invoice I received:** ask the sender, or reject it and record their bill by hand (the same way out the books already give at books-hooks.js:579 and :667). The supplier invoice keeps its true words word for word and gains "or reject it and record their bill by hand".
- **A line with no figure:** "Bill C1-2 line 2 (Tea) carries no amount, so what the bill adds to is not known and nothing is posted." plus the way out for the side.
- **Credit and debit notes:** the same builder with the noun ("Credit note CN-1 has a total of ... but no lines ... issue it again").

## Step 2 · every other place that adds a bill up from its lines
| file:line | what it adds | for a missing list |
|---|---|---|
| lib/books-hooks.js ownCounterBillVerdict / boughtCounterBillVerdict (paymentGapWait) | byRate.total from ItemList | WAS 0, FIXED (the check runs first) |
| lib/books-hooks.js invoiceVerdict | byRate.rows | already named (AO-F-03/04); now the same builder and the same sentence family |
| lib/books-hooks.js saleReturnVerdict (refundGapMinor), supplierNoteVerdict, debitNoteVerdict (carriedRoundOff) | byRate.total from ItemList | WAS 0 ("refund is not the note's total ₹0.00", "its lines add to ₹0.00"), FIXED: same check, credit_note and debit_note purposes |
| lib/books-hooks.js carriedRoundOff (:1218) | TotInvVal vs lines | only reached with lines now |
| lib/books-hooks.js receiptBill (:642) | needs ItemList | right: "has no lines to post" (not a 0) |
| lib/books-hooks.js expenseVerdict, incomeVerdict | business.expense / income amount, not lines | right |
| lib/books-hooks.js daySummaryVerdict | the counter's summary object | right |
| lib/tax-copy.js:636 expenseItcInvoice | ItemList: [] on purpose, ValDtls = the posted input tax | right (a real figure, not a missing one) |
| lib/tax.js:1253 moneyOf_ `gross` | items' TotAmt; 0 with no list; the headline total, tax heads and by_rate come from ValDtls and _cb.slabs | gross shows 0 for not known. NOT CHANGED: the tax engine is cb-country's. Proposal: gross null when there is no list |
| waiting list row (lib/books-waiting-row.js) and the To do row | carry the sentence and the gap as data; no amount of their own | right; a no-lines row has no gap_minor |

Not changed beyond the one-line move: nothing outside lib/books-hooks.js and the new module.

## Step 3 · still never posted
The verdict is `{ kind: 'queue', why }`: nothing posted, the same waiting row, the same todo kind (`record`, the default; no new kind). An open row for the bill is renewed with the new words at its next pass: `books-store.renewOpenRow` (M-F-05) updates `why` and `event` of the open row of the same chit and keeps its tries and place; any re-park does it: the Try again press (retryOutbox), the nightly sweep, or the next hook of the chit. No migration, no backfill.

## Step 4 · red cases (tests/books-no-lines.test.cjs, offline, NOT RUN on the laptop)
missing list · empty list · list that is not a list · a line with no figure (named, 1-based, with its item) · a free bill (lines with AssAmt 0) is not this case · a bill with lines still gets its real payment gap words ("short by ₹80.00") · my bill / received bill / supplier invoice / credit note · "ask the sender" never appears on my own bill · an unreadable total fails closed (queued, never posted).

## Open
- ACC-NOLINES-1b (cb-country): lib/tax.js moneyOf_ gross is 0 for a bill with no list.
- The web could offer "Withdraw and bill again" on that waiting row (P3); today the person uses the bill's own Withdraw.
