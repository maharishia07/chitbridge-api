# Critique · payapprove-1224 (FW24-W01, P1) · written before any code · cb-people with cb-accounting

**(a) What the brief assumes, checked against origin/develop 62c437a0f**
- "`event:'pay_run'` posts, `kind:'pay_run'` is held": TRUE. `lib/books-action-personal.js:17` isPersonal tests only `body.kind === 'pay_run'`; the writer reads the kind through `lib/books-manual.js:365` kindOf (inner `event.kind`, inner `event.type`, a string `event`, then `kind`, trimmed). Four spellings post, one is held.
- "/events/batch skips the pay-run switch": TRUE. `routes/books-events-batch.js:30` asks `bindsRequest` (the every-entry switch only); `heldHere` (`lib/books-approval.js:42`) is never asked for a batch.
- "any other path that can post a pay run": checked. The event writer (`books-manual.post`) is called from three places only: `routes/books.js:1616` (heldGate), `routes/people.js:189` (heldGate, body built by the server with `kind`), `lib/books-events-batch.js:44` (the batch). Recurring templates are owner-only (`routes/books.js:2299-2342`); the queue's accept is the owner's. A typed journal (POST /entries) has no kind and is not a pay run by this rule: said, not changed.

**(b) Conflicts with existing constructs**
- The gate exists (`heldHere`, PPL-59). The defect is a SECOND reader of the kind. Fix = isPersonal reads the writer's own reader; no second check, no new flag, no migration.
- Widening isPersonal also widens PPL-68 (owner-only read, keyed hash, retain_until, redaction) to the same bodies: intended, the same people data. b936 keys on `retain_until` and a top-level `period_to`, and its stub keeps `kind`, so a held pay run is stored in the one spelling (`kind`, fields flat).
- `lib/books-approval.js`, `lib/books-events-batch.js`, `lib/books-manual.js` are cb-accounting's files (money): this lane is the joint one the coordinator opened.

**(c) Simpler way**: none smaller than "one reader". A check inside the writer was considered and dropped: the writer has no seat, and the owner's accept posts through it.

**(d) Risks**
- A batch holding a pay run from the Bookkeeper seat now answers 409 BOOKS_BATCH_HELD (whole batch, as the every-entry switch does). The web does not branch on that code today (grep: none in public/): for cb-finance/web to word.
- Source-pinned tests read `lib/books-manual.js` and the predicate text in `lib/books-approval.js` (ppl59): kept green or updated in the same commit.
- No engines change, no SQL, no new dependency, no new route (round-trip budget unchanged: the batch already made the one flag read for the seat).

**(e) VERDICT: BUILD WITH CHANGES** · (1) the kind reader moves to one small module both the writer and the predicate read; (2) the batch asks the same predicate over its rows; (3) a held pay run is stored in the `kind` spelling; (4) a guard lists every caller of the event writer with its gate and fails on a new one.
