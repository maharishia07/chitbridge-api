'use strict';
/**
 * tests/engine-manifest-l16.js — the lib files the l16 build added, classified for engine-boundary.test.js (2026-11-16; kept beside tests/engine-manifest.js because that file's size row may not grow).
 * OWNS      the three lists engine-manifest.js appends to INFRA_LIBS, PENDING_LIBS and ENGINE_OTHER
 * CALLED BY tests/engine-manifest.js (one line at its foot)
 *
 * INFRA: plumbing — SQL, shaping, doors, files, the Books read pages, the MARK & QUERY doors; none holds a rule of the engines. Seven were split out of grown books files
 * (books-stray-tax · books-cashflow-return · books-bill-bands · books-manual-bill-tax · books-period-taxed · books-period-state · books-period-lock) and keep their parent's class.
 * PENDING: these four add up or split money for a Books page (sums over rows, basis points, a return's per-ledger split, opening balances). Whether that arithmetic is engine (books)
 * or stays here needs cb-capability's call; the money-no-arithmetic guard lists the same lines for cb-finance and cb-accounting. Keep this list small and shrinking.
 */
const INFRA = [
  'registration-grant-view.js', /* ACC-449: the key allow-list of what a firm seat reads of a client's registration under a books grant: named keys, no money, tax or rule (sibling of party-grant-view.js) */
  'screen-lock-contract.js', 'pin-rules.js', /* OWNER-LOCK: the lock routes' contract and the PIN rules (weak PINs, one length per identity type): sign-in plumbing, no rule of the engines */
  'signin-provider-ticket.js', /* SEC-112 P1b: the one-time connect or register ticket, a pending-store kind: no rule of the engines */
  'deprecation.js', 'sql-frag.js', 'emvco-qr.js', 'incoterms.js', /* batch 1119 (std10 + paramq): pure helpers that decide no money, tax or rule */
  'attachment-send.js',
  'bank-open.js',
  'bank-statement-file.js',
  'bank-statement-page.js',
  'bank-statement-closing.js', /* A1: which of two same-day statements' closings the two reads show; it compares and names, it works out no money */
  'bill-checks.js',
  'books-evidence.js',
  'books-dep-parts.js', /* the depreciation pieces split out of books-period: hand each asset's method to the engine, relay its answer, name a run's ref; the engine works every figure */
  'books-missed-years.js', /* REQ rule 16: previews and posts an asset's missed years; the ENGINE works every figure, the api's one minor-unit arithmetic adds them */
  'books-year-waits.js', /* names what a year close waits on (assets, method, the shop's day); no figure, no rule */
  'books-start.js', /* PATTERN-A: the books' start day, one reader; dates only, no money or tax rule */
  'books-box-rows.js', /* W-40: lists a return box's ledgers from the rows it was read from; no sum, no rule */
  'books-tax-invoice-mark.js', /* W-42: writes the owner's held word through review-mark after a post; no rule, no money */
  'books-lock-note.js',
  'books-stray-tax.js',
  'books-cashflow-return.js',
  'books-cashflow-days.js', 'books-cashflow-recurring.js', 'books-cashflow-opening.js', 'books-cash-negative.js', /* split out of books-cashflow.js 2026-12-02, no behaviour change: the same class as it (infra) */
  'books-bill-bands.js',
  'books-manual-bill-tax.js',
  'books-period-taxed.js',
  'books-journal-list.js', /* ACC-677: the manual journals of every client a firm may read; each client is read in its own scope, no amount is added up */
  'books-journal-approve.js', /* ACC-676: a second person for every manual journal; posts through books-action's settle, no figure of its own */
  'books-journal-draft.js', /* ACC-676: unfinished journals (b979); nothing is posted here */
  'books-action-bankfirst.js', /* the owner's record of an adviser's first bank write, moved out of books-action.js */
  'books-store-again.js', /* ACC-656: the reads behind a second close (books-store.js is full) */
  'books-period-again.js', /* ACC-656: closes an amended tax period again; the figures come from books-period's one close calculation, it only picks the record and caps the input at what the ledger still holds */
  'books-vat-periods.js', /* the VAT201 period table by the FTA stagger, moved out of books-period.js; gst-returns holds the dates, this picks the two years */
  'books-pay-run.js', /* BAS W1 / W2: reads the lines of the period's pay runs for the pack's returns.payg; no figure, no rule */
  'books-remit-heads.js', /* W-32: the ONE reader of what a BAS still owes (GST and the pack's remit heads) less what was paid naming the period; the heads and the form figures come from the pack and the return engine, this subtracts */
  'books-pay-replay.js', /* split out of books-period.js 2026-12-05, no behaviour change: the words a pay-run replay reads; no figure, no rule */
  'books-stock-value.js', /* split out of books-period.js 2026-12-05, no behaviour change: the stock valuation the year close carries (the same class as books-period, infra) */
  'books-credit-waits.js', /* a tax credit waits for the tax invoice: re-tags the return's rows, holds the set-off back and stores the claim ids; the pack holds every rule (creditWaits), no figure is worked out here */
  'books-cash-ground.js', /* cash basis ground (CTRY-149): the declared ground, the own-turnover reading and the warnings; the pack's returns.basis.eligibility works the rule, nothing is decided here */
  'books-cash-docs.js', /* cash basis: reads the period's documents and their payments (party_item allocations) for the pack's returns.basis; no figure, no rule */
  'books-return-notes.js', /* split out of books-period.js, no behaviour change: the return answer's notes, the VAT201 pickers and the no-return refusal; words and the pack's own tables, no figure */
  'books-asset-sale.js', /* ACC-620: which lines of an asset sale the returns and the cash documents count; reads through the store, the pack's boxes work the figures */
  'books-return-tax-basis.js', /* cash basis: the shop's dated tax basis and the options handed to the return; the pack's returns.basis works every figure */
  'books-period-state.js',
  'books-period-lock.js',
  'books-needs.js',
  'books-missed-close.js', /* W-21: the missed day close; asks books-hooks.waitingWalkIns day by day, decides no figure and no tax rule */
  'books-dues.js', /* MIS A2: the dues read moved out of routes/books.js GET /dues, unchanged: the route's class (infra) */
  'books-open-items.js',
  'books-other-side.js',
  'books-party-bills.js',
  'books-practice.js',
  'books-practice-yoy.js', /* split out of books-practice.js (1 Dec): the year-on-year dates and keys of the practice row, no rule of its own: the parent's class (infra) */
  'practice-rollup-read.js', 'practice-rollup-filters.js', /* (the filter words and their SQL over the stored facts: no rule of its own)  the paged read of the stored client health: figures are the refresh's, the order is practice-health's keys; no rule of its own: infra */
  'practice-rollup-refresh.js', /* the one writer of the stored client health: runs the practice engine, no rule of its own: infra */
  'practice-rollup.js', /* the stored client health (REQ-CLIENT-HEALTH-ROLLUP): keeps, orders and ages what the practice engine computed; no rule of its own: the parent's class (infra) */
  'books-practice-marks.js', /* split out of books-practice.js (3 Dec, FIRM LIST): the practice's marks read, set-based; no rule of its own (review-mark's reads): the parent's class (infra) */
  'mark-adopters.js',
  'mark-detect.js',
  'mark-door.js',
  'mark-embed.js',
  'mark-notices.js',
  'mark-policies.js',
  'marks-contract.js',
  'review-mark.js',
  'message-post.js',
  'private-flag.js',
  'flags-contract.js',
  'practice-health.js',
  'tax-copy-words.js', /* split out of tax-copy.js (1 Dec): the bills a return names in words; it sums nothing, the parent's class (infra) */
  'supply-kind.js',
  'books-money-ops.js',
  'books-same-amount.js', /* CUR-1 D0 (19 Dec): sameAmount / notAbove, two whole-unit figures compared in one stated currency through books-money-ops; no rule of its own, the class of books-money-ops (infra) */
  'books-baseline.js', /* ACC-176 rank 10: the auditor's Mark-as-checked baseline, SQL and a created_at compare; no money rule */
  'books-mis.js', /* MIS A3: composes the engines' own figures into ONE overview read; its header states no new calculation (reports owns the page) */
  'books-period-choices.js', /* W8..W18: GET /periods picker state, counts only, calls practice-health and review-mark rules */
  'identity-secret.js', /* b874 tolerance: is the secret view there, else the pre-b874 read; hosting plumbing like bound-read.js */
  /* size split (shrink A2-A4, 17 Nov; engines refit): the part modules the grown files were split into — each is the class of the file it was split out of (a route or a books/store part: infra), behaviour unchanged */
  'actors-assign-jobs.js',
  'assist-parts.js',
  'books-daybook.js',
  'books-dues-rows.js',
  'books-dues-late.js', /* split out of books-dues (25 Dec): who is late on one list, counted and banded over the engine's own follow-up buckets; no rule of its own */
  'risk-contract.js', /* the closed keys of the Risk & Compliance answer: schema only, nothing computed (infra) */
  'books-movein.js',
  'books-store-gstclass.js',
  'books-store-packs.js',
  'books-store-parties.js',
  'catalogue-order-checks.js',
  'chits-till-send.js',
  'chits-trace-batch.js',
  'connectors-gates.js',
  'crm-timeline-rows.js',
  'crm-timeline-ledger.js', /* R8-03: the party timeline's ledger rows, read from the statement's own journal lines (books-store.ledgerLines); a read and a fold, no rule of its own */
  'ctp-guards.js',
  'netrenew.js', /* RAIL-243: when a network certificate is renewed, held back or left to a person, beside netmember and netsync (plumbing of the network's own certificates, no rule of a shop's) */
  'definitions-guards.js',
  'entities-me.js',
  'entities-me-read.js', /* GET /me in sections (columns probe, the row, seat, capabilities, preferences, visibility cap, includes), lifted out of routes/entities.js: reads and returns the answer, no rule of its own */
  'entities-mis-sql.js', /* the statements of the platform report (static text and the joiners that fill its holes): returns SQL text, no rule of its own */
  'entities-mis.js', /* the platform report GET /mis in sections (population, aggregates, filters, rows, counts, answer), lifted out of routes/entities.js: reads and returns the answer, no rule of its own */
  'entities-prefs.js',
  'entities-profile-save.js', /* PATCH /profile in steps (handle, dispute handler, currency, tax number, optional columns, catalogue visibility), lifted out of routes/entities.js: each step returns a refusal or null */
  'books-ledger-read.js', /* GET /ledger/:account in steps (account, opening, entries, figures, marks and checks, page keys), lifted out of routes/books.js: reads and returns the answer, no rule of its own */
  'books-statement-read.js', /* GET /party/:id/statement in steps (the engine's statement, each entry's source, the payment advice), lifted out of routes/books.js */
  'books-bs-read.js', /* GET /bs in steps (the chart's natures, the sheet at a day, the earlier months and years, the heads and totals), lifted out of routes/books.js */
  'books-bs-months.js', /* ACC-475: GET /bs by month: which month ends to read and how to lay them out; every figure is books-bs-read's own sheet of that day */
  'tax-lines-notes.js', /* a month's tax-return ledger notes and the unlisted-rate check, moved out of tax-lines.js: pure readers, no sum, no rule */
  'folders-reads.js',
  'governance-plan.js',
  'home-facts-bank.js',
  'home-facts-finance.js',
  'crm-rows.js', /* the CRM party read (both list statements), split out of crm.js: reads and returns rows, no rule of its own */
  'home-facts-rail-items.js', /* the Home rail's per-chit reading (own note, one item), split out of home-facts.js: reads a row and says what it holds, no rule of its own */
  'integrations-fit.js',
  'network-design-stores.js',
  'products-list-adopt.js',
  'raida-own.js',
  'relationships-rename.js',
  'signin-code.js',
  'testing-results.js',
  'till-match.js',
  'assign-register.js', /* ASSIGN-1: the generic assign capability's register (values and names) and the holds() read: plumbing, the one level function is lib/access.levelOf */
  'assign-bulk.js', /* ASSIGN-1: POST /api/chits/assign-bulk's transaction through the ONE assignment writer: a door, decides no rule of its own */
  'auto-assign.js', /* ASSIGN-1: the auto door picks the holder by the entity's own mode and hands it to the ONE assignment writer: a door */
  'assign-holds.js', /* ASSIGN-NET L11+L9: what a person holds across the plugs and hand-over of all of it, through the ONE writer (assign-bulk): reads and a door, no rule of its own */
  'assign-people.js', /* ASSIGN I4/I9: each person's open load and the one suggested holder: reads and a ranking by the auto door's own least_loaded, no second count */
  'books-opening-count.js', /* P1-1 (18 Nov): counts the opening-balance journal into a month: a fold of rows, no money rule (counts only) */
  'chits-holds-contract.js', /* ASSIGN-NET: the OpenAPI operations and seats of routes/chits-holds.js: a contract, no rule */
  'network-accept-assign.js', /* L10: assign at accept: hands the client to the ONE assignment writer; a refusal is a named skip: a door */
  'jobs-open.js', /* ASSIGN-1: opens one job chit per subject through the existing send path: a door */
  'chits-jobs-contract.js', /* ASSIGN-1: the OpenAPI operation and seats of routes/chits-jobs.js: a contract, no rule */
  'crm-followup-heir.js', /* split out of lib/crm-followups.js: the parent's class (infra) */
  'crm-followup-input.js', /* split out of lib/crm-followups.js (the pure steps): the parent's class (infra) */
  'resource-cap.js', /* register column 16: pure claims over route text, a test tool's helper, no business rule */
  'role-matrix.js', /* register column 14: the seat vocabulary and its well-formed check, a contract helper, no business rule */
  'junk-fuzz.js', // col17 (2026-11-18): the junk set and the verdict of register column 17 (tools/junk-fuzz.cjs); a test tool's helper, decides no business rule
  'signin-pending.js',     // SEC-112: the caller of the three pending-store doors (b879) — database plumbing, the single-use rule lives in the SQL door
  'signin-provider.js',    // SEC-112: the provider adapter (registry, stand-in rule, ID token claim checks) — plumbing to outside providers, no business rule
  'signin-provider-contract.js', // SEC-112: the OpenAPI operations of routes/signin-provider.js — a contract, no rule
  'signin-provider-store.js', // SEC-112: the pre-binding read of provider links (ops.signin_provider_links, b878) — database plumbing
  'policy-signin.js', /* SEC-112: the three sign-in rule rows split out of lib/policy.js (FLAGS, CARD, a text coercer): rule data of the policy, the parent's class (infra) */
  'pay-out-gate.js', // AK-F-02: who may pay a supplier (seat gate) split out of routes/books.js — an Express gate, no rule of the engines
  'books-readers.js', /* SEC-161/STAFF-BOOKS: the two read gates split out of routes/books.js: the parent's class (infra), the reader test itself is the books gate */
  'policy-pack-default.js', /* ACC-514: a policy flag's default for a shop's country (the pack's yes/no or starting tax rate) split out of lib/policy.js: rule data of the policy, the parent's class (infra); the number lives in the pack */
  'policy-payroll.js', /* PPL-59: the pay_run_owner_approves rule row split out of lib/policy.js (FLAGS row, CARD row, the one reader): rule data of the policy, the parent's class (infra) */
  'books-months.js', /* PPL-59 part 2: the month step (a month end stays a month end) beside addDays/addYears, which sit at their size baseline: calendar arithmetic, no posting rule */
  'pay-settings.js', /* PPL-59: the owner's pay settings read (the flag, the accounts a pay run posts to, the pack version): a read, no posting rule */
  'policy-books.js', /* SHOPBK-B: the books_owner_approves rule row split out of lib/policy.js (FLAGS row, CARD row): rule data of the policy, the parent's class (infra) */
  'books-bank-body.js', /* BB-P1-2: the ONE test of the bank page's own event body, split out of middleware/books-grant.js (infra: a request-shape check, no rule of the engines) */
  'books-approval.js', /* SHOPBK-B: who presses post for the shop's own Bookkeeper: reads the one flag and hands the entry to the ONE queue (books-action); no posting rule of its own */
  'books-action-queue.js', /* SHOPBK-B: the queue reads split out of books-action.js (INFRA, its parent's class): one count and one page of the store's own steps, no posting rule */
  'books-reversal-date.js', /* H-h2-003 (20 Nov): the future-day test for a person's reversal, split out of books.js (INFRA, its parent's class): asks the one future rule, holds no posting rule */
  'delegation.js', /* grant-seat (20 Nov): the one area-neutral rule grant = ceiling, seat narrows (mayActIn): pure, asks access RANK, holds no posting rule (INFRA) */
  'books-input.js', /* H-h2-001/002 (20 Nov): the strict-input rules of a typed entry (narration length, amounts as numbers): pure checks, no posting rule */
  'books-pay-side.js', /* B6-12 (20 Nov): which control a payment touches by the party's role; the customer refund is the engine's manual Dr Debtors event: no posting rule of its own (INFRA) */
  'home-waiting.js', /* SHOPBK-B: the Home card's waiting counts and words for the books, split out of home-facts.js: reads one count and words it, no rule of its own */
  'books-debit-check.js', /* B6-14 (20 Nov): a debit note names a booked bill and not more than it owes: reads the party rows, holds no posting rule (INFRA) */
  'books-refund-cap.js', /* FIN-new-3b (13 Dec): a bank refund names its sale and may not take the refunds past the sale's own gross: reads the refunds recorded on the sale (the change log) and refuses in words, the sibling of books-debit-check (a debit note not more than it owes); the refund's own split, tax and posting stay in the engines: no posting rule of its own (INFRA) */
  'books-staff-payment.js', /* PPL-54 part 2: a payment of net wages or super is judged against what is owed at its day inside the posting transaction (reads the owed figure, refuses in words); a books rule at one door, no engine */
  'books-event-guard.js', /* R12a/R4 (20 Nov): a reused client_ref with another body is refused, a look-alike is warned; reads the previewed journal, holds no posting rule (INFRA) */
  'books-doc-kinds.js', /* moved out of books.js (14 Dec, IN-new-5 PR 2): which party document an event type makes, data only (INFRA) */
  'tax-unissued.js', /* IN-new-5 PR 2: the marker id and two filters for bank receipts counted in a return that are no issued invoice; hides a count and a sentence, no figure (INFRA) */
  'books-line-rate.js', /* IN-new-5 PR 2: the rate a posted journal line carries, the owner's stated rate put on a bank income's income line; copies, works out nothing (INFRA) */
  'books-journal-head.js', /* moved out of books.js (14 Dec, FIN-128): the header columns of a posted entry, copied from the composed posting; pure, no rule of its own (INFRA) */
  'books-balance-rows.js', /* moved out of books.js (20 Nov): the monthly balance rows of a journal's lines, pure grouping, no posting rule of its own (INFRA) */
  'books-store-kind.js', /* moved out of books-store.js (29 Nov, ACC-290): the BAS reader of 0% sales lines by the line's stated kind, a read, no posting rule */
  'books-store-page.js', /* moved out of books-store.js (14 Dec 2026): the page maximum, the keyset filter and the ?page=N cursor lookup as SQL: reads, no posting rule */
  'books-cheques-list.js', /* moved out of routes/books.js (14 Dec 2026): the cheque list's rows for one page; the receivables engine decides each next step, no posting rule */
  'tax-ledger-page.js', /* ACC-291 (14 Dec 2026): one page of the tax ledger's rows, after the month is summed; slices a list, no tax rule */
  'books-movein-floor.js', /* MOVEIN-GAP-1 (16 Dec 2026): keeps the day after the last moved-in journal (one UPDATE, GREATEST); no posting or tax rule (INFRA) */
  'books-store-start.js', /* MOVEIN-PAST-YEAR-1 (16 Dec 2026): the SQL of a move-in's start day (facts of the window, live_from kept once) and the chit-purpose filter; no posting or tax rule (INFRA) */
  'books-dues-periods.js', /* requirement 17: one Dues read per period end, side by side; nothing aged or added here (INFRA) */
  'books-invoice-number.js', /* INVNO-1223: takes the next number of the seller's invoice series for a keyed sale invoice inside the post hook (the number is price-note's, the counter is the books store's) (INFRA) */
  'bank-line-accept.js', /* FIN-255: an accepted match takes the line's claim; no figure, no posting rule (INFRA) */
  'bank-line-claim.js', /* FIN-207 (b971): the database holds one claim per bank line; no figure, no posting rule (INFRA) */
  'bank-rule-conditions.js', /* requirement 10 (b980): what a written rule may hold, and its keeping; matching is the engine's (INFRA) */
  'own-transfer.js', /* requirement 5: a move between own banks is one entry, the other side asked about; no figure of its own, no posting rule (INFRA) */
  'books-store-locks.js',/* moved out of books-store.js (20 Nov): hasTrading read, fx-rate and source_ref advisory locks, no posting rule (INFRA) */
  'practice-switch-audit.js', /* H-h1 (20 Nov): the access_events row of a moved practice switch, no posting or tax rule (INFRA) */
  'signin-ask-cap.js', /* gorilla 20 Nov: the per-account send cap on the sign-in code request, a limiter, no rule of the books (INFRA) */
  'work-client.js', /* W16: the client a practice job is for (reads of books_setting / identity under the client's own binding): the parent work-rows.js's class, plumbing, no rule of its own */
  'own-limiters.js', /* column 16: the own limiters split out of server.js: plumbing */
  'connect-asks.js', 'connect-caps.js', 'firm-invite.js', 'books-visits.js', 'home-facts-network.js', /* firm-connect-1138: who asked to connect and waits, the caps on asking, the fixed invite e-mail, the grouping of Who-looked into visits: plumbing between a screen and edge rows, no money or tax rule (INFRA) */
];
const PENDING = [
  'dep-method-backfill.js', /* REQ-DEPRECIATION-METHOD rule 13: adds the posted lines of a year and an opening value to hand the engine; the engine alone works the figures (cb-capability decides if the opening arithmetic moves into it) */
  'books-opening.js',
  'books-report-period.js',
  'books-return-split.js',
  'books-statement-notes.js',
  'rate-as-at.js', /* CAT-363: which saved version of a tax rate is in force on a day; a dating rule that may belong in the tax-slab engine (cb-capability decides) */
  'books-rcm-note.js' /* ACC-628: the share of a note on a reverse-charge bill, worked from what the bill booked; money arithmetic that may belong in the books engine (cb-capability and cb-accounting decide) */
];
/* ENGINE: adopted from chitbridge-engines, written only by tools/adopt.cjs; reg-timing (the filing dates of a country's returns) arrives with the engines release that carries engines #150, as a need of tax-packs */
INFRA.push('books-card-clearing.js'); /* batch auditor-1129b (cb-capability): the FIFO age of card takings not yet settled, a reading aid on the Bank home, no rule */
const ENGINE = ['reg-timing.js', 'books-carry-help.js', 'books-month-advice.js', 'books-payment-advice.js'];   /* the three books parts: split out of books.js (ENGINE_OTHER), the parent's class, behaviour unchanged */
ENGINE.push('reg-au-v109.js'); /* engines v1.143.0: AU pack 1.0.9 (cash-basis eligibility, warn only), adopted */
ENGINE.push('reg-au-v1010.js'); /* engines v1.150.0: AU pack 1.0.10 (overpay refused, ledger code through the cash merge, close in order), adopted */
ENGINE.push('reg-au-movein2.js', 'reg-au-v1011.js'); /* engines v1.151.0: AU pack 1.0.11 (move-in map: Depreciation as an expense, the class as a switch), adopted */
ENGINE.push('reg-au-v1012.js'); /* engines v1.153.0: AU pack 1.0.12 (the BAS reads moved-in purchases: purchases_other G11, ppe_other G10), adopted */
ENGINE.push('reg-in-filing.js'); /* engines v1.152.0: IN pack 1.1.4 (the filing period is asked, monthly or quarterly; the dated quarterly limit row), adopted */
ENGINE.push('reg-au-v1013.js'); /* engines v1.156.0: AU pack 1.0.13 (G10 / G11 GST-free and input-taxed purchases, inclusive in every period), adopted */
ENGINE.push('reg-au-v1014.js'); /* engines v1.157.0: AU pack 1.0.14 (a bank's own words: account servicing fee, the tax office by full name), adopted */
ENGINE.push('reg-nz-v103.js'); /* engines v1.160.0: NZ pack 1.0.3 (the fx_gain_loss ledger, W-120), adopted */
ENGINE.push('reg-au-v1015.js'); /* engines v1.158.0: AU pack 1.0.15 (bank.payeeKey: the lead words, intermediaries and place words the one payee key drops), adopted */
ENGINE.push('reg-au-v1016.js'); /* engines v1.161.0: AU pack 1.0.16 (expense_classes gains Purchases 5000, so the bank line lists it), adopted */
ENGINE.push('reg-au-payg.js'); /* engines v1.165.1: the AU pay reader, adopted for lib/pay-calc.js (PPL-61) */
ENGINE.push('reg-au-v1017.js'); /* engines v1.165.0: AU pack 1.0.17 payroll member (data only, nothing calls it; door off), adopted */
ENGINE.push('reg-au-v1018.js'); /* engines v1.169.0: AU pack 1.0.18 (the ledger deductions_payable 2440, PAY-DED-1a), adopted */
ENGINE.push('reg-au-v1019.js', 'reg-au-v1020.js'); /* engines v1.176.0: AU pack 1.0.19 (super 12% from 2025-07-01), 1.0.20 (cash-basis R9), 1.0.21 (legalForms), adopted */
ENGINE.push('money-line-total.js'); /* engines v1.145.0 (CT-1211): the one line total, adopted; lib/line-total.js calls it */
ENGINE.push('reg-au-v108.js', 'reg-nz-movein.js'); /* engines v1.136.0 pack members (AU 1.0.8 remitHeads, NZ 1.0.2 move-in), adopted */
ENGINE.push('books-sale-waits.js'); /* split out of books-hooks.js (1 Dec, ENGINE_OTHER): when a sale waits for a tax answer, the parent's class; the rule itself is tax-shelf's */
ENGINE.push('move-in-sides.js'); /* CON-206: which list a moved-in contact is on, read from the open files; decides a list, posts nothing (kept here: engine-manifest.js may not grow) */
ENGINE.push('move-in-pay-links.js'); /* MOVEIN-PAYLINKS-1217: which payment paid which moved-in invoice, from their report; posts allocations through the books' door, computes no tax */
ENGINE.push('tax-credit-rule.js'); /* batch auditor-1129b (cb-capability): the one tax-credit decision, GST Act s 29-70(1)(c), s 29-80(1), reg 29-80.01 */
INFRA.push('books-sale-read.js'); /* FIN-new-4: the batch reads of a sale's own day and invoice, one query each; no rule, no figure */
INFRA.push('payee-memo.js'); /* FIN-128: keeps the party a bank line booked straight to an account paid or came from, beside the entry, and reads it back for the party's page; no tax rule, no figure, no journal line */
INFRA.push('typed-period-gate.js'); /* IN-new-5 (14 Dec 2026): the one refusal the tax close runs until the filing period is said; reads the held answer and the month's typed rows, no tax rule, no figure */
INFRA.push('place-of-supply-tag.js'); /* L1-INV-POS: keeps the place an entry was posted under and whether it was assumed, in the entry's own transaction, and reads it back; no tax rule, no figure */
INFRA.push('books-closing.js'); /* ONE-FIGURE RC5: an account's closing read ONE way (opening + the range's sums through MoneyOps) for the Ledger page and the bank sign-off: a read, no rule of the engines */
INFRA.push('books-cheque-return.js'); /* BB-P1-1: the day a person gives a reversal and the 'bounced' status row of a returned cheque, made by the receivables engine; split out of books.js (the parent's class), no rule of its own */
PENDING.push('books-suspense.js'); /* suspense lane: park and clear rules (a clear is at most what is left, the right direction, never into a cash or bank ledger) plus the aged list: a decision for cb-capability whether the rules move to the posting engine; keep this list shrinking */
INFRA.push('bank-rec-marks.js'); /* BNK-new-4: the repeat-mark check (a read; the INSERT stays in bank-rec-log.js), split out of bank-rec-log.js (size limit); no rule, no figure */
INFRA.push('books-grant-looks.js'); /* ACC-176: one page of who looked at the books, split out of books-grant.js (size limit); no rule, no figure */
const L1129 = require('./engine-manifest-1129'); INFRA.push(...L1129.INFRA); PENDING.push(...L1129.PENDING); /* batch 1129's lib files */
ENGINE.push('risk-view.js', 'books-risk-route.js'); /* 25 Dec REQ-RISK-COMPLIANCE: gathers the reads that own each figure (its only roll-ups are a late count and the earliest date), and its door */
ENGINE.push('reg-au-v1022.js'); /* engines v1.177.0: AU pack 1.0.22 (the BAS reads W1 / W2 from pay runs for periods from 2026-07-01), adopted */
PENDING.push('pay-list-read.js'); /* Payables page: a running figure and tile sums over datedSide's bills and written cheques, through MoneyOps; cb-capability's call whether it moves to an engine */
PENDING.push('books-cashflow-promises.js'); /* what a customer promised to pay, less what was paid after: an engine question for cb-capability, like the other netting reads */
PENDING.push('dues-list-read.js'); /* Dues page: tile and late sums over the rows' own ageing, through MoneyOps; same question */
ENGINE.push('books-period-end.js', 'books-period-end-route.js', 'books-periods-read.js'); /* 26 Dec Period end: gathers the reads that own each fact; counts only, no amount */
INFRA.push('period-end-contract.js'); /* the closed keys of the Period end answer: schema only */
ENGINE.push('delivery-rows.js'); /* ORD-101: the row checks moved out of deliverline.js (ENGINE_OTHER), the parent's class, behaviour unchanged */
PENDING.push('order-billing.js'); /* ORD-101: what of a sale order is billed, what is left and what a saved bill adds to delivered, in quantities: a rule over the order's own lines; cb-capability says whether it moves to an engine */
INFRA.push('order-left.js'); /* ORD-107: which orders of a list are closed and what of a closed one is still unbilled; asks rail-status and order-billing, no rule of its own */
ENGINE.push('chit-proposal-claim.js', 'chit-proposal-view.js'); /* ORD-107: split out of chit-proposal.js (ENGINE_OTHER) for its size, the parent's class: the one answer to a round, and the reader's view of it */
INFRA.push(...require('./engine-manifest-late').INFRA); /* the Compliance list's lib files (26 Dec), each with its reason there */
PENDING.push('order-bill-gate.js'); /* ORD-107 step 3b: the verdict on a bill of a closed order (the time first, then the quantity); cb-capability says whether it moves to an engine */
ENGINE.push('books-credit-calendar.js'); /* GET /dues?by_day=1: the netted bills set on their due day, sums through MoneyOps; no database of its own */
ENGINE.push('item-sales.js', 'risk-market.js'); /* Risk page: the one per-item sales read, and the Market rule (pure, money through the engine) */
INFRA.push('books-grant-batch.js'); /* FIN-206: asks the same two tests a books door asks (bank lines only, the grant's outcome); no rule of its own */
INFRA.push('test-trouble-contract.js'); /* the contract of GET /api/test/trouble: schema only */
INFRA.push('books-pl-compare.js'); /* requirements 14-16: lays the engine's own P&L columns side by side; a change is movedOf, a share is shareOf: the class of books-pl-columns */
PENDING.push('books-practice-bank.js'); /* ACC-675: bank less books per client and tile sums, through MoneyOps; cb-capability's call whether it moves to an engine */
ENGINE.push('bank-recon.js', 'bank-recon-match.js', 'bank-files.js', 'bank-json.js', 'bank-project.js'); /* engines v1.179.0: the bank matching, adopted; the statement file readers and the line projection with it */
ENGINE.push('bank-rule-compare.js'); /* engines v1.181.0: a rule being written held against the rules there, adopted */
ENGINE.push('bank-rule-posting.js'); /* engines v1.183.0: what holds for posting by itself, split out of bank-recon-match, adopted */
INFRA.push('bank-log-lines.js', 'bank-transfers.js', 'books-action-body.js', 'books-bank-moves.js', 'books-returns-periods.js', 'books-todo-suspense.js'); /* 30 Dec join: reads laid side by side, a To do row, an action's body and the door that posts own-account moves through the books' writer; sums through MoneyOps, no posting or tax rule of their own */
/* 27 Dec, the joined build's lib files */
INFRA.push('bank-last4.js'); /* the last four digits of a bank account's number, one read and one write; no figure, no rule */
INFRA.push('bank-line-in-books.js'); /* asks whether a statement line is already an entry: reads, no posting rule */
INFRA.push('bank-rules-general.js'); /* a firm's general rules looked up in its client's chart: reads and writes rows of bank_rule; matching is the engine's */
INFRA.push('bank-rules-post.js', 'bank-rules-post-route.js'); /* post-by-rule: asks the gates, locks the account and posts through the books' own door; no posting rule of its own */
INFRA.push('client-access.js'); /* a firm asks a business for access and the owner's one yes gives it: plumbing between a screen and edge rows */
INFRA.push('network-tree.js'); /* where a business sits in a tree (a loop is refused, a branch moves with its parent): edge and node rows, no money, tax or engine rule */
PENDING.push('books-grant-posting.js'); /* who posts under an adviser grant and up to what amount per entry: a rule about authority; cb-capability says whether it moves to an engine */
/* 30 Dec, posting by rules with tax */
ENGINE.push('bank-entry.js', 'bank-entry-rated.js', 'bank-entry-takings.js'); /* engines v1.182.0: what a bank line's entry carries, adopted */
INFRA.push('bank-money-in-guard.js', 'bank-rules-post-tax.js', 'books-line-note.js'); /* a look before posting, the engine's tax split handed to a rule's entry, the words of a journal line: no posting or tax rule of their own */
/* 31 Dec: the books' own decisions; every figure and the matching stay with the engines (the bucket of their parents) */
ENGINE.push('books-fx-revaluation.js'); /* split out of fx-rates.js (ENGINE_OTHER) for its size: which balances are revalued and when; the figures are CBPosting.fxRevaluation's */
INFRA.push('bank-rule-narrows.js', 'bank-rules-may-post.js'); /* the bucket of bank-rules-post: whether a written rule may post by itself, and whether a change leaves its switch on; reads and compares words, no money, tax or posting rule (matching is the engine's) */
module.exports = { INFRA, PENDING, ENGINE };
