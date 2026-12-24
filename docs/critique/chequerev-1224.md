# Critique before build: chequerev-1224 (demo5 finding 2, P1; finding 7, P2) · 24 Dec 2026 · cb-finance with cb-accounting

(a) What the brief assumes, checked against the code
- "Collections/dues read an allocation table or an invoice status": FALSE. There is no status on the invoice. Dues sum `party_item` (lib/books-dues.js, engine CBReceivables.outstanding); "How we are doing" and the Finance card read the debtors control account (lib/books-dues.js controlTotals). Two stores, tied by controlOf, a difference shown (docs/one-figure/dues-control.json, RC10).
- "A receipt reversal doesn't reopen the bill": TRUE only for a CLEARED CHEQUE. lib/books.js writeReversalItems undoes the documents of `orig.items` (party_item WHERE entry_id = the entry, lib/books-store.js entry). A cash or bank receipt's rows carry the entry; a cheque's money row is written by writeChequeStep BEFORE its journal with `{ payment_id, by }` and no entry_id, and the journal is written with withItems = false. So `orig.items` is empty, reverseItems is never called, only the 'bounced' status row is written (lib/books-cheque-return.js returnedRows).
- "The reversal must undo the allocation through the existing writer": TRUE, and the engine already says how (engines src/receivables.js itemsOfCheque note: a cleared cheque that comes back is reverseItems(items, ref, on)).
- tests/bb-p1-1-cheque-return-loan.test.cjs proved the journal mirror and the bounced row, never the party balance: the gap this lane's test closes.
- "Cheque register empty": the list shows cheques in hand unless `?all=1` (routes/books.js GET /cheques). To be confirmed on the box: script cause, not product.

(b) Conflicts with decided rules: none. One reversal writer stays (writeReversal); no second calculation; the engine is not changed (engines are serial, not this lane's). Finding 7 (status door cleared to bounced, events door cheque_dishonoured) is the DECIDED order (ledger 2 Dec, FIN-146; BB-P1-1: the returned cheque rides the reverse door). Not reopened here.

(c) Simpler way: stamp entry_id on the cheque's money row at clearing. Rejected: cheques already cleared (every live book) would still not reverse. Reading the document from the entry's source_ref fixes old and new rows in one place.

(d) Risks: a second undo (the engine skips rows already reversed, the route answers 409 ALREADY_REVERSED); the cheque module's one extra payment read on a non-cheque reversal is avoided (rows already stamped stop the read); basclose-1224 touches books-credit-waits / books-store, not the reversal writer; the widened ask (one reader of "owed" on every screen) crosses G-REPORTS and G-PARTIES files: listed first, collapsed only inside G-MONEY, the rest named for the coordinator.

(e) VERDICT: BUILD WITH CHANGES: fix the writer (lib/books-cheque-return.documentsOf, one call in writeReversalItems); finding 7 named, not built; the reader list reported with file:line before any collapse.
