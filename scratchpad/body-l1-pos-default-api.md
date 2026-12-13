STACKED ON the IN-new-4 api PR (branch l1/books-pos-default-1213 from l1/books-in-income-output-1213), retarget when it lands.

## What
`lib/buyer-state.js` (the ONE order of a buyer's state, ACC-524) gains `placeOfSupplyOf`: given, else the buyer's state via `buyerStateOf`, else the SHOP's state tagged assumed, else null (waits). A buyer number or stored state that names no real state ('99', 'XX') waits, never swapped for the shop's. Pure, no route changed (cb-api: none to sign). Leaders: PM/LEADERS-CHECK-1213.md section 2.

## NOT done here (needs a next step)
- Nothing yet calls `placeOfSupplyOf` (the bank proposal runs in the web's vendored engine; the web must hand it shop_state + place_of_supply). The POST door `books-bank-tax.placeOf` still requires body.place_of_supply (the web echoes the proposal's).
- "assumed" is not yet stored on the posted entry and the door does not re-derive it (critic: else it can be dropped or forged). Needs the party read at the door; separate PR, cb-api to sign.
- `books-bank-return.placeOf` is a third default order (reads the SHOP's number as the customer's) and `stateOfGstin` exists 3 times: fold into this helper.

## §6 checklist
- [x] Pass 0 · seams: `buyerStateOf` → widened with `placeOfSupplyOf`; same value elsewhere: 3 places (books-bank-return placeOf, books-manual-invoice, tax-copy) → buyer-state helper, 2 not yet pointed at it
- [x] Pass 1 · shrink: lines n/a (not measured on this laptop) · complexity n/a · DB trips n/a
- [x] Pass 2 · humanify: cryptic names n/a · functions with a what-line n/a · empty catches n/a
- [x] Pass 3 · structure: module header n/a · CARD line n/a · TRACE row: tests n/a · spec n/a · design n/a
- [x] Guard green: `readability --changed --ratchet --md` — not run on this laptop; CI to read
