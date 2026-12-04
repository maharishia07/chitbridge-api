<!-- Owner: cb-finance (builder's pre-build design, money path) · 2026-12-04 · against origin/develop f97b4a5f6 (api) / 493a73965 (web) · queue item PG-1 (PM/area-queue-night-1203.md) -->
# Design · PG-1 — GET /api/books/dues answers a bounded page; every total stays the server's

## a · The finding, checked on develop
- `routes/books.js` GET /dues: `lib/books-dues.js read()` builds EVERY party row (netted, aged, sorted biggest first) and the route answers `parties: out` whole. No `limit`/`after` is read. `total_minor`, `needs`, `aged_totals`, `follow_up_total` and `payables` are ALREADY computed in the route from the whole `out` (`MoneyOps.sumMinor`, `Dues.pageExtras`) — one reader, server side.
- Web callers (grep `api('booksDues'` on origin/develop): accounts-bills.js:116, cap-books.js:518 (`booksDuesLoad`, the party map every chip reads), :3095, :5848 (Dues list), cap-finance.js:63 (Collections), cap-finance-pay.js:65 (Payables), cap-mis-pictures.js:193 (aged_totals only).
- Client-side money sums over dues rows (browser-sum baseline): `cap-finance.js` group head `rows.reduce(... balance_minor)` and `cap-finance-pay.js` group head `rows.reduce(... payable.total_minor)`. These are the only two; every other caller reads `total_minor` / `aged_totals` / `payables.total_minor` / `follow_up_total` from the server.

## b · Design
**Api (one reader).** `Dues.read` still builds the full set and every total over the FULL set (unchanged, to the cent). Only AFTER the totals, the route cuts `parties` to a page:
- query `limit` (1–200, `bounds.limit()`, default 100 via `page-limit.firstPageOf(query, 100, 200)`) and `after` (an opaque cursor = the row offset as a decimal string; anything else = 400 `BOOKS_BAD_REQUEST`). No page asked = ONE page of 100, never every row.
- the sort gains a tie-break on `party_id` so a cursor means the same rows on every page (today ties keep DB order).
- answer adds `total` (parties in the whole set), `limit`, `next` (cursor or null), `more`; `capped`/`cap_note` when the set is longer than the page, as `pageOut` says it. Everything else in the answer is byte-for-byte what it was.
- **group figures** (new, one place, `Dues.groupTotals`): for the two finance views the server also answers `groups: { <key>: { count, balance_minor } }` over the whole set, using the SAME row halves as `agedTotals` (a `both` party counts on each side with that side's own figure): Collections (`finance=1`, customer half kept while `balance>0 || disputed>0`; key `over` when `over_limit`, else `coll`) and Payables (`finance=1&side=supplier`, rows with bills or held; key = `payable.group`, figure = `payable.total_minor`). Summed with `MoneyOps.sumMinor`. These replace the two browser reduces.

**Web (follows `next`, reads totals).**
- ONE helper `bkDuesRead(query)` (cap-books.js, beside `booksDuesLoad`) = `CBPageMore.readAllPages(next => api('booksDues', {query: {...query, after: next}}), 'parties')`. readAllPages resolves to the FIRST answer (its totals, aged_totals, needs, payables, groups are the whole set's) with every page's parties joined. Every `api('booksDues'` call goes through it; the page size is the api's default (the helper sends no hand-coded `limit`; web #1018 makes readAllPages own the size once it lands).
- Why callers read ALL pages: the Dues list, Collections and Payables group, search, sort and tick across the whole set, and `BK.dues` is the party map every chip looks up by id — a partial map is a wrong chip. The pages are for the wire, not for the screen. (Scroll-paging the three lists is a later step; the totals no longer depend on it.)
- Group heads read `reply.groups[key]` (kept in FIN.groups / FP.groups). While a search narrows the rows, the head shows the visible count only ("3 of 12 owe you"), never a money figure the browser computed. No reduce over `_minor` remains in these files; the two baseline lines are removed (baseline only shrinks).
- cap-mis-pictures reads only `aged_totals`: it asks `limit=1` (one row) so the picture costs one small page; accounts-bills keeps `owed.total_minor` and uses the joined rows for the list.

## c · Reuse (Pass 0)
`firstPageOf` (lib/page-limit), `bounds.limit()` (contract), `CBPageMore.readAllPages`, `MoneyOps.sumMinor`, `agedTotals`' half extraction (widened into a shared `halfOf` inside books-dues.js, not copied). No new endpoint, no new money calculation: `groupTotals` is the browser's two reduces moved to the one reader.

## d · Risks (what the critic should press)
1. Cursor over a moving set: pages are read at different moments; a payment between page 1 and 2 can shift one row across the boundary (a row seen twice or missed). The whole-set totals are from page 1's moment and exact; the joined rows can differ from them by that one race. Mitigation: `readAllPages` callers de-duplicate by `party_id` (`newRowsOf` shape) and the screens already refresh on write. Accept, state.
2. `readAllPages` cap (200 pages × 100) = 20 000 parties; the auditor's ~150 shops are far below.
3. `groups` for Collections must equal what the browser grouped: tested by building the same rows both ways (hand-computed seed).
4. Contract: `GET /dues` query gains `limit`, `after`; answer gains `total · limit · next · more · groups`. web-api.json is master (`--write`), fixture a byte copy; round-trips unchanged (no query added).
5. Other readers of `Dues.read` (CRM party list, Home, till) call the lib, not the route: unaffected.

## e · Tests, both directions
- paged list complete: seed more parties than one page; read with `limit=2` following `next`: the union is every party exactly once, in the unpaged order; `total` = party count; last page `next: null`.
- totals unchanged to the cent: `total_minor`, `aged_totals`, `needs`, `follow_up_total`, `payables.total_minor` of page 1 (`limit=2`) equal those of a `limit=200` read AND equal the hand-computed seed figures; `groups` sum back to the hand-computed side totals.
- no page asked: ONE page (≤ 100), `next` present when more exist; `limit=201` is 422/400, `after=abc` is 400.
- guards: api — source guard that the handler reads `firstPageOf` and never answers `parties: out`; web — every `api('booksDues'` goes through `bkDuesRead`, and no `reduce`/`+=` over `_minor` in the dues callers (browser-sum ratchet lowered).
- morning step (no SIT box tonight): hand-computed proof on SIT read-only — page through a shop with > 100 parties and compare to the books' control accounts (queue file).

## f · cb-critic verdict: CHANGE (goldfish, 4 Dec) — folded in
1. Cursor stability: offset cursor kept (simple), sort made total (|balance|, party_id). `bkDuesRead` CHECKS the joined set against the first answer: row count = `total`, no duplicate party_id, rows' balance_minor sum = `total_minor` (two carried totals compared, never a recompute shown); on mismatch ONE re-read from page 1, a second mismatch refuses ("not ready"), never a silent partial.
2. Reading all pages = N full builds: said plainly. The helper asks `limit=200` (the api max) so a typical shop is ONE call; memoising the built set is a later cb-speed step. Round-trip budget row to cb-speed.
3. `groups`: an empty group is `{count:0,total_minor:0}`, never a missing key; passes through `forReader` (null when the answer is cost-hidden); the test seeds a disputed party at 0 balance, a negative balance, a `both` party, an over-limit party and an empty group.
4. Search narrowing the rows: head shows the count while a search is on, the server money figure when it is off. A removed feature (money of the SEARCHED rows) — flagged for Athi.
5. `asOf` of page 1 is sent on every later page; `after` must be a non-negative integer (400 BOOKS_BAD_REQUEST); `limit` past 200 is the contract's refusal (bounds.limit()). The page cut happens AFTER `forReader` on the whole answer: the blind decision (total_minor hidden) is made over the whole set, never per page (found while reading lib/dues-view.js blindDuesAnswer).
6. Landing order: api first (additive `limit`/`after`/`groups`), web follows; the web branch restacks on #1018.
