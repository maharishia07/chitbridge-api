# Critique before build · offertill-1224 · CTR-173 (a category offer never reaches the till bill)

VERDICT: BUILD WITH CHANGES (twin PRs, not one web PR: the till master is in the api; the parent walk is cut to a follow-up).

(a) What the brief assumes, checked against the code
- "lineCategoriesOf sends category NAMES, the offer stores IDS": TRUE, and worse on the bill. tools/tally-connector/till.html:18393 reads
  `d.category || c.category`. The shelf callers (offersFor, offerState, the trial in offerExample) pass the NAME; the cart row (addItem)
  carries `item_data = taxInputOf(i)`, which has `categories: [ids]` and no `category`, so the bill sends NOTHING.
- "the fix is one web PR": FALSE. web public/till.html is the vendored copy of api tools/tally-connector/till.html (scripts/vendor-till.cjs);
  a web-only edit turns api till-vendor red (ledger 24 Oct, 5 Nov). Twin PRs, same branch name; the api lands first, then the web pin bump (tools/vendor-pin.cjs) and web in the same tick.
- "the engine takes 11.00 off given ids": TRUE on the seat's own snapshot (sit-au d5h10-cat: Olive oil 22.00 x 5, "Pantry week 10% off",
  applies_to.category_ids = [Pantry id], price includes GST 10%).
- "other callers have the same pattern": checked, FALSE. lib/offers-live.js:106 (online orders) sends `d.categories` ids through
  CBOffers.lineCategories; routes/offers.js engineLines and lib/services.js normLine (quotes, explain) send `categories` ids; web cart.js:523
  and 4071, app.html:8988 and 18358, shop.html:658 (shop window) send ids. Only the till sent names.

(b) Conflicts: none. CBOffers.lineCategories (engines #131, adopted v1.110.11) is THE reader; the till calls it. No engines change (rule 12).

(c) Simpler way: no new field. lineCategoriesOf reads the ids the row already carries; the three shelf callers describe a product through
the builder addItem uses (one small helper, shelfRowOf). CUT: the PARENT walk (an offer on a parent category reaching a child). A category's
parent lives in definition_version.rules, so carrying it means a join in the shared reader lib/categories.listCategories, and the server
order path has no walk either: one follow-up for both surfaces, not this P1.

(d) Risks
- Money: bills get cheaper where a live category offer was silently skipped. That is the offer's stated term; hand figures in the PR.
- A legacy NAME-scoped offer (applies_to.category) showed a shelf chip but never came off a bill; now neither (as the server order path).
- A till beside an old cached engine (no CBOffers.lineCategories) falls back to the plain ids, which the old engine reads the same way.
- Twin landing: api, then the web pin bump and web in the same tick.
- Critic (branch review): the bill row did not carry the product's offer opt-out, the shelf row did; one item_data builder (rowDataOf) feeds all.
