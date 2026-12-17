# Critique errcode-bank-1217 (errcap run r5g, 17 Dec 2026)
(a) Brief assumes, checked on origin/develop b0988664b:
 1. sign-off answered 201 over a kept file with a different closing: TRUE, two causes. lib/bank-rec-signoff.js closingSourceOf returned at once when closing_typed was omitted
    (`if (typed == null) return`), and its lookup is `sha256 = <file_hash>` where every page sends the 16-char file_hash (web cap-bank-store.js:202; file_sha256 is read by the api but sent by no page).
 2. STATEMENT_NOT_FOUND raised 404 (bank-statement-undo.js:37) answers 422: TRUE, books-contract.js refusalOf reaches the general `e.refused` rule (refusedAs = 422).
 3. re-open of a missing sign-off raises BOOKS_NOT_FOUND, answers NOT_FOUND: TRUE but BY DESIGN. refusalOf maps every BOOKS_NOT_FOUND (34 raise sites) to the one public NOT_FOUND 404 so an unknown id and another shop's id read alike (routes/books.js:99 table).
    The route already declares 404 inline. BOOKS_NOT_FOUND is an internal code, never on the wire: NO answer change; the register row should say so (cb-api).
(b) Conflicts: none with DECISIONS. One sign-off writer (closingSourceOf) and one mapper (refusalOf) are the only places touched; no second calculation.
(c) Simpler: finding 1 could wait for a web change to send file_sha256; refused, a month signed over a different closing is a money P1 and older cached pages keep sending the short hash.
    Short hash = the START of the kept sha256, this account only, accepted only when it names ONE file.
(d) Risks: a page that sent closing_typed:false today never got the check either; sign-offs that now meet a differing kept closing are refused 409 in words (the right answer). closing_typed true stays the owner's own figure.
    Route answers change: POST /api/books/bank/statements (the 409 becomes reachable), POST /api/books/entries and /events (404 declared, STATEMENT_NOT_FOUND 422 -> 404). Needs cb-api re-sign. No migration.
(e) VERDICT: BUILD WITH CHANGES: findings 1 and 2 fixed; finding 3 is a false alarm (no change).
