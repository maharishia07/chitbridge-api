# Critique · points-1224 · loyalty points redeemed = a discount (written before any code, 24 Dec 2026)

Decision: PM/ATHI-DECISIONS.md line 2196 (docs master 63805c613). Read at api develop 3362c50a3, engines develop a364f91 (v1.176.0), web develop cec22495b.

**(a) What the brief assumes, checked**
- "A bill part-paid in points never reaches the books": TRUE. The till pushes a tender `{ how: 'Points' }` (tools/tally-connector/till.html:19529 rwEncash); books-hooks modeOf (lib/books-hooks.js:129) knows no such word, so ownCounterBillVerdict parks it (lib/books-hooks.js:1211).
- "Reuse the existing discount line and the one GST engine": TRUE and enough. tax.determine already takes a per-line `discount` and taxes what remains (engines src/tax.js:193, 547-550); a discounted bill already posts sale = net (by_rate from the frozen invoice). The BOOKS need no new rule: once the bill carries the points as a discount and no Points tender, it posts.
- "Points value decided at the till / rewards capability": the worth is the rewards engine's (CBRewards.liability, till.html:19449 rwWorth); the till turns it into a tender on purpose (till.html:19404 "ENCASHING IS A TENDER, NOT A DISCOUNT", lib/points.js:32, catalogue pack truth "points are a tender"). The 24 Dec decision REVERSES that 9 Sep rule; those three texts must change with the code.
- "Paths: till, online shop, quote to invoice": only the till redeems (the one writer is POST /api/till/reward, routes/till.js:2568; no storefront or quote caller of reward-store.settle). Nothing to change on the other two; a guard test pins "one redeemer".
- "Earning on the part paid with points": after the change the server earns on the bill's own total (lib/reward-store.js:231 earnedFrom over counter-bill.basketOf), which is then net of points, so "no earning on points paid" holds by construction, with no setting. A switch would be a new key: not built (fixed, noted).

**(b) Conflicts**
- A bill-level amount must be spread over the lines before tax. The ONE spreader is the offers engine's allocateCart (engines src/offers.js:1429). A synthetic `amount_off` cart offer would reuse it but an exclusive offer on the same bill would silently block the redemption (compareOffers_, src/offers.js:1580) and offer windows, groups and scopes would gate it. So: widen evaluate() with a redemption input applied AFTER every offer through allocateCart. Engines change (offers.js), G-SELL catalogue owns it.
- The till master is G-SELL counter's file; G-MONEY advises on bill rules and may not decide till code (consult map). The till and engines part is built by the G-SELL builder in this lane; accounting owns the rule, the hand figures and the books proof.
- Whether a redemption lowers the taxable value is a tax rule per country. It is applied to every pack on Athi's decision; no statute is cited here. cb-country to confirm AU, IN, AE, NZ before outward use.
- Bills already saved with a Points tender keep a frozen invoice taxed on the gross. The books must not re-work their tax (a second calculation that disagrees with the paper the customer holds): they stay parked, with a sentence that says what to do.
- No server refusal of a Points tender yet: queued pre-change till bills would retry for ever (counter ledger, CTRY-77 lesson).

**(c) Simpler way**: teach modeOf the word "points" and post Dr Points. Refused by the decision ("never a payment method, no Points ledger") and it would leave GST on the gross.

**(d) Risks**: engines are serial and engines #281 is open (tag above the highest at landing; engines land locally) · web #1482 (offertill-1224) also re-vendors the till: land order matters · twin PRs api (master) + web (vendored copy) · day close, slip, customer display, draft and returns all read PARTS or 'Points' (grep every reader) · offline: redemption already needs the line, unchanged.

**(e) VERDICT: BUILD WITH CHANGES** · engines: redemption input on offers.evaluate, after offers, via allocateCart · till: rwEncash sets the redemption and re-prices, no Points tender; old readers of 'Points' stay for old bills · api books: no posting change, a test that pins sale = net and GST on net, and a truthful sentence with a code for old parked bills · no setting · titled [after-sunday].

Hand figure (through tax.determine, AU, inclusive): 22.00 with 5.00 of points → gross 22.00 · discount 5.00 · total 17.00 · taxable 15.45 · GST 1.55. Today (tender): total 22.00 · taxable 20.00 · GST 2.00, and the bill parks.
