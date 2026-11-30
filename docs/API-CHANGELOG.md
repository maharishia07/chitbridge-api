# API changelog

One line per deprecation (API-STANDARD S13, S28): date, route, replacement, sunset.

| Date | Route | Change | Replacement | Sunset |
| --- | --- | --- | --- | --- |
| 2026-11-20 | GET /api/books-grants/practice | answer key `band.bas_due_30` deprecated, still sent with the same value (marked `deprecated` in the output shape) | `band.return_due_30` | 2027-02-18 (90 days) |
| 2026-11-27 | GET /api/crm/parties | page default and ceiling 5000 → 500 rows, answer adds `next` (next page number, null on the last); callers that read the whole list must follow `next` | `?page=` and `next` | n/a (limit clamps, never 422) |
| 2026-11-29 | GET /api/books/cashflow · the `cash` block of GET /api/books/overview | `opening_minor`, `drawer_minor`, `bank_minor` now mean cash + bank only: card and UPI settlement balances moved out into new `in_transit[]` (with `in_transit_minor`, `headline_includes`, `headline_minor`); key names and types unchanged, nothing deprecated | `in_transit`, `headline_minor` | n/a |
| 2026-11-30 | GET /api/folders/:id/chits · GET /api/folders | additive: `counts.waiting` (received bills the books do not hold yet, counted apart from open and closed) and on each `bill`: `owed_minor`, `of_minor`, `part_paid`, `bill_date`, `party_id`, `party_uncovered_minor`, `waiting_to_post` (null or false when the books are off); a bill is open when the books owe it. The folder door `count` of a Bills folder now means the bills the books owe (meaning, not shape) | n/a | n/a |
| 2026-11-30 | GET /api/books/overview | new optional key `year_split {at, partial, before, after}` on a `week` across the financial-year start (was 422 BOOKS_REFUSED); `income`/`expenses`/`profit` may carry `change_why` when `change_bp` is null because the books began inside the period or its comparison; additive | n/a | n/a |
||||||| parent of 01c0a38d9 (GET /api/books/may: one predicate per action, read by the gate and by the screen (REQ-ACTION-GRANT, 21 actions of four screens, 2026-11-30, L))
| 2026-11-30 | GET /api/books/may (new) | one read of what a seat may do on assets, accruals, who can see my books and BAS (`may: { "VERB /path": { ok, why, show, depends? } }`); added beside the existing `may` blocks, which are NOT yet deprecated: the bank reply `may { write, post }`, compare `may.load` and `lib/owner.js mayAnswer` move to `{ ok, why, show }` in a follow-up with `x-deprecated` and a sunset (cb-api sign-off 7269923200 item 5, 2027-01-31 proposed) | n/a | n/a (new route) |
