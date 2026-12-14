# L1-SKIP-NOT-OK: a skip is not a pass (14 Dec 2026, laptop1, list only, nothing below was changed)

Source of every row: `Grep` over `tests/` of `C:/dev/.wt/l1-skip-not-ok` (develop 170121f8b) for `skip(` and `console.log(... SKIP ...)`, then the line read. 166 files print the word SKIP somewhere (`Grep -c` of `console.(log|warn)([^)]*SKIP|\bskip\(['"]`). Nothing was run: no test runs on this laptop.

## What the fix changes (tests/lib/truth-harness.cjs, this PR)

| Before | After |
|---|---|
| a `kase` whose function called `skip(own id)` was printed `skip` AND then `ok`, and counted as a pass (the paged-rest TX-1 false green) | `kase` sees the skip and prints and counts only the skip |
| `finish()` closing line: `N skip` | `N skip (K-1 K-4!)`: the ids, a needed one ends in `!` |
| a skip never touched the exit code | a skip marked `{ needed: true }` is exit 1; a run in which EVERY case skipped is exit 1; any other skip stays exit 0 (as today); an empty run stays 0 |

Exit-code decision: no existing caller marks a skip `needed`, and no existing realstack file skips every case (acc-206 skips 4 beside many passes; books-evidence-s1 runs S1-h or S1-a..g beside its skips). CI and `toolset/sit-realstack.sh` (lines 107-112) judge ONLY the process exit code (`rc=0` is a pass; the junit says `skipped="0"` always), so the skip line itself is never read by a machine. Read from `Grep` and `Read`; not run.

## A. Cases of the truth harness (`skip()`), the family this fix reaches

| File | Case | What makes it skip | Figure believed, not proven |
|---|---|---|---|
| tests/acc-206-lifecycle-truth.realstack.cjs:168 | C12 | no repeat-agreement driver in the harness (always) | a repeat-supply bill's total equals the invoice, the books and the list |
| same :169 | C18 | needs a second installation (always) | a CTP chit's total is one figure |
| same :170 | C13 | CAT-243: storefront order total never reaches the engine (always) | the storefront total equals the invoice total |
| same :171 | CUR3 | no pack sells in a 3-decimal currency (always) | 3-decimal rounding of a bill |
| tests/books-evidence-s1.realstack.cjs:72 | S1-a..S1-g | migration b887 not applied on the database | every attach, view, download and role door of the evidence feature (7 rows) |
| same :75 | S1-h | migration b887 IS applied (the "before" row cannot run) | the 503 in words before the migration |
| tests/books-paged-rest.realstack.cjs (my TX-1, fixed in l1/books-paged-rest-1214 a74344a51) | TX-1 | the month held no tax rows | the tax ledger pages, output, itc, net and count (was ok on nothing) |

All of the above are printed as `skip` already when called outside `kase` (rows 1 to 6); only a skip INSIDE a `kase` was a false ok, and that was only TX-1 on this tree. No other `kase` body calls `skip()` (Grep `skip\(` in `*realstack*`: the 7 lines above and nothing else).

## B. Offline tests that print SKIP when the books engines are not on disk

Mechanism for the whole block: `H.load()` / `H.enginesSrc()` finds no engines directory (`X.src.dir` empty), the file prints `SKIP: <why>` and stops. Where it ends with `process.exit(1)` or `process.exitCode = 1` the run is RED (good). Where it ends with `return` or `process.exit(0)` the process exits 0 with `0 checks`, which CI and sit-realstack read as a PASS. I did not check whether CI always has the engines (it sets `CB_ENGINES_ABSENT_OK=1` and `CB_ENGINES_DIR` in `sit-realstack.sh:87`), so "believed" below means: believed from the run that had the engines, not from this file alone.

### B1. Skips GREEN (exit 0, "0 checks" counted as a pass): the figure is believed, not proven

