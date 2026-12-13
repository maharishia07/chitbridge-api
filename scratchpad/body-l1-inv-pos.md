STACKED ON the l1-pos-default PR (branch l1/books-pos-default-1213), retarget when it lands. LANDING ORDER: IN-new-4 api (base) → l1-pos-default → this PR.

# Keyed sales invoice and bank income: the place of supply is assumed, not refused, and the books keep that it was assumed (2026-12-13, size M)

critic verdict: BUILD WITH CHANGES (docs/critique/L1-INV-POS.md, amended after cb-critic CHANGE). Owner: accounting. cb-api sign-off: see the line at the end of this body (docs/api-signoffs.json). It covers: the answer of POST /events and POST /preview grows `place_of_supply`, and the 422 path changes.

## This REVERSES a decided refusal
The 11 Dec ACC-524 rule (api #1802, merged) refused a keyed invoice to a customer with no state (422 PARTY_STATE_MISSING). Athi decided on 13 Dec 2026 (ATHI-DECISIONS 232bb5a69; leaders: Zoho Books India and Tally default, never block, PM/LEADERS-CHECK-1213.md §2) that such a customer gets the SHOP's state, so CGST + SGST, tagged `assumed` and editable. The ACC-524 tests that expected the 422 are REWRITTEN (tests/books-manual-invoice-igst.test.cjs), not deleted. The 422 stays only for a state that names no real state, and for a registered shop whose own number names none.

## What changed
- lib/books-manual-invoice.js: `buyerOf` calls `buyer-state.placeOfSupplyOf` (sent state, else buyer's, else the shop's assumed). New `placeOfBuyer` and `listedOf` keep it small. A shop with NO tax number is unregistered and charges no output tax: no place arises, it does not wait, no tag is written (decision 1).
- lib/books-bank-tax.js: the bank `other_income` door (IN) no longer asks "which state"; `supplyOf` goes through the same `placeOfSupplyOf` (a bank line has no customer: sent state, else the shop's, assumed). A sent place that is no state is refused in words, never swapped for the shop's.
- lib/buyer-state.js: `shopStateOf(number)` is the one reading of the shop's state (both doors); `givenPlaceOf` reads the body (a code, or `{state,source,assumed}`: ONLY `state` is read, source and assumed from the client are never trusted); a NAMED place that is no state now waits (null) instead of falling through.
- lib/place-of-supply-tag.js (new, justified): stores the tag as ONE books_change_log row (table journal_entry, field place_of_supply, new `{v:1,state,source,assumed}`), written by lib/books.js writeJournal with the POSTING handle, in the entry's own transaction (a rolled-back post leaves no tag). No new column, NO MIGRATION. `tagsOf` is the reader for the web.
- The answer: `place_of_supply` on POST /events (fresh post; a replay answers the first entry and its stored tag stays, a point-in-time fact) and POST /preview.

## FIELDS.md row text (also in docs/FIELDS.md)
`place_of_supply` (body + answer of POST /events and POST /preview, `sale_invoice` and bank `other_income`, state-split packs): body = a code or `{state,source,assumed}` (only `state` read); answer and stored tag = `{state, source: given|customer|shop, assumed: bool}`, `assumed: true` exactly when the place is the shop's state because nothing else was known. Absent for a border pack and an unregistered shop. Derived, never trusted from the client; stored in books_change_log.

## §6 checklist
- [x] Pass 0 · seams: `placeOfSupply` `buyerOf` `shopState` → widened `buyer-state.placeOfSupplyOf` (+ shopStateOf, givenPlaceOf), one place and one shop-state reader for both money-in doors; `logChange` → reused for the tag (no new table); same value elsewhere: 4 places → buyer-state.placeOfSupplyOf (2 routed here; books-bank-return.js:125 and books-manual-bill-tax.js:87 named below)
- [x] Pass 1 · shrink: lines 202 → 240 · complexity 79 → 109 · DB trips n/a (one change-log insert per tagged entry, in the existing transaction; no per-row read)
- [x] Pass 2 · humanify: cryptic names 99 → 97 · functions with a what-line 7/7 → 6/6 · empty catches 0 → 0
- [x] Pass 3 · structure: module header 6/7 → 7/7 · CARD line 7/7 · TRACE row: tests 7/7 (trace.json not regenerated; the guard builds it fresh) · spec n/a · design n/a
- [x] Guard green: `readability --changed --ratchet` — 0 failures · 0 warnings (touch rule met: lib/books.js 33 → 32 (writeItems lifted out of writeJournal unchanged, one cryptic name renamed); routes/books.js 112 → 111 (one cryptic name renamed))

## Tests (stored, both ways; written, NOT run on the laptop: CI runs them)
Hand cases, shop Tamil Nadu 33, Rs 1,180 inclusive at 18% (taxable 1,000.00, tax 180.00): (1) customer TN → CGST 90 + SGST 90, assumed false · (2) Karnataka 29 → IGST 180 · (5) NO state → shop's 33, CGST 90 + SGST 90, assumed true, 200 not 422 · (6) junk '99'/'XX' → 422 in words, never the shop's · (7) client sends assumed:false → stored true · (8) edited state 29 → source given, IGST · (9) unregistered shop → posts, no tax head, no tag · (10) state in words → resolves · (11) GSTIN of another state → number wins · (12) replay after the customer got a state → first tag stays · (13) Rs 1,001 sums to the bill · (14) AU unchanged · bank door: no place → shop's 27 assumed and stored; client `{assumed:false}` read for its state only (source given); a named junk place refused. Undo the swap → (5) is 422 → fails. Undo the re-derive → (7) stores false → fails. tests/place-of-supply-tag.test.cjs: unit of the writer and reader. A static check proves writeJournal hands the tag the posting handle.
Not done: the hand-computed SIT business run (no SIT box was booked); no local test run (hook); the rollback-leaves-no-tag case is proven by construction (same handle) plus the static check, not by a failing-post fixture (the in-memory ledger has no rollback).

## Named follow-ups (kept out so the PR stays M)
- lib/books-bank-return.js:125 (the refund door) still defaults a missing place to the shop's state UNTAGGED; #1808 and the refund cap edit it, so it moves after #1808 lands.
- lib/books-manual-bill-tax.js:87 (a supplier bill: the SHOP is the recipient, input side) is a different question; left.
- The books' "assumed" review filter, and the GST-return "N assumed" count before filing.
- The web must read the tag back (place-of-supply-tag.tagsOf) on GET invoice and entry.
- docs/api-register.json, SEAMS.md and the trace are NOT regenerated here (generated-guard); docs/contracts/web-api.json to be refreshed by `--write` by the coordinator if the contract test asks.

## cb-api sign-off
cb-api 2026-12-13 (commit 2ec0cb112, docs/api-signoffs.json): SIGNED, 13/13 machine columns. POST /api/books/events (hash f40abd8e → 98e536c0) and POST /api/books/preview (30d09540 → ba2f4a7f) re-signed; POST /api/books/setting (b0a8055a → 96a66f02) re-signed too (its hash moved only by the local rename `s` → `setting`, no behaviour change). The answer key `place_of_supply` is in both res.json allow-lists; neither route has an `out` schema, so web-api.json cannot fail on the optional key. Not in this PR (generated-docs step from an LF checkout, as usual): regenerated api-register.json / API-REGISTER.md. Web must stop expecting the 400 needs:place_of_supply ask and the 422 PARTY_STATE_MISSING for a customer with no state.
