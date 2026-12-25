# Critique before build: basowed-1224 (cb-accounting, 24 Dec 2026)

Brief: the Overview's "BAS owed" leaves out a CLOSED, never paid period (rehearse-1224 R01, demo cafe: Q1 closed, GST A$830 + W2 A$1,500 unpaid; the tile says A$1,616 = Q2 only). Plus critic C01: the BAS page headline says A$616 (GST only) where the Overview says A$1,616.

(a) What the brief assumes, checked against origin/develop f61dd92db
- TRUE: `lib/books-cashflow-return.js` endedOwed drops every closed period (`!closed.has(item.period)`), so earlierReturns never names a closed, unpaid return.
- PARTLY: the api already carries the money. gstLine's `earlier.payable_minor` = ledger owed in all (gstPayableAt) less the period's figure = A$2,330 on the demo cafe; it is unnamed (no `returns`) and the Overview tile paints `payable_minor` only. So the fix is to NAME it and to carry one total, not to add a calculation.
- TRUE: `lib/books-todo-return-owed.js` mayBeAsked refuses every pack that `return-overdue.asksReturns` (BAS); the overdue row stops at "not closed", so a closed, unpaid BAS has no To do row.
- FALSE as written: `books-still-owed.gstStillToPay` cannot be the reader for a BAS period as it stands (it takes a month { fy, period } and holds no PAYG). It is the right HOME: widened there, not copied.
- TRUE: the BAS page's closed state (`lib/books-closed-state.js`) sums PAYG into paid_minor but its still_to_pay_minor is GST only (gstStillOwed: set-off heads). Same family as C01.
- A BAS payment is posted by POST /gst/pay (tax_payment, alias gst_payment) naming its period (tax_period); `books-remit-heads.periodDue` reads a period's W2 less the payments naming it.

(b) Conflicts: docs/one-figure/gst-owed-overview.json makes books-cashflow gstLine the ONE reader of the tax owed on the Dashboard, Cash view and To do. Kept: the total and the parts ride gstLine's answer; no screen adds. endedOwed is also the close-order list (books-close-order) and stays "not closed"; the owed list gets its own filter. books-cashflow*.js is cb-finance's (same group, G-MONEY).

(c) Simpler way: none smaller. One function in books-still-owed (`returnsStillToPay`): finished periods, an open one from the return page's figure as today, a closed one from the close's own carried figure (gstStillOwed, what the pay door accepts) plus its W2 less payments naming it (periodDue). earlierReturns delegates to it; the To do row and closed_state read the same function.

(d) Risks: a shop that paid a closed BAS with a payment naming no period would read as owing; gstLine's ledger cap (never more than the ledger owes) already bounds the Overview and Cash view, and the To do row reads the capped list's rule (shown only while the ledger still owes it). Contract keys are additive (web-api.json). No migration, no engines change. Twin web PR (Overview tile parts, BAS headline C01); web lands first.

(e) VERDICT: BUILD WITH CHANGES: the reader is widened in books-still-owed (not gstStillToPay's month signature); the headline total is the ledger's own carried figure with the parts named beside it; AU's To do row is gated by the pack test `asksReturns`, never a country literal; open periods keep today's figure.

Addendum after the box read (sit-grund, demo5 round bo1, 25 Dec shop day): the brief's "Q1 = GST 830 + W2" is FALSE in one part. The AU pack puts no W1/W2 on a BAS before 1 Oct 2026 (`returns.payg` start; toolset/demo5/reconcile.cjs expects null), so the closed Q1 owes A$830.00 and the A$1,500.00 withheld in Jul-Sep is owed in the ledger (2220) on no return. The total is as the brief's hand sum (830 + 1,500 + 1,616 = A$3,946.00); the parts are named as the books hold them. Whether that pack date is right is cb-country's.