Figure in each: the books posting verdict, the return line, or the ledger figure named by the file (see its header). Files:
acc-141-named-customer-credit (posting leg) · acc-198-tax-unknown · acc-200-cash-rounding · acc-215-half-step · acc-223-238-cancel · acc-230-expense-gst · acc-240-lock-trail · acc-263-credit-refund · acc-377-foreign-invoice (2 skips) · acc-new-1-box9 · acc-new-4-year-gate · acc-setoff-both-roles-1138 (books part) · acc413-named-credit-both-sides · acc414-dispute-ref · ad-f05-past-year-lock · ai-received-bill-locked-month (also skips when fix/af-1129 is not in the tree) · ai-usd-order-fx · ak-f02-seat-gates · ak-f03-reopen-hard-month · ao-bill-books · au-g10-inclusive · bb-p1-1-cheque-return-loan · books-auto-post · books-cash-waiting · books-close-country · books-credit-waits-wire (2 skips) · books-ledger-reads-gate · books-loans-lodged-reads · books-lodged-later · books-pages (books half) · books-paging-pg23 · books-past-years · books-period · books-post (engine-dependent checks) · books-rcm · books-reclass-rate · books-recurring · books-report-compare · books-returns · books-routes ("on" half) · books-suspense-read · books-tb-compare · books-tb-series · books-todo · books-voucher-series · books-year-country · books-year-reclose · books-year · books-yearclose-reopen · drift7-bas-claim-tie · fin58-upi-waiting · fx-rates (2 skips) · inbooks-1128 · jet-day-book-risk-keys · lock-wait-1129 · lv05-held-pay-out-and-todo · money01-1129 · move-in-country-gate · move-in-gl · move-in · nw-l-02-tax-ledger-journal · one-figure-return-reading · onep5-money-one-rule · ops-81-one-payable · p1-7-bas-basis · parallel-run · pathreds-1130 · period-control · practice-cash-receivables-1129 · practice-over60 · rail-173-assign · rail-173-mutation · rail-money-1121 · rail-service-bill-expense-1128 · rcm-post · rcm-return-1129 · tax-lock-f4 · tax-lock-nil-1128 · trend-reads-books · ts-settle · two-sided-books · ufo2-1130 · walkk-month-lock-running · walkr-1129 · walkt-1129 · walkw-1129 · ye-f03-last-year · year-depreciation-f3 · year-depreciation-nil-1128 · tests/support/books-manual-rig.cjs (returns null to every caller that uses it).

### B2. Skips RED (exit 1): honest, listed so nobody turns them green

acc-283-refund-gap · acc-336-close-reads-period · ageing-one-answer · auae-1129 · b3-bank-statements-cost-blind · books-backfill · books-bank-rail · books-cash-negative · books-cashflow-open-items · books-cashflow-parts · books-cashflow · books-collections · books-dues-core · books-fixes · books-mis-week-year-start · books-mis · books-needs · books-parties-check-1213 · books-payables · books-payment-replay-body · books-payments · books-reconcile · books-ref-guard-doors · books-todo-unposted · compare-cost-blind · dues-asof-docdate · dues-ledger-off-empty · dues-paging-1204 · dues-tb-control · dues-zero-party · fin-15-advance-key · fin-15b-buckets-balance · fin-77-parallel-payments · fin-books-doors-strict · fin-chit-books-agree · fin-ledger-guards · fin51-payment-safe-repeat · fin71-step-ticket · finance-followup · finance-one-due · idem3-payment-clear · lv15-cashflow-open-items · one-figure-cash-overdraft · one-figure-daybook-drcr-day · one-figure-daybook-sales-day · one-figure-dues · one-figure-payables-held · overdue-one-figure-identity · party-statement-one-assembler · pay-fix-void · pay-fix · rail-216-void-paid · rail-bill-due-date · walkac-pay-order · walkax-reads-and-zero.

### B3. A part skips, the rest prints ok (a green file with a missing half)

| File | What makes the part skip | Figure believed, not proven |
|---|---|---|
| tests/acc-330-billed-at-future.test.cjs:58, :85, :117 | no local Postgres (2 SQL parts) or no engines (classify part) | the future-dated bill posts on the shop's day: SQL window and classify verdict |
| tests/acc192-credit-note.test.cjs:134 | no books engines | the credit note's return entry and the balanced trial balance |
| tests/acc192-debit-note.test.cjs:314 | no books engines | the debit note's seller and buyer entries |
| tests/cat-54-money-truth.test.cjs:125, :145 | part C: no engines; and one row the paper contradicts is skipped with its reason | the AU 5c cash step on split tenders; cash 10.00 on 10.03 (posts -0.03 today) |
| tests/api-problem-till-price.test.cjs:180 | the day count floors from UTC midnight (CTR-195): counted in `skipped`, file passes | "expires today / tomorrow" wording |
| tests/web-api-contract.test.cjs:54 | the books half did not capture (`books.skipped`) | the web's books calls match the api contract |
| tests/signin-provider.test.cjs:353 | `oauth2-mock-server` not installed (red in CI, a skip elsewhere) | sections D and E of the provider sign-in |

## Proposal, not done here

1. B1 files: print the word as `skip` AND exit 1 (or 2) when the engines are missing, as B2 already does, so a missing-engine run is never a green "0 checks". One shared helper (`H.needEngines()`) would do all the B1 files; each is a one-line change and needs the reviewer to confirm no CI job runs them without engines.
2. B3: count the skipped part in the closing line, as `finish()` now does for the harness.
3. `sit-realstack.sh` writes `skipped="0"` in the junit: read the `skip (...)` line of each log and carry it, so the report can show it.
