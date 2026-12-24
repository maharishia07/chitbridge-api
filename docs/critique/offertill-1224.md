# Critique before build · offertill-1224 · CTR-173 (a category offer never reaches the till bill)

VERDICT: BUILD WITH CHANGES (twin PRs, not one web PR; the till master is in the api).

(a) What the brief assumes, checked against the code
- "till.html lineCategoriesOf sends category NAMES, the offer stores IDS": TRUE, and worse on the bill. tools/tally-connector/till.html:18393
  reads `d.category || c.category`. The shelf callers (offersFor 8514, offerState 15009, the trial 15045) pass the NAME; the cart row
  (addItem 17539) carries `item_data = taxInputOf(i)`, which has `categories: [ids]` and no `category`, so the bill sends NOTHING.
- "the fix is one web PR": FALSE. web public/till.html is the vendored copy; the master is api tools/tally-connector/till.html
  (scripts/vendor-till.cjs). A web-only edit turns api till-vendor red (ledger 24 Oct, 5 Nov). Twin PRs, same branch name, web lands first.
- "the engine takes 11.00 off given ids": TRUE on the seat's own snapshot (sit-au d5h10-cat: Olive oil 22.00 × 5, "Pantry week 10% off",
  applies_to.category_ids = [Pantry id], price includes GST 10%).
- "other callers have the same pattern": checked. Server order path lib/offers-live.js:106 sends `d.categories` (ids) through
  CBOffers.lineCategories; routes/offers.js engineLines and lib/services.js normLine send `categories` ids; web app cart (cart.js:523, 4071),
  app.html:8988/18358 and shop.html:658 send ids with ancestors. Only the till sent names. Nothing else to change for names.

(b) Conflicts with standing rules and constructs
- One reader: CBOffers.lineCategories (engines #131, already adopted, v1.110.11) is THE reader; the till must call it, never re-derive.
- No engines change needed (rule 12: this round does not own engines).
- A cached old engine without lineCategories must still bill: read it at call time, fall back to the plain ids.

(c) Simpler way
- No new function, no new field for the names fix: lineCategoriesOf reads the ids the row already carries and the three shelf callers
  describe a product through the same builder addItem uses (taxInputOf). Parent walk: category_master gains `parent` (one SQL column
  read, lib/categories.js), so an offer on a parent category reaches a child at the counter as it does on the product page.

(d) Risks
- Money: bills get cheaper where a live category offer was silently skipped. That is the offer's stated term; hand figures in the PR.
- A legacy NAME-scoped offer (applies_to.category) showed a shelf chip but never came off a bill; after this neither happens (same as
  the server order path, which sends ids only for own lines). Named in the PR.
- Old server, new till: `parent` absent, ids still match (no walk). New server, old till: extra key ignored.
- Twin landing: web first, api in the same tick.
