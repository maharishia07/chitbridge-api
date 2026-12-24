# Critique: bankfix2-1224, api half (cb-finance, 24 Dec 2026)

DISPUTED CLICK (Athi, walk 24 Dec): on Payables the chip says "1 disputed" and the party's bills show none.

## (a) What was assumed, checked (sit-grund, seat d5r4-cafe, api 7347ac2d0, read-only)
1. "/dues counts a disputed bill the bill list cannot show": TRUE. GET /dues?side=supplier: Tallowood needs { bills 2, disputed 1, overdue 1 }. GET /party/:id/bills?tab=needs: total 1 (W-C11 overdue). `&why=disputed`: total 0. No bill carries `disputed: true` on any tab.
2. Cause: two readers. lib/books-dues.js:266 reads through lib/books-side-items.js, which passes the rows through lib/books-rail-held.js (a bill whose chit is in an OPEN rail dispute gets one derived `disputed` row, in memory). lib/books-party-bills.js:126 read `Store.items` directly. party_item holds no status row for the cafe: the dispute lives on the rail only.
3. "A disputed bill drops out of the open documents": FALSE. `Engines.openDocs` keeps it open with `disputed: true` (checked with the engine), so once the list reads the derived row, `reasonsOf` gives `disputed` and `?why=disputed` finds it.

## (b) Conflicts with standing rules
tests/disputed-one-writer.guard.test.cjs (cb-rail): G1 books-rail-held is required ONLY by books-side-items; G2 the readers of that seam are dues and the cash view. Coordinator's ruling, 24 Dec: the bill list goes through the existing seam (G1 untouched) and G2's list gains ONE reader, with the reason on the line; cb-rail's standard reviews exactly that diff before push. Read only: no write to party_item, no stored flag (the guard's no-write check now covers books-party-bills.js too).

## (c) Simpler way
`readParty` in books-side-items.js: every row of one party (what the list already read), then the same `railHeldRows`. One added function, one changed call. Not `read(..., everyRow)`: that reads the whole control account for one party's page.

## (d) Risks
MONEY (cb-critic on the rail standard, 24 Dec, after the build): the flag is NOT figure-neutral when the party has money on account. The on-account cover skips a disputed bill (lib/receivables.js propose, via books-engines coverByReceipts), so on the list the per-bill owed, status, open/paid counts and bands follow what Dues has shown since #1624: bills 110000 + 110000, 60000 on account, the older one disputed: before 50000 / 110000, now 110000 / 50000 (total 160000 both ways); both disputed: 110000 / 110000 with 60000 on account. Stored as M1-M2 in the test. The coordinator decides whether this needs Athi before landing.
SECOND READING LEFT: lib/bill-owed.js:20 (Unpaid bills) and lib/bill-privacy.js:259 call the same per-bill reader on RAW rows, and lib/bank-open.js:26 is raw too (named "next" in books-rail-held.js:6). The list now equals Dues and can differ from Unpaid bills for such a bill. Not widened here (one guard entry was ruled): a queue line for cb-rail to decide.
One more statement on the list's transaction when the party has an open bill (the dispute read, savepointed; unreadable = the books flag only, logged, never "none"). The route's budget counts trips, not statements: CI's round-trip check decides. The other callers of books-party-bills (bill-owed: owedRows only) do not pass through itemsOf. chequerev-1224 edits lib/books.js and books-cheque-return.js: no shared file.

## (e) VERDICT: BUILD AS RULED
Land the api before the web (the web's pressed chip asks `?why=disputed`; before this PR the answer is empty for a rail dispute).
