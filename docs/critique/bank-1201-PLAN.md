# Plan: one "which statement" picker for bank sign-offs (api area/bank-api-1201, 2026-11-30, M)
Money area (bank sign-off figures). Critic before code. Repo: chitbridge-api, lib/bank-rec-log.js (+ lib/bank-status.js).

## Today (read from origin/develop b35eece57)
1. `LATEST_SQL(entity, asOf, withEnd)` (bank-rec-log.js:375) picks, per bank account, the newest LIVE sign-off (period_to DESC, seq DESC) AFTER the unbroken-run rule (a hole ends the run).
2. `NEWEST_ANY_SQL(entity)` (:389) picks the newest LIVE sign-off per account IGNORING the run: same table, same LIVE filter, same ORDER BY, written a second time. Used by books-practice.js:47 (bka) and bank-rec-log.js:442 (no_run).
3. The plan's third site (bank-statement-page.js:82) is now a LIST of kept statement FILES (bank_statement_file, keyset by period_to DESC, seq DESC), not a pick of "the signed statement": different question, not merged.
4. Other bank_rec_log statement reads that look similar but ask other questions: bank-rec-reopen.js:79 (is there a LATER live sign-off than this one, LIMIT 1), bank-status.js EARLIER_FROM (earlier months of ONE account, distinct per period), signedAccounts (which accounts have any), `unsigned` (:356, marks after the last statement).

## Change
A. ONE named function `newestSignedSql(entityParam, { asOfParam, withEnd, run })` in bank-rec-log.js. `run:true` = today's LATEST_SQL body byte for byte; `run:false` = today's NEWEST_ANY_SQL (plain DISTINCT ON, same LIVE, same order, same asOf bound). `LATEST_SQL` and `NEWEST_ANY_SQL` stay as exported one-line names that call it (callers unchanged; no new export shape). Result rows identical, proven by a stored test comparing SQL text of the wrappers against frozen strings of today's output and by running both against the in-memory fixtures.
B. GUARD (stored test, fails when undone): no file under lib/ or routes/ other than bank-rec-log.js contains a `bank_rec_log` SELECT with `DISTINCT ON` and `kind = 'statement'`; inside bank-rec-log.js exactly ONE template has both `DISTINCT ON (c.account_id)`/`DISTINCT ON (b.account_id)` and `kind = 'statement'`. A named allowlist (reopen.js LIMIT 1 later-sign-off, bank-status EARLIER_FROM per period) carries the reason. A second "which statement" query makes it red.
C. G-6: `statementMinor`, `booksSignedMinor` (bank-status.js:53-54) read a missing/null closing as 0 (`Number(x || 0)`). The practice door's jsonb row carries no closing_bank_minor at all, so a statement figure of 0 could be shown. Change: null/undefined/'' -> null (a real 0 stays 0); `apartMinor` (:470) -> null when either closing is null; booksFields (bank-status.js:140) signed figure: null-safe, books_now_minor null when signed is null. Statement rows are NOT NULL by constraint (b864 :55), so only projected rows are affected: real rows are unchanged.
D. B-1 (missing bound sweep) in bank-rec-log and bank-status: list every period comparison; confirmed bound: MOVED_SQL has `posting_date <= period_to`; EARLIER_FROM has `period_to < me.period_to` (strictly earlier, same account, LIVE); `unsigned` (:356) uses MAX(seq) of ALL statements including undone ones (no Reopen.LIVE): a reopened sign-off still hides marks made before it. Decision requested: fix `unsigned` to count LIVE statements only.

## Hand figures (cafe R5 shape: AUD, account 1500)
- Two live statements, Oct (period_to 2026-10-31, diff 7500, seq 295) and Nov (2026-11-28, diff 0, seq 303), Sep unsigned (hole): run rule -> Oct is NOT in an unbroken run from the books start if Sep has activity: LATEST gives [] and NEWEST_ANY gives Nov (seq 303). Both queries unchanged by A.
- G-6: row {closing_books_minor 2121250, no closing_bank_minor}: today statement_minor 0, apart 2121250; after: statement_minor null, apart_minor null. Row {closing_bank 2121250, closing_books 2121250}: apart 0 both before and after.

## Out
Stored per-file closing (migration, Athi's SQL), G-1 closing_source, books-bank-tax #1577, web. Not in this branch.
