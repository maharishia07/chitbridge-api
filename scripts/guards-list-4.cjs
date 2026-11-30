/**
 * guards-list-4.cjs — PART 4 OF 4 OF THE OFFLINE GUARD LIST (split out of guards-list-3.cjs, 27 Nov 2026, batch 1134: part 3 passed 500 lines, the filesize ratchet's ceiling for a new file).
 *
 * OWNER     cb-qa
 * OWNS      GUARDS_PART: the last 8 entries of the declared offline list, in run order (first: w4bank-1130.test.cjs). FROZEN 30 Nov 2026: do NOT add here (a shared list conflicts every PR); put the line  // @guard  in the new test's header (scripts/guards-discover.cjs), tests/enrol-discovery.test.cjs holds the size.
 * CALLED BY scripts/guards-list.cjs (joins the four parts, order kept) · tests that read the list as text: every-test-is-enrolled, junit-board, filesize-ratchet, readability-guard, junk-fuzz, sec-7
 * FLOW      guards-list.cjs requires this file ──▶ one array, no entry changed ──▶ scripts/guards.cjs ──▶ scripts/guards-run.cjs
 * CARD      qa/offline-guards
 */
'use strict';
const GUARDS_PART = [
  'books-suspense.test.cjs', // suspense lane (29 Nov): the aged list's hand cases, items add up to the 2900 balance
  'books-suspense-clear.test.cjs', // suspense lane: the clear rules (more than is left, double clear, wrong direction, blocked targets)
  'books-suspense-guards.test.cjs', // suspense lane: who may touch 2900 (park and clear only), the park guard
  'books-suspense-auditor-door.test.cjs', // suspense lane: GET /suspense/items as an auditor through the real door: 200 with a grant, 403 COST_BLIND on a cost-blind shop, the consent words name the narration
  'firm-connect-1138.test.cjs', // firm-connect-1138 (UX-215/216/220): owner gates, direction pin, caps, fixed invite, costs consent, visits, Home card, bell; its --mutants mode is a CI step
  'w4bank-1130.test.cjs', // wave7 1130: enrolled (every-test-is-enrolled)
  'rw3-counter-name.test.cjs', // wave7 1130: enrolled (every-test-is-enrolled)
  'rw3firm-1130.test.cjs', // wave7 1130: enrolled (every-test-is-enrolled)
  'rw3home-1130.test.cjs', // wave7 1130: enrolled (every-test-is-enrolled)
  'ctr-dupbill-1133.test.cjs', // CTR-DUPBILL: a refused bill number steps to the next free one
  'cat344-start-priced-1133.test.cjs', // CAT-344: Start your shop prices an unpriced list
  'cat345-starter-unpriced-1133.test.cjs', // CAT-345: every starter list is unpriced outside the home country
  'acc417-adjustments.test.cjs', // ACC-417: BAS rows split into adjustment and plain by the pack's event list
  'au-box-tie.test.cjs', // batch 1138 hold: every AU BAS box ties to its drill (split_ok) on a same-period return, a bad debt and no adjustment; mutation with the adjustment rules on goes red
  'acc418-bad-debt.test.cjs', // ACC-418: the invoice a write-off / recovery names: its own GST, read from the posted tax lines
  'acc420-lodged-pin.test.cjs', // ACC-420: a lodged period read under another version = a loud receipt (one enforcer lodgedCheck)
  'acc420-setting-route.test.cjs', // ACC-420 / 1138 Finding 1: POST /api/books/setting CALLED live: a valid restamp 200, backward / non-period-start refused; drop the two contract keys = red
  'au-pack-pin-1138.test.cjs', // pack pinning: a day reads under the version in force; restamp forward only, from a period start, audited
  'guards-list.test.cjs', // apitrim 1129: the list in three parts is one array, in order, no name lost or twice
  'acc413-named-credit-both-sides.test.cjs', // ACC-413: a rail credit note that names a bill settles that bill at the buyer too (T9 184.80 / T2 1,136.00)
  'acc414-dispute-ref.test.cjs', // ACC-414: a dispute holds a real bill of the party (number or id); an unknown ref is 404, a settled bill 400
  'bank-rec-reopen.test.cjs', // re-open a bank sign-off (record kept, reason, every reader, legacy flag)
  'bank-reopen-seat.test.cjs', // the re-open door refuses a staff seat 403
  'bank-rec-signoff.test.cjs', // develop clean-up 2: the sign-off checks (lib/bank-rec-signoff.js), every refusal keeps its code and status
  'chit-read-marks.test.cjs', // develop clean-up 2: opening a chit marks it read; a books grant writes and reads nothing (lib/chit-read-marks.js, SEC-117)
  'base-branch-guard.test.cjs', // 29 Nov: no CI step fetches or diffs a literal main; the base branch is CB_BASE_BRANCH (develop PRs vs develop)
  'drift7-bas-claim-tie.test.cjs', // DRIFT 7: BAS 1B sentence = its entries = the box, hand 15.00 + 60.00 - 30.00 = 45.00 (claimed 75.00, returned 30.00), mutation red
  'books-bill-shown-ref.test.cjs', // batch auditor-1129b: P2-12 a debit note narrates the bill's own number, never its raw id (lib/books-bill-ref.shownRef)
  'books-card-clearing.test.cjs', // batch auditor-1129b: P2-11 card takings unsettled: FIFO age, one reader (lib/books-card-clearing)
  'r6-quarter-signoff.test.cjs', // batch auditor-1129b: R6 P2-8/13 practice row names its quarter, Day book line party_no
  'tax-credit-one-rule.test.cjs', // R7-05: ONE tax-credit decision for every door that claims a purchase credit (29 Nov)
  'crm-last-bill-day.test.cjs', // 29 Nov (#1530): the record's bills.last_at is one day format, never an ISO moment
  'last-bill-date-guard.test.cjs', // P-C (#1530): a last-bill date reads doc_date, never created_at
  'bankr7-overtaken.test.cjs', // R7 bank P1 (api #1499): /bank/log marks a month overtaken, the preview warns BANK_MONTH_SIGNED
  'drift-r8-bank-one-day.test.cjs', // DRIFT R8 (29 Nov): the day a bank sign-off claims has one definition (evidenceFields.signed_to) for Bank, TB, Home, To do and the practice list
  'bank-status-one-reader.test.cjs', // BANKFIX2 (30 Nov): ONE status of a sign-off; a difference after the sign-off is never reconciled (the walk's 21,361.00 / 21,212.50 / 148.50 / Oct 75.00) + the guard that every door reads it
  'probe-facts-bank-key.test.cjs', // BANKFIX3 (30 Nov): the Home Bank fact carries the books-moved figure at figures.status.moved_minor (statement.difference_minor is null by design); the one-reader probe Q1 reads it there
  'bank-figure-parity.test.cjs', // BANK HARD (29 Nov): every door that says what the bank leaves unexplained (statement-files, To do, practice, trial balance, the Home card) gives the one reader's per-account, per-currency figure
  'drift-r8-chit-line-one-read.test.cjs', // DRIFT R8 (29 Nov): chit_line lines and deliveries read by one column list and one select (amend.LINE_COLUMNS, deliverline.PROGRESS_SQL)
  'bank-source-ref.test.cjs', // R7-07: a Day book entry from a bank line names that line (bank_line)
  'nopr9-basis-note-hostile.test.cjs', // NO-PR 9 (c47b959ff): the basis note fails closed when the pack refuses the period; hostile fixture
  'api-signoffs-no-duplicate-keys.test.cjs', // 29 Nov (#1509): docs/api-signoffs.json has one row per route key; the register tool refuses a repeated key (tools/signoff-keys.cjs)
  'bank-accepted-link.test.cjs', // R8-04: an entry ACCEPTED against a statement line names it too (one live rule, one shape, undo and reversal drop it)
  'traceable-rows.test.cjs', // 29 Nov P-H: every reader of entry rows carries entry_id, entry_no, source, maker, time (the way back)
  'stored-fact-fresh.test.cjs', // 29 Nov P-G: a reader of a signed-off figure says whether the books moved since; the gaps are listed and only shrink
  'patterns-guard.test.cjs', // 29 Nov: the four root-cause patterns (one fact two writers, list narrower than headline, two sides two dates, id in words), a known list with a verdict each
  'patterns-pa-bank-one-figure.test.cjs', // 30 Nov: R8-01 the three figures of a bank sign-off, one reader each (bank-status), hand figures
  'readers-one-rule.test.cjs', // 30 Nov: drift clusters bank_rec_log + books_access_grant: every reader applies the one row-state rule or has a reason
  'bankr7-overtaken.test.cjs',
  'guards-select.test.cjs', // CISPEED (29 Nov): which guards a PR runs
  'guards-parallel.test.cjs', // CISPEED (29 Nov): the parallel runner keeps list order, the job limit and the serial list // R7 bank P1 (api #1499): /bank/log marks a month overtaken, the preview warns BANK_MONTH_SIGNED
  'bankr7-overtaken.test.cjs',
  'prepush-delegate.test.cjs', // CISPEED (29 Nov): the api's pre-push command hands over to the web's one implementation // R7 bank P1 (api #1499): /bank/log marks a month overtaken, the preview warns BANK_MONTH_SIGNED
  'till-pricing-1135.test.cjs', // CAT-352/347/340: the counter rings a tier break (12 x 50.00 = 600.00, GST 54.55), per ITEM not per line, and passes the chosen customer's groups (regular 36.00, walk-in 40.00)
  'acc290-g3-by-kind.test.cjs', // ACC-290: G3 / G4 follow the line's stated kind (enrolled 2026-11-29, every-test-is-enrolled)
  'crm-timeline-ledger-one-reader.test.cjs', // R8-03: the CRM timeline's ledger rows have one reader (enrolled 2026-11-29, every-test-is-enrolled)
  'one-reader-parity.test.cjs', // cold walk 29 Nov: Q2 'is a return overdue' reads one rule in every door (enrolled 2026-11-29, every-test-is-enrolled)
  'crm-both-sides-halves.test.cjs', // net-gross #4: the CRM party's dues carry each half (enrolled 2026-11-29, every-test-is-enrolled)
  'one-reader-crm-late.test.cjs', // cold walk Q3: a party with no terms is never late, one ageing (enrolled 2026-11-29, every-test-is-enrolled)
  'one-figure-cash-overdraft.test.cjs', // ONE-FIGURE drift 8b: the cash view's overdraft (counted as cash, IAS 7.8) = the Balance Sheet's bank_od liability (IAS 1.32), one reader, hand case, mutations red
  'one-figure-payables-held.test.cjs', // ONE-FIGURE drift 8: the held (disputed) supplier bills have ONE reader; Payables total + held = Overview To pay, golden hand-computed, guard + planted-reader mutation red
  'no-bare-exit.test.cjs', // a test must not end in a bare process.exit() (output cut on a pipe, CI read 0 checks): ratchet baseline + hostile fixtures
  'network-sync-cadence.test.cjs', // network install: NET_SYNC_EVERY cadence by RAM (enrolled 2026-11-30 by greenkeeper after #1551, every-test-is-enrolled)
  'sit-probe-names-holder.test.cjs', // sit-probe names the lock holder (#1552; enrolled 2026-11-30, every-test-is-enrolled)
  'sec-117-rc11-source-read-hostile.test.cjs', // SEC-117 RC-11 (api 1487): a books grant reads only a chit the granted books name; one 404, entity from the grant, cost-blind cut; recipients cut to role/name/bridge id (enrolled 2026-11-30)
  'dues-row-bills-page-one-figure.test.cjs', // enrolled 2026-11-30 (every-test-is-enrolled): net-gross #3 dues row balance = bills page owed less on account
];
module.exports = { GUARDS_PART };
