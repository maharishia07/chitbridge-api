# Critique before build: stockret-1224 (circles-1224 stock r8, closing stock after a customer return)

Written before any code (24 Dec 2026, base develop 7347ac2d0). Owner cb-operations, with cb-accounting (money path).

## (a) What the brief assumes, checked against the code
- "Live apply and replay are two logics": FALSE. Both call `inventory.apply` (live `lib/stock-store.js:168`, replay `lib/inventory.js:261` from `asAt` `lib/stock-store.js:540`). One function, two INPUT shapes.
- "`num(null)` answers 0": TRUE (`lib/inventory.js:24-27`, `Number(null) === 0`). A live return carries no `rate` key (undefined, read as missing); `post` stores it as SQL NULL (`lib/stock-store.js:178`); the stored row comes back as `rate: null` (`moveOf`, `:561`), read as 0. So `rate === null` (`lib/inventory.js:228`) is true live and false on replay.
- "Live 72.00, replay 67.50": TRUE by hand. 15 widgets at 4.50 = 67.50; the return of 1 adds 4.50 live (72.00) and 0.00 on replay.
- "Cost lookup order": there is none. A sale row stores no unit cost, so "the cost it left at" is not on record; the engine's rule is the average.
- The same reader has two more holes: a receipt with `rate: null` or `""` is accepted at cost 0 (OPS-97, open, `tests/inventory-null-rate.known-failing.cjs`), and a stored sale taken at or below zero replays at 0 instead of the kept average (`outRate`, `:34`).

## (b) Conflicts with standing rules
- One helper per primitive: `lib/stock-from-chit.js:42` already holds the correct reader (RAIL-146c), a second copy of `num`. Fix the engine's and point stock-from-chit at it.
- No second calculation is added. Nothing in the books, the period-end or the web changes.

## (c) A simpler way
Fix the one reader: a blank (null, undefined, `""`, spaces) is no number. No new valuation path, no schema change, no stored rate on returns.

## (d) Risks
- Money: closing stock rises to the stock balance's own figure wherever a return was replayed at 0. That is the correction.
- A stored receipt with a NULL rate would now be refused on replay and named (unreadable) instead of valued at 0. No door writes one (the chit path skips `no_cost`, supplies send 0); checked on the box before the proof.
- Costing rule named: weighted average (IAS 2 / Ind AS 2, the file header). A return re-enters at the balance's current average. "The cost it left at" differs only when a receipt at another price lands between the sale and the return; that is a G-MONEY decision, not built here.
- `lib/inventory.js` is not vendored to web or engines; api only, one PR.

## (e) Verdict
BUILD WITH CHANGES: fix the input reader (one place), not a second valuation function; close OPS-97 in the same change; make stock-from-chit use the engine's reader; stored test where live = replay = hand.
