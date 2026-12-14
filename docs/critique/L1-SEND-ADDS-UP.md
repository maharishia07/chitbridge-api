# L1-SEND-ADDS-UP — refuse AT SENDING a bill whose lines do not add up to its total (ITEM 10, stage 1: design and the count, no product code)

Decided 14 Dec 2026 17:52 (PM/ATHI-DECISIONS.md, evening list item 10, "follow the recommendation"; question text PM/EVENING-2026-12-14.md line 17: "today it is kept waiting and, with laptop1's change, named on To do"). Area: accounting wrote this; the send door (routes/chits.js) is cb-rail's, the till and its queue are cb-counter's, the route hash is cb-api's. Nothing below is built.

## 1. What is wrong today, in one sentence

A bill whose lines add to one figure and whose stated total (`invoice.ValDtls.TotInvVal`) says another is **accepted and sent**; only the sender's books (`carriedRoundOff`, books-hooks.js) and the buyer's books park it, in words, after the fact. The buyer holds a bill that cannot be posted.

## 2. The doors, and what each checks today

Three different totals exist and must not be mixed up: **(L)** the lines' total (what `byRateOf` adds up: AssAmt + heads + cess), **(S)** the invoice's stated total `ValDtls.TotInvVal`, **(H)** the chit header's `summary_json.money.total` / `total_value`. Today H against S is checked (`money-check.billTotalOf`, CTR-211 pair `total`); the engine's own bridge (gross to total, minor units) is read by `sendBridge` (`stopOf`, 409 MONEY_UNBALANCED `step`); the bridge's figures against the carried ValDtls are read by `pairMismatchOf` (CTR-211 pairs, CTR-214 heads, 409 MONEY_UNBALANCED `pair`). **Nobody compares L with S at send.** The bridge is the engine's own arithmetic, so it is self-consistent even when the carried `ItemList` was cut, edited or built by another client.

| Door | Path | What it checks today | L against S at the door? |
|---|---|---|---|
| Rail send, no invoice yet | POST /api/chits/send, scope `engine` (`sendMoney` asks the engine once) | engine bridge; header copied off the engine's answer | no, but L and S come from one engine call, so a gap cannot arise except by a fault. The check is an assertion here |
| Rail send carrying its invoice | same route, scope `carried` | `sendBridge`: bridge missing (BRIDGE_MISSING), pair (CTR-211), heads (CTR-214), step (409 + owner override); `incompleteInvoiceRefusal` (no total, 422 INVOICE_INCOMPLETE) | **no. This is the hole** |
| Counter bill, live (till online) | same route, `counterBill`, `business_json.till` + `bill_no` | all of the above, plus `checkCounterInvoice` (names a difference on the chit, `tax_check`, never refuses; refuses only TAX_NOT_CHARGEABLE) | no |
| Counter bill, offline replay | same route, bill struck 15 minutes to 30 days before it arrives (`cash-step.replayOf`, `billed_at`) | the same. Precedent: CASH_ROUNDING_STEP is **accepted and said** for a replay (`cash_step` on the chit and the answer) because the slip is printed. CTR-211/246 faults are refused even then and the till keeps the bill as a red stop-row (till.html `stoprow`, `_code`) | no |
| Credit / debit note | same route, purpose `credit_note` / `debit_note`; `credit-original.inherit`; `credit-cap` (against the original) | bridge, pairs; credit-cap compares the note's total with what is left of the original bill, never lines with total | no |
| Repeat supply | `lib/repeat-supply.js` run mints a purpose `invoice` body and sends it through the normal path (header: "normal series, normal posting") | scope `engine`: L and S from one engine call | assertion only. **Not yet read: what a run does when the send refuses** (stage 2 must read it; a run nobody watches must record "skipped, bill did not add up" and tell the seller, never retry silently) |
| Amendment / change order | `chit-proposal.priceMoney` calls `send-money.invoiceOfLines` (RAIL-106, one engine call); removed lines are left out by `pricedLines` | engine only | assertion only |
| Imports / move-in / ERP connector | `move-in-ledger` posts opening figures; `connectors.processErpDocument` takes `amount` only | no lines exist to compare | not applicable: a bill with a total and no lines is ACC-NOLINES-1's case at the books, not a send |
| Receipt, expense, ITC | `receiptBill`, `tax-copy.expenseItcInvoice`, `offrail-itc` (ValDtls only, `ItemList: []` on purpose) | not billing purposes | not applicable. The check runs only for the billing purposes (`ISSUED_PURPOSES` in chits-send-bill.js: invoice, credit_note, debit_note) and a captured sale, never a draft |

## 3. Where the one check belongs

**One reader, two callers, widened not copied.**

