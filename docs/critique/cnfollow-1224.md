# Critique · cnfollow-1224 (the named follow-ups of api #2087, 2026-12-24) · api, money path (invoice numbers, GSTR-1)
Written by the builder BEFORE any code; cb-critic gives the verdict on the final diff. Merge after Sunday 27 Dec.
(a) Assumptions checked against the code:
- "the keyed door assigns the next number without a look-up": TRUE (lib/books-invoice-number.js:33-36 takes nextSequence, writes numberOf, asks nobody).
- "skip numbers already used, same as the rail does": HALF TRUE. The rail's loop (lib/rail-invoice-number.js:52-65) asks duplicateIn, which reads chit_header only (:34-45). The number a shop TYPED on a keyed
  invoice lives in party_item.ref (lib/books-manual-invoice.js:143 → the bill item; GSTR-1 reads it at lib/offrail-itc.js:116). The rail's look-up never sees it, so copying the rail's loop alone would not close the limit.
  The keyed door needs BOTH readers: a new one of the books' own bills (party_item, receivable side) and the rail's duplicateIn (a number typed on a rail invoice).
- "the unit test stubs numberOf so it never throws": TRUE (tests/books-invoice-number.test.cjs:39).
- "books-store.js:210 give-back is a silent no-op when another number was taken in between": TRUE (one UPDATE with next_no = number + 1; nothing says whether it matched).
- typo "2026,PM/" at tests/in-typed-sales-gstr1.realstack.cjs:23: TRUE.
(b) Conflicts with rules and constructs:
- lib/rail-invoice-number.js is cb-rail's file: NOT edited. Its exported duplicateIn is CALLED (a read). The mirror hole (a number the RAIL assigns can equal one typed on a keyed invoice, because
  duplicateIn does not read party_item) is the rail's to decide: handed to cb-rail, not fixed here.
- One tries constant: price-note.ASSIGN_TRIES (the series' home) is exported and read by the keyed door; the rail keeps its private 5 until cb-rail reads the shared one (same hand-off).
- lib/books-store.js holds SQL and nothing else, and its size row may not grow past 2158: the give-back answers whether the counter moved; the ONE log line is written by its one caller (price-note.giveBackNumber).
- A refusal when no number is free needs its own code row (docs/ERROR-CODES.md, cb-api's register; a code raised from a books route must carry a fix): INVOICE_NUMBER_NONE_FREE, 422 (the status lib/books-contract.js refusedAs gives every coded refusal of the ledger).
(c) Simpler ways considered: a unique index on the bill number (a migration and prod SQL; typed duplicates are allowed today, named limit b: refused). One SQL "jump to the next free number" (would parse each country's
  number format in SQL: a second definition of docnumber.compose: refused). The loop with two look-ups is the smallest change that reuses the series, the lock and the give-back.
(d) Risks: a number being TYPED at the same moment another is ASSIGNED is not serialised (the typed door takes no series lock): it stays inside named limit (b), a typed number is not duplicate-checked.
  The look-up is one more read per try on POST /api/books/events, only for an India invoice with no typed number (party_item by entity, receivable bills). nextSequence commits on its own connection (as before),
  so a give-back can still lose to a later take: that gap is now SAID in a log line, not prevented (no behaviour change, as briefed). A number passed over because a document carries it is no gap.
(e) VERDICT (builder's, before code): BUILD WITH CHANGES: the party_item reader beside the rail's; the log line in price-note, not in the store; the rail's side handed over, not edited.
