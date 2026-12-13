Verdict (cb-critic, goldfish, api plan): CHANGE (small), all 8 points applied: the door only CHECKS (never splits), head names from one small table gated by the pack's state rule, one supply reader (`tax.supplyType`), refusals in words, the supply ASKED not defaulted, tests both ways. Twin of engines PR (branch l1/engines-income-tax-1213, v1.146.0 NOT TAGGED): needs engines v1.146.0 for the web half only; this door posts through the pinned engine's existing `other_income` output_tax path (posting.js:419-423), no pin bump.

## What
IN-new-4, API half. Before: `POST /api/books/events` kind `other_income` took ONE `output_tax_minor` and `outputHeadOf` refused every pack with several tax heads (India), so a taxed India income line from the Bank sheet could not carry its GST.
- `lib/books-bank-tax.js`: for a pack with several heads, `withBankOutputTax` goes to `ratedOutputTaxOf`: reads `output_tax_heads_minor` (`{cgst,sgst}` or `{igst}`, whole positive minor units) and `place_of_supply` (two-digit state code, checked against the profile's state table); the supply is `tax.supplyType(shop state, place_of_supply)` where the shop state is the first two digits of the shop's one tax number (`country-setup.shopTaxNumber`); heads must be exactly the pair/single the supply allows, CGST == SGST inside the state, sum EXACTLY `output_tax_minor`, tax within the net, shop registered (checked BEFORE the supply). `event.output_tax = { cgst, sgst } | { igst }`. One-head packs: byte-for-byte as before.
- Place of supply missing: ASKED (`needs: 'place_of_supply'`), never defaulted to inside the state (tax.js: unknown is a real answer; the bill door's fall-back to the shop's state is deliberately NOT copied). Shop number that names no state: refused in words pointing to Settings.
- Refused, never ignored: heads on a one-head pack, on `bank_sale`, without `output_tax_minor`, a cess head, unequal halves, the wrong heads for the supply.
- `lib/books-contract.js` EVENT_BODY and `lib/books-manual-bill-tax.js` OWN_TAX_KEYS know the new key; `docs/FIELDS.md` has its row.

## Hand cases (stored test tests/books-bank-in-income-output.test.cjs)
- IN 1,180.00 intra (shop 27, buyer 27): income 1,000.00 + CGST 90.00 + SGST 90.00, Dr bank 1,180.00
- inter (buyer 29): income 1,000.00 + IGST 180.00
- 1,001.00: intra tax 152.70 = 76.35 + 76.35, income 848.30; inter IGST 152.69, income 848.31 (each head rounded at its own rate: the engine's rule)
- AU 1,100.00 -> GST 100.00 unchanged; an odd total with equal halves cannot sum (refused).

## Limits, stated
- ONE shop tax number: a shop with GSTINs in several states is not told apart (no multi-GSTIN field found in the files read).
- The door is rate-blind (posts the figure sent, as the single-head door does); the web figure must come only from the engine's tax record.
- The state list is the profile's STATE_NAMES (cb-country to confirm); the place of supply is what the owner says (services to a registered recipient follow another rule; no statute cited, cb-country to confirm).

## Athi's decisions of 13 Dec 2026
1. A shop that may not claim input credit (composition or unregistered) charges NO output GST: this door refuses the tax figure for an unregistered or composition shop (existing `requireRegistered`), tested both ways.
2. A sales return takes the kind of the original sale and never asks again: not in this PR (engines salesReturn passes `sale_kind` only); follow-up for the refund-cap lane, needs api `saleOfParty` (#1808, not landed).

## Web half (laptop2, NOT built here)
`public/app/cap-bank-post.js` `outputTaxKeysOf` (other_income) sends `output_tax_heads_minor` (from the engine tax record's `heads`: `{cgst,sgst}` or `{igst}`, in minor units) and `place_of_supply` beside `output_tax_minor`; passes `supply` ('intra'|'inter') to the engine from the same shop state and place of supply (web and door must read the same state: a mismatch is refused, never posted); shows the holds `place_of_supply` (ask the state) and `sale_tax_kind` as holds, not "Ready to add"; IN money-in lines now ask the tax kind. Vendor engines v1.146.0 (`vendor-till.cjs`), then `engines-pins-agree`. Landing order: engines tag, this door, web.
cb-api: the door's input shape grows (two optional keys, new refusal sentences, an ask with `needs`): signature needed.

## §6 checklist
- [x] Pass 0 · seams: `supplyType` → reused `tax.supplyType`; `stateOfGstin`/`splitsByState` → reused; same value elsewhere: 2 places (engine record heads, this door) → the heads the engine gave, checked here not recomputed
- [x] Pass 1 · shrink: lines 20 → 90 · complexity 16 → 60 · DB trips n/a
- [x] Pass 2 · humanify: cryptic names 0 → 0 · functions with a what-line 0/0 → 3/3 · empty catches 0 → 0
- [x] Pass 3 · structure: module header 3/3 → 3/3 · CARD line 3/3 · TRACE row: tests 3/3 · spec n/a · design n/a
- [x] Guard green: `readability --changed --ratchet --md` — 0 failures · 0 warnings

Undo check by reasoning (tests not run here, CI first): without the door change every India case answers 422 "no single tax to collect" from `outputHeadOf`, so the posting cases (`intra`, `inter`, both 1,001.00 cases) fail on `status === 200`; removing the supply check makes the 'CGST + SGST for another state' and 'IGST inside the state' cases post (fail on `!r.body.ok`); removing the place-of-supply ask fails the `in-noplace` case; removing the keys refusal fails `au-heads` and the `bank_sale` case.

cb-api: SIGNED (re-sign by note, commit 585a70288; hashes unmoved). docs/api-register.json not regenerated on the laptop (no node_modules): CI or a box runs node tools/api-register.cjs --write. Non-blocking: a few refusal sentences name keys (output_tax_heads_minor) and "minor units", as input_tax_minor already does; cb-ux-locale may soften.