- New `lib/bill-adds-up.js` (CARD and FLOW header, unit test, class INFRA_LIBS in tests/engine-manifest.js, under 500 lines): `gapOf(invoice, currency, setting)` returns `null` (adds up) or one of `{ kind: 'no_lines' }`, `{ kind: 'line_no_amount', at, name }` (both straight from `books-no-lines.problemOf`, one definition) or `{ kind: 'gap', stated_minor, lines_minor, gap_minor, cap_minor }`.
- `carriedRoundOff` and its cap move out of books-hooks.js into it (the file is at its 2308-line ratchet; this shrinks it). The books call `gapOf` and keep their `wait` words; the send calls the same function. **The cap is the existing rounding rule and no new number:** `max(1 minor unit, ItemList length, ceil(half the pack's cash step))` (AU 5c gives 3 minor units; India and UAE have no step). It comes from `cash-step.ruleOf` / the books' pack reader, a dated pack value, never a literal in the send (law is never a switch).
- `byRateOf` is exported from books-hooks.js (or moved with it) so there is one sum of the lines. Stage 2 deletes the labelled mirror in tools/send-adds-up-count.cjs.
- The send calls it in `sendBridge` (routes/chits.js), **after** `pairMismatchOf` and before `stopOf`, only when `!is_draft` and the purpose is a billing one. A pair or bridge fault is named first (it is the engine's own fault and has a ticket); the adds-up gap is what remains.
- Compared: S against L only. H against S stays `billTotalOf`'s. The refusal never recomputes a total: it reads two carried figures.

## 4. Refusal, words, tolerance, and the till

**Code.** Its own code, not MONEY_UNBALANCED (CTR-246 precedent R6: the till's `step`/`pair` readers must not mistake it): 409 `BILL_NOT_ADDING_UP` with `{ kind, stated_minor, lines_minor, gap_minor, cap_minor, currency, words }`. New 409 code: cb-api signs the route hash and registers the code; cb-counter adds it to the till's stop-row test (till.html `_code === 'MONEY_UNBALANCED' || 'BRIDGE_MISSING'`) in the twin PR.

**No override.** A gap is not a round-off the owner may wave through: the buyer cannot post it (a third party is hurt). The owner override of MONEY_UNBALANCED `step` stays as it is. Industry check (search level, no legal opinion): QuickBooks and Xero compute the total from the lines and give no way to type a different one, so a bill with lines that disagree with its total is not a state those packages allow.

**Words (it names which total is off and by how much; money carries its currency, written by `cash-step.wordsOf`):**
- gap: "This bill says a total of A$1,180.00 but its lines add to A$1,100.00, so the stated total is A$80.00 too high. It was not sent. Check the items and the total, then send it again." (too low: "too low"). The stated total is the one named as off: the lines are what the engine taxed; the total is what a typist or an old build can change.
- no lines: `books-no-lines.wordsOf` with the way out changed for a bill not yet sent. The books say "Bill X has a total of ₹… but no lines, so nothing can be posted from it. Withdraw it and bill it again with its items, or record it by hand in the Day book." At the door "Withdraw it" is wrong (nothing was sent), so `wordsOf` gets `sent: false` and says "…but no lines, so it was not sent. Add its items and send it again." One sentence builder, two endings.
- a line with no AssAmt: "Bill X line 2 (Tea) carries no amount, so what the bill adds to is not known. It was not sent. Give the line its amount and send it again." A missing amount is asked for, never zero (decision 14 Dec 14:31).

**Offline till bill: accept, say, park, never lose.** A counter bill struck 15 minutes or more before it arrives was printed and handed over; refusing it at sync would take a real sale out of the books and the customer holds a slip. So: **accepted**, `business_json.adds_up_held = { kind, stated_minor, lines_minor, gap_minor, cap_minor }` written on the chit and `adds_up` on the answer (the CASH_ROUNDING_STEP precedent), one service ticket via `money-check` (the fault is in the till build, not the shop), and the books **park it waiting** with the words they already have (`carriedRoundOff` wait, or ACC-NOLINES-1) so it is named on To do and counted in neither sales nor tax until answered. Nothing is posted at a guessed figure. Differences to settle in stage 2: `cash-step.replayOf` stops at 30 days and treats an absent `billed_at` as live; a printed slip is a sale at any age, so the one `replayOf` is widened with an optional age cap (never a second copy). A live counter bill (struck within 15 minutes) is refused like a rail send and the cashier fixes it at the screen.

**Foreign money.** `heads:currency` already refuses a bill whose currency differs from the pack's; the gap is read in the minor units of the invoice's own currency (`toMinor`), so a JPY (0) or KWD (3) shop is not judged in cents.

## 5. The count before anybody is refused (read-only; the coordinator runs it)

`tools/send-adds-up-count.cjs` (this PR). One `BEGIN READ ONLY` transaction, `SELECT` only, no writes, no names. Run once per SIT box, with the box's admin role (chit_header is under forced row-level security):

`node tools/send-adds-up-count.cjs --db <admin postgres url of the SIT box> --country AU --days 90`

It reads every sent copy (`entity_id = sender_entity_id`) of purpose invoice, credit_note or debit_note that carries an invoice with a total, sent in the last 90 days, and prints: how many it checked; how many would have been refused; **by door** (`rail_send`, `counter_live`, `counter_offline_replay`, `note`, `repeat_supply`, by the markers the chit itself holds: `till` + `bill_no`, `billed_at` against `sent_at`, `repeat`); **by size of the gap** (1-10 minor units, 11-100, 101-1000, over 1000, only for a gap above the cap); the count of no-lines bills and of bills with a line holding no AssAmt; and up to 10 examples (chit id, door, currency, kind, stated and lines totals in minor units, gap, cap, line count). Add `--json` for a machine copy. It exits 2 with a message when `--db` or `--country` is missing. The `repeat_supply` marker (`business_json.repeat`) is the agreement chit's; whether a run's invoice carries it is unverified, so if a SIT box shows 0 there, repeat runs are inside `rail_send`.

**Decision it feeds:** if `counter_offline_replay` is the large share, the till build is the cause and the accept-and-park path matters most; if `rail_send` shows a few big gaps, refuse at once; if everything is under 10 minor units, the cap is wrong for that country and the pack's step must be read before anything is refused. The refusal is not switched on anywhere until this count has been seen.

**Interim mirror, said plainly:** the tool holds a labelled copy of the lines' sum and the cap (stage 1 writes no product code and `byRateOf` is not exported). It is the one second definition in this change and it is deleted in stage 2, when the tool calls `gapOf`. Until then it can drift from the books: on three examples per box, compare with the books' own wait words in the To do list.

## 6. Red cases (stage 2 writes them as tests; each must fail on today's code)

A new offline `// @guard` test for `lib/bill-adds-up.js` plus a real-Postgres test of the route (needs a dated row in tests/realstack-exempt.json) and a till-twin case.

1. Rail send carrying an invoice whose ItemList adds to 1,100.00 but whose TotInvVal is 1,180.00 (bridge and pairs consistent): 409 BILL_NOT_ADDING_UP, nothing stored, words name the stated total "too high" by 80.00 in the shop's currency.
2. Same with TotInvVal 1,020.00: "too low" by 80.00.
3. A gap of exactly the cap (AU: 3 minor units on a 1-line bill) is accepted, round-off posted by the books; one more minor unit is refused. India: cap is max(1, line count) minor units.
4. Cash-step country: a 5c-rounded cash bill (gap 2c) is accepted, not refused (the existing cash rounding is the tolerance).
5. A bill with a total and no ItemList: refused in ACC-NOLINES-1's sentence ("…so it was not sent"); a line with only UnitPrice (no AssAmt) among good lines: refused, the line named 1-based.
6. A free bill (every line AssAmt 0, total 0.00): accepted.
7. Offline replay (billed_at 2 hours before sent_at, and one 45 days before) with a gap above the cap: **accepted**, `adds_up_held` on the chit, `adds_up` on the answer, a ticket raised once (second send of the same bill raises none), and the books park it waiting with the gap words; it posts nothing until answered. The same bill struck 2 minutes ago: refused.
8. A credit note whose lines disagree with its total: refused in the note's words; a credit note within credit-cap and adding up: accepted.
9. A draft with a gap: accepted (not issued). An order or receipt with a gap: untouched.
10. A pair fault and a gap on one bill: the pair is named (CTR-211), not the gap.
11. A repeat-supply run that the check refuses: the agreement records the skipped run with the reason and tells the seller; it does not retry every night (stage 2 reads repeat-supply.js to place this).
12. JPY and KWD bills: gap measured in the invoice currency's own minor unit.
13. A removed line (`removed: true` on a change order) is in neither L nor S.

## 7. What other areas must do (stage 2)

- **cb-rail:** owns routes/chits.js `sendBridge` and the replay widening of `cash-step.replayOf` in the send path.
- **cb-counter:** till.html stop-row for `BILL_NOT_ADDING_UP` and the queue's behaviour for an accepted-with-`adds_up` answer; the till's own build must stop sending such a bill (the count shows how often it does). Twin PR and vendoring.
- **cb-api:** register the 409 code and new answer keys; sign the POST /api/chits/send route hash.
- **cb-country:** confirm that no pack states a different tolerance for a printed total than its cash-rounding step (this design adds none).
- **cb-qa:** the real-Postgres case list above.

## 8. Questions

None for Athi: the refusal is decided. Two choices the coordinator may overrule: (a) no owner override; (b) an offline replay is accepted and parked rather than refused (the alternative, refusing it and keeping it as a red till row, loses nothing but leaves a printed sale out of the books until someone acts).
