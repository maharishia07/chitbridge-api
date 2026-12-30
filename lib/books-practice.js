'use strict';
// OWNS      THE PRACTICE READ (l16/firm-dash): the firm's whole client list with each client's work counts and business health, in ONE read: the firm's live grants → the look rows → one statement per client under that client's own binding (queryAsEach, one trip).
// CALLED BY routes/books-grants.js (GET /api/books-grants/practice) · tests/practice-health.test.cjs
// FLOW      firm binding: ONE transaction { the live grants, one per client (role chosen by the caller), the last look of each } → log one row per client the answer names (books_access_log, as a look is logged today) → commit →
//           db.query.asEach(live clients, STATEMENT) → shape each row (statusOf, returnDueFor) → { rule, band, clients[] }
// CARD      04-network/ACC-176-AUDITOR-GRANT
/**
 * ⭐ ONE CALCULATION PER FIGURE: every money figure is a stored sum of the client's own books (account_balance by the client's own fiscal_period, ledger_account nature/role); the return due date is books-cashflow.returnDueFor
 *   (the pack's calendar); the checked count and the queries are review_mark's own latest row per entry; months not locked is books.monthsNotLocked over the client's fiscal_period rows (the Month lock page's rule). Nothing here posts, nothing recomputes an engine's answer.
 * ⭐ THE LOOK DECIDES, NEVER COPIED: each grant row is put through grants.liveAmong (grants.verdictOf, the verdict the books router reads, then the assignment test of the switch `assigned`); only an `allowed` and held client is read, a revoked, expired or edge_off one returns no row and no log row.
 * ⭐ BANK (coordinator decision 15 Nov): the latest signed statement of each bank account, as bank_rec_log carries it (reconciled to the period's end, the difference it carried): read, never recomputed. Read-only under a live grant.
 * ⭐ 5-YEAR GROWTH (l16-scale): only the OPEN documents come (books-open-items.rowsSql: a document with money left or a status, and everything linked to it by an allocation) — a settled bill and its settled payment are not read; the SAME engine reads run on them and answer the same (tests/open-items.test.cjs compares the two carried answers). It shipped every row ever written: 61.7 MB for one busy 8-year client.
 * ⭐ RECEIVABLES AND BILLS: the client's party_item rows come in the same statement and go through the SAME engine reads "Who owes whom" and the cash view use: books-engines.dues (the follow-up ageing, days past due) and
 *    books-cashflow.project (days 30: out_minor is the bills due in the next 30 days, shortfall the day the cash runs out). Aged by the ONE due reader (books-engines.dueOf, lib/books-due): the bill's own due date, else its date + the party's credit days (own, else the shop's: the client's terms ride in the statement, resolved by finance-terms), else the bill date flagged no_terms. O60: disputed money is IN the over-60 figure, and also named apart (receivables_over60_disputed_minor).
 * ⚠️ can_see_costs=false on the grant: margin and profit come back null (the consent words say what the firm may see).
 */
const db = require('../db');
const { taxCloseRefsSql } = require('./books-store-sql');
const grants = require('./books-grant');
const health = require('./practice-health');
const { boundRead } = require('./bound-read');
const Promises = require('./books-cashflow-promises'); /* the one reader of what customers promised */
const { withMarks, markFigures } = require('./books-practice-marks'); /* the marks read, set-based: lib/books-practice-marks.js */
const { soldEntriesSql, currencyCountSql, roleNetSql } = require('./books-store'); /* the owner of account_balance: its SQL texts are spliced, never the table named here */
const { salesLedgerSql, costOfSalesLedgerSql, monthRowsAsAtSql } = require('./books-store-sql'); /* the ONE "this ledger is Sales" predicate (role, or a role-less income ledger in the Sales group) */
const baseline = require('./books-baseline'); /* rank 10: the person's check point per client, the one `changed since` test, the one list-read pattern */

const MAX_CLIENTS = 500; /* the one read answers up to this many; above it the answer says so (`truncated`) */
const ReportRoles = require('./books-report-period'); /* ONE-FIGURE RC8: the margin percent is the P&L gross profit line's own rule (marginPctOf) */
const plClass = require('./books-pl-class'); /* the ONE role → class table, shared with the P&L's gross profit line */

/** the WITH clauses of the practice statement: the current quarter, the months of sales / income / expense / cost of sales, the sold-by-month look, the latest bank statements, the last months, the quarter sums */
function statementWith(bankLog) { /* bankLog: false | true | 'end' (b916 present: the rows carry statement_to) */
  return `WITH cur AS (SELECT fiscal_year, period FROM fiscal_period WHERE entity_id = $1::uuid AND period >= 1 AND $2::date BETWEEN start_date AND end_date ORDER BY fiscal_year DESC LIMIT 1),
    qs AS (SELECT min(f.start_date) AS d FROM fiscal_period f, cur WHERE f.entity_id = $1::uuid AND f.fiscal_year = cur.fiscal_year AND f.period >= 1 AND ((f.period - 1) / 3) = ((cur.period - 1) / 3)),
    m AS (SELECT fp.start_date::text AS start,
            COALESCE(sum(CASE WHEN ${salesLedgerSql('ab', '$1::uuid')} THEN ab.cr_minor - ab.dr_minor ELSE 0 END), 0)::bigint AS sales,
            COALESCE(sum(CASE WHEN ${plClass.plIncomeSql('ab.sch3_line', 'ab.nature')} THEN ab.cr_minor - ab.dr_minor ELSE 0 END), 0)::bigint AS income,
            COALESCE(sum(CASE WHEN ${plClass.plExpenseSql('ab.sch3_line', 'ab.nature')} THEN ab.dr_minor - ab.cr_minor ELSE 0 END), 0)::bigint AS expense,
            COALESCE(sum(CASE WHEN ${costOfSalesLedgerSql('ab', '$1::uuid')} THEN ab.dr_minor - ab.cr_minor ELSE 0 END), 0)::bigint AS cogs
          FROM (${monthRowsAsAtSql('$1::uuid', '$4::date')}) ab /* cut at the client day, as the P&L page is */
          JOIN fiscal_period fp ON fp.entity_id = ab.entity_id AND fp.fiscal_year = ab.fiscal_year AND fp.period = ab.period
          WHERE ab.entity_id = $1::uuid AND fp.period >= 1 AND fp.start_date >= ($2::date - interval '7 months') AND fp.start_date <= $2::date
          GROUP BY fp.start_date),
    sm AS (SELECT fp.start_date::text AS start, COALESCE(sum(x.sold), 0)::bigint AS sold
            FROM (SELECT e.fiscal_year, e.period, sum(e.sold) AS sold FROM (${soldEntriesSql('$1::uuid', { from: "(date_trunc('month', $2::date) - interval '4 months')", to: "(date_trunc('month', $2::date) - interval '1 day')", scope: 'all' })}) e GROUP BY e.fiscal_year, e.period) x /* the months first, then ONE fiscal_period look per month, not one per entry */ /* FIGURE sold.all: the practice months read the SOLD rule at scope 'all' (Overview Sales, Trend, the practice: one figure) */
            JOIN fiscal_period fp ON fp.entity_id = $1::uuid AND fp.fiscal_year = x.fiscal_year AND fp.period = x.period AND fp.period >= 1
            GROUP BY fp.start_date),
${bankLog ? `    bk AS (SELECT l.*, ${require('./bank-rec-log').MOVED_SQL('l', '$1::uuid')} FROM (${require('./bank-rec-log').LATEST_SQL('$1::uuid', null, bankLog === 'end')}) l),
    bka AS (${require('./bank-rec-log').NEWEST_ANY_SQL('$1::uuid')}),
` : ''}    d AS (SELECT row_number() OVER (ORDER BY m.start DESC) AS rn, m.start, COALESCE(sm.sold, 0) AS sales, m.income - m.expense AS profit FROM m LEFT JOIN sm ON sm.start = m.start WHERE m.start < to_char($2::date, 'YYYY-MM') || '-01'),
    q AS (SELECT sum(sales) AS s, sum(income) AS i, sum(expense) AS e, sum(cogs) AS c, count(*) AS n FROM m, qs WHERE m.start >= qs.d::text)
`;
}
/** how many accounts asked for a statement (cash-roles.isAskedForStatement) have entries in the books and no sign-off in the run (`bk`) */
const unsignedSql = (entity) => `(SELECT count(*) FROM ledger_account la WHERE la.entity_id = ${entity} AND la.is_group IS NOT TRUE AND ${require('./bank-statement-file').statementAskedSql('la', entity, true)} AND EXISTS (SELECT 1 FROM journal_line ul JOIN journal_entry ue ON ue.entry_id = ul.entry_id AND ue.entity_id = ul.entity_id WHERE ul.entity_id = ${entity} AND ul.account_id = la.account_id AND NOT ue.is_opening) AND NOT EXISTS (SELECT 1 FROM bk WHERE bk.account_id = la.account_id))`;
/** SPECBAL G2: $4 is the CLIENT's own shop day (the one clock, shop-clock.today of its zone): its cash is the trial balance's figure on that day. The one statement a client's books answer ($1 the client, $2 today, $3 since). The review marks are NOT in it: queries open and entries checked are review-mark's own functions, read per client (markFigures), so the practice and the client's page share one rule. */
function statement(cashRoles, bankLog, keptFiles) {
  return statementWith(bankLog) + `    SELECT $1::uuid AS entity_id,
      ${returnFactsColumns('$1::uuid')},
      (SELECT CASE WHEN count(*) FILTER (WHERE rn BETWEEN 2 AND 4) >= 2 AND avg(sales) FILTER (WHERE rn BETWEEN 2 AND 4) > 0 THEN round((100.0 * (max(sales) FILTER (WHERE rn = 1) - avg(sales) FILTER (WHERE rn BETWEEN 2 AND 4)) / avg(sales) FILTER (WHERE rn BETWEEN 2 AND 4))::numeric, 1) END FROM d)::float8 AS sales_trend_pct,
      (SELECT count(*) FILTER (WHERE rn BETWEEN 2 AND 4) FROM d)::int AS sales_trend_months,
      (SELECT sales FROM d WHERE rn = 1)::bigint AS last_month_sales_minor,
      (SELECT COALESCE(jsonb_agg(jsonb_build_array(start, profit)), '[]'::jsonb) FROM d) AS loss_months, /* ACC-573: the full months that hold entries, practice-health lossFiguresOf counts the run */
      (SELECT s FROM q WHERE n > 0)::bigint AS gross_sales_minor, (SELECT c FROM q WHERE n > 0)::bigint AS gross_cost_minor, /* the quarter's sales and cost of sales: the margin percent is books-report-period's one rule (RC8) */
      (SELECT i - e FROM q WHERE n > 0)::bigint AS profit_quarter_minor,
      (${currencyCountSql('$1::uuid')}) AS currencies,
      (${roleNetSql('$1::uuid', cashRoles, '$4::date')}) AS cash_minor,
      (SELECT count(*)::int FROM journal_entry e, qs WHERE e.entity_id = $1::uuid AND e.posting_date BETWEEN qs.d AND $2::date) AS entries_of,
      ${bankLog ? "(SELECT jsonb_build_object('accounts', count(*), 'rows', COALESCE(jsonb_agg(jsonb_build_object('account_id', account_id, 'period_to', period_to::text, 'statement_to', " + (bankLog === 'end' ? 'statement_to' : 'NULL::text') + ", 'difference_minor', difference_minor, 'currency', currency, 'moved_read', true, 'moved_minor', moved_minor, 'closing_books_minor', closing_books_minor, 'earlier_untied_n', earlier_untied_n, 'earlier_untied_minor', earlier_untied_minor)), '[]'::jsonb), 'any', (SELECT COALESCE(jsonb_agg(jsonb_build_object('account_id', account_id, 'period_to', period_to, 'difference_minor', difference_minor, 'currency', currency)), '[]'::jsonb) FROM bka)" + (keptFiles ? ", 'unsigned', " + unsignedSql('$1::uuid') : '') + ") FROM bk)" : 'NULL::jsonb'} AS bank,
      (SELECT jsonb_build_object('shop', COALESCE((SELECT s.terms FROM books_setting s WHERE s.entity_id = $1::uuid), '{}'::jsonb), 'parties', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', c.customer_identity_id, 'credit_days', c.credit_days)), '[]'::jsonb) FROM customer_list c WHERE c.owner_entity_id = $1::uuid AND c.credit_days IS NOT NULL))) AS terms, /* O60: the customer terms the follow-up ageing needs (finance-terms.daysReaderOf reads them): the shop default and only the customers own credit days, nothing else */
      (${Promises.promisesSql('$1::uuid')}) AS promises, /* the SAME promises the owner cash view counts */
      (SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.created_at, p.item_id), '[]'::jsonb) FROM (${require('./books-open-items').rowsSql('$1::uuid')}) p) AS items, /* l16-scale: the OPEN documents only (books-open-items.rowsSql), never every row ever written */
      (SELECT count(*)::int FROM journal_entry ce WHERE ce.entity_id = $1::uuid AND ${baseline.changedWhere('ce', '$3')}) AS changed_n, /* rank 10: entries posted since the caller check point (created_at), the Day book filter own predicate */
      (SELECT d::text FROM qs) AS quarter_start`;
}

/* YEAR ON YEAR (Athi 16 Nov): the statement itself lives with the one SOLD rule (books-store.YOY_STATEMENT, MIS A1); the practice only feeds it the dates of yoyDates */
const { YOY_STATEMENT } = require('./books-store');
const { yoyDates, yoyOf } = require('./books-practice-yoy'); /* the dates of the two ranges and the row's year-on-year keys: lib/books-practice-yoy.js (moved, no change of output) */

/* the ONE day arithmetic of the books: books-engines ymd / addDays and books-cashflow day (a day number); the day itself is the shop clock's (the firm's own zone) */
const booksEngines = require('./books-engines');
const CLOCK = require('./shop-clock');
const cashflow = require('./books-cashflow');
const daysBetween = (from, to) => cashflow.day(to) - cashflow.day(from);
const dayOf = (value) => booksEngines.ymd(value);
const addDays = (day, count) => booksEngines.addDays(day, count);

const OVER_DAYS = 14; /* a query waiting longer than this is the practice's `waiting_over_14`; the age is the days since the last message of the thread */
/** a stored figure as a number, null when it is missing */
const num = (value) => (value === null || value === undefined ? null : Number(value));
/** the health figures: what the client's own books said (the statement above sums them); withheld where the figure would mislead: another currency mixed in (never added across), or costs the grant does not show */
function figuresOf(row, today, costsOk, setting) {
  const mixed = Number(row.currencies) > 1;
  const read = (key, needsCosts) => (mixed || (needsCosts && !costsOk) ? null : num(row[key]));
  return {
    sales_trend_pct: read('sales_trend_pct'),
    sales_trend_months: read('sales_trend_months'),
    last_month_sales_minor: read('last_month_sales_minor'),
    gross_margin_pct: read('gross_sales_minor', true) == null ? null : ReportRoles.marginPctOf(row.gross_sales_minor, row.gross_cost_minor, require('./books').packOf(setting).currency), /* ONE-FIGURE RC8: the quarter's sales and cost of sales are read, the percent is the one rule's */
    profit_quarter_minor: read('profit_quarter_minor', true),
    ...health.lossFiguresOf(mixed || !costsOk ? [] : row.loss_months, today),
    cash_minor: mixed ? null : Number(row.cash_minor || 0),
    ...openFiguresOf(row, today, costsOk && !mixed, setting)
  };
}
/** the cash view of a client's open items: the same engine as the cash view (books-cashflow.project, 30 days) over its payable AND receivable items and its cash balance (MONEY-01 A15: a bill due day 10 is no shortfall when a larger debtor pays on day 5). Cheques, the GST payable and recurring bills are not on the practice row, so those stay out and the figure says so in its own reader (practice-health). */
function cashViewOf(row, today, setting, items) {
  return cashflow.project({ asOf: today, days: 30, currency: setting.functional_currency, opening: [{ role: 'bank', code: 'cash', name: 'Cash', balance_minor: Number(row.cash_minor || 0) }], receivable_items: items.filter((x) => x.side === 'receivable'), payable_items: items.filter((x) => x.side === 'payable'), cheques: [], promises: Promises.rowsOf(row.promises, setting.functional_currency), gst: null, names: new Map(), recurring: [], customerDaysOf: require('./finance-terms').daysReaderOf(row.terms), supplierDaysOf: () => null /* the practice row carries the client's CUSTOMER terms only: no supplier days are known here, said here, never guessed */ });
}
/** the receivables over 60 days late (61-90 and 90+) of the client's open items, with the follow-up ageing's total; null ageing when nothing is owed to the client */
function lateReceivablesOf(items, today, setting, terms) {
  const owed = items.filter((item) => item.side === 'receivable');
  const aged = owed.length ? booksEngines.dues(owed, today, 'receivable', { pack: require('./books').packOf(setting), creditDaysOf: require('./finance-terms').daysReaderOf(terms) }).follow.ageing : null; /* nothing owed to the client: the engine answers no ageing; O60: the SAME credit-days reader Collections reads, so dueOf dates the bill the same way */
  const lateKeys = booksEngines.followKeys().slice(-2); /* the engine's follow-up set: its last two bands are the over-60 pair (61-90 and 90+); never spelled here */
  const over = (bucket) => require('./books-keyed-sum').addKeys(bucket, lateKeys); /* the ONE fold */
  const disputed = aged ? over(aged.buckets.disputed) : 0;
  return { over: (aged ? over(aged.buckets.undisputed) : 0) + disputed, disputed, total: aged ? aged.total_minor : 0 }; /* O60: disputed money stays IN (it is still owed and late), named apart, never dropped */
}
/** the same engine reads as the cash view and Who owes whom, over this client's own open items; null (never a guess) when the books are not switched on, the costs are not shown, or an engine refuses the items */
function openFiguresOf(row, today, ok, setting) {
  const none = { cash_days: null, bills_due_30_minor: null, receivables_over60_minor: null, receivables_over60_disputed_minor: null, receivables_over60_share_pct: null };
  if (!ok || !setting || !setting.functional_currency) return none;
  try {
    const items = (row.items || []).map(booksEngines.itemOf);
    const cash = cashViewOf(row, today, setting, items);
    const late = lateReceivablesOf(items, today, setting, row.terms);
    return {
      cash_days: cash.shortfall ? daysBetween(today, cash.shortfall.date) : null,
      bills_due_30_minor: cash.out_minor,
      receivables_over60_minor: late.over,
      receivables_over60_disputed_minor: late.disputed,
      receivables_over60_share_pct: health.shareOf(late.over, late.total)
    };
  } catch (failure) {
    require('./logger').warn('practice: a client open items could not be read', { code: failure && failure.code, why: failure && String(failure.message).slice(0, 160) });
    return none;
  }
}

/** YE-F-07 · ACC-588: what the client owes by return-overdue.returnsOwed, the owner's own answer; `facts` = books-start.returnFactsOf(row) (absent: the month rows alone are known) */
const owedOf = (pack, today, monthRows, facts) => require('./return-overdue').returnsOwed(pack, today, Object.assign({ rows: monthRows }, facts));
/** the oldest overdue period with its dates (the one the Due cell names): { form, label, start, end, due, days_late } | null */
const oldestOverdueOf = (pack, today, monthRows, facts) => owedOf(pack, today, monthRows, facts).overdue[0] || null;
/** how many returns are late and the oldest of them: { n, form, label, due, days_late } | null */
function overdueOf(list) {
  return list.length ? { n: list.length, form: list[0].form, label: list[0].label, due: list[0].due, days_late: list[0].days_late } : null;
}
/** a shop that is not registered owes no return: nothing late, nothing next, and the row says why */
function notRegisteredBas(form, country) {
  return { form, due_date: null, due_in_days: null, last_due_date_passed: null, lodged_known: false, overdue: null, why: 'Not registered for ' + require('./tax-shelf').taxWordOf(country) + ': no return is due.' };
}
/** the latest due day that has passed, on the shop's held period table (a pack with no table: the period 95 days back): the row says a date went by, never that nothing was lodged */
function lastPassed(pack, today, held) {
  const table = require('./books-cashflow-return').returnPeriodsAround(pack, today, held),
    days = table.ok ? table.periods.map((item) => item.due) : [cashflow.returnDueFor(pack, addDays(today, -95), held).due_date];
  const passed = days.filter((due) => due && due < today).sort();
  return passed.length ? passed[passed.length - 1] : null;
}
/** the next return due and the late ones: the pack's own calendar and return-overdue's one answer; never "not lodged": nothing records a lodgement, so a passed date says so */
function basOf(setting, today, monthRows, facts) {
  if (!setting || !setting.country) return { form: null, due_date: null, due_in_days: null, why: 'The books are not switched on.' };
  const pack = require('./books').packOf(setting),
    { held = {}, start } = facts || {},
    owed = owedOf(pack, today, monthRows, facts);
  if (owed.unregistered) return notRegisteredBas(cashflow.returnDueFor(pack, today, held).short, setting.country);
  const { next: now } = require('./return-overdue').nextOpen(pack, today, held, owed.closedOf, start); /* CTY-80: the return that falls due next (a finished period), not the period that holds today */
  const next = now.due_date;
  return { form: now.short, due_date: next, due_in_days: next ? daysBetween(today, next) : null, last_due_date_passed: lastPassed(pack, today, held), lodged_known: false, overdue: overdueOf(owed.overdue), why: next ? null : now.why };
}

/** an asked account with entries and no sign-off: the bank is not reconciled, whatever the signed ones carry (a difference they carry is still said as 'unexplained') */
function withUnsigned(carried, unsigned) {
  if (!unsigned) return carried;
  const words = unsigned === 1 ? 'one bank account is not signed off' : unsigned + ' bank accounts are not signed off';
  return Object.assign(carried, { state: carried.state === 'unexplained' ? 'unexplained' : 'no_run', reconciled_to: null, status: 'not_reconciled' }, carried.state === 'unexplained' ? {} : { why: null, words });
}
/**
 * the bank state of a client as its signed statements carry it: none (nothing signed) · reconciled · unexplained (the difference the statement carried) · no_run (signed, but no month is in an unbroken run from the first bank entry, nothing unexplained). bankfix2: 'unexplained' = NOT reconciled for any reason of the one status (`why`, `words` with {a}).
 * W4-02: the run rule (LATEST_SQL) gives "signed off to"; when it gives nothing and a month IS signed, the newest sign-off's carried difference is read (bank.any, the Bank page's own figure) with the one NO_RUN_WORDS, never "No statement".
 */
function bankOf(bank) {
  const log = require('./bank-rec-log');
  const empty = { state: 'none', reconciled_to: null, unexplained_minor: null, currency: null, by_currency: [] };
  if (!bank) return empty;
  if (!Number(bank.accounts)) {
    if (!(bank.any || []).length) return empty;
    const loose = log.unexplainedOf(bank.any);
    return { state: loose.by_currency.length ? 'unexplained' : 'no_run', reconciled_to: null, unexplained_minor: loose.unexplained_minor, currency: loose.currency, by_currency: loose.by_currency, in_run: false, words: log.NO_RUN_WORDS };
  }
  const sum = log.unexplainedOf(bank.rows); /* the ONE rule, shared with the Bank home (lib/bank-rec-log unexplainedOf): never added across currencies */
  const carried = { state: sum.by_currency.length || sum.status === 'not_comparable' ? 'unexplained' : 'reconciled', reconciled_to: sum.to, unexplained_minor: sum.unexplained_minor, currency: sum.currency, by_currency: sum.by_currency, ...log.statusSlice(sum) /* the ONE status object (state above is derived from it, kept for the callers that read it: health counts, filter chips, the cells) */ };
  return withUnsigned(carried, Number(bank.unsigned) || 0);
}

/** why a figure group is null: `currencies` (more than one currency, never added across) or `costs` (the grant does not show costs); the page says "not shared" only for costs */
function withheldOf(row, costsOk, why) {
  return { costs: costsOk ? null : why, currencies: Number(row.currencies) > 1 ? 'currencies' : null };
}

/** a client's open queries as the row carries them: how many, how many wait on us, the oldest wait, whether it is over OVER_DAYS */
function queriesOf(row) {
  const queries = row.queries || { open: 0, on_us: 0 };
  const oldest = queries.oldest_days == null ? null : Number(queries.oldest_days);
  return { open: Number(queries.open), on_us: Number(queries.on_us), on_client: Number(queries.open) - Number(queries.on_us), oldest_days: oldest, waiting_over_14: oldest == null ? null : oldest > OVER_DAYS };
}
/** XC-1119: the client's country and money from its books, else from its own identity (books off), else null */
function clientCountryOf(setting, identity) {
  const code = (setting && setting.country) || (identity && identity.country);
  return code ? String(code).toUpperCase() : null;
}
const clientCurrencyOf = (setting, identity) => (setting && setting.functional_currency) || (identity && identity.currency_code) || null;
/** who the client is and what the books say of themselves: the grant's role, the country and currency, whether the books are on */
function whoOf(row, grant) {
  const setting = row.setting;
  const country = clientCountryOf(setting, row.identity);
  return {
    entity_id: row.entity_id, name: grant.grantor_name || null, role: grant.preset, grant_id: grant.grant_id,
    country, currency: clientCurrencyOf(setting, row.identity), books_on: !!(setting && setting.enabled),
    pack_missing: require('./no-pack-words').missingFor(country) /* XC-1119: the one sentence, so the list never shows "not enough books yet" for a country we cannot check */
  };
}
/** the grant as the row shows it: when, until when, days left, whether costs are shown */
const grantViewOf = (grant, today, costsOk) => ({ granted_at: grant.granted_at, expires_at: grant.expires_at, ends_in_days: daysBetween(today, dayOf(grant.expires_at)), can_see_costs: costsOk });
/** what holds a client back at year end: the year's own blocker, else the open queries when the year is complete and checked */
const stageBlockerOf = (yearEnd, queries) => (yearEnd ? yearEnd.blocker || (yearEnd.complete && yearEnd.checked && queries.open > 0 ? 'queries' : null) : null);
/**
 * R6 P2-8 (one count, one roof): the quarter the "checked" count is of, NAMED in the pack's own label ("FY27 Q2 (Oct–Dec 2026)"), the same table the overdue label comes from (gst-returns.periodsFor), so the row never says "this quarter"
 * beside an overdue label of another. → { start, end, label } | { start, end: null, label: null } when the pack has no quarter table | null when the client has no quarter yet
 */
function checkedPeriodOf(setting, quarterStart, today, monthRows, facts) {
  if (!quarterStart) return null;
  const start = String(quarterStart).slice(0, 10), none = { start, end: null, label: null, follows: 'quarter' };
  if (!setting || !setting.country) return none;
  const pack = require('./books').packOf(setting);
  const late = today ? oldestOverdueOf(pack, today, monthRows, facts) : null; /* item8: when a return is overdue the count FOLLOWS the oldest overdue period (lib/return-overdue), the same one the Due cell names */
  if (late) return { start: late.start, end: late.end, label: late.label, follows: 'overdue' };
  const table = require('./books-period').periodsOfYear(pack, require('./books-engines').packs().fiscalYearOf(start, pack), 'quarterly'); /* FIN-174: the one period table */
  const item = table.ok ? table.periods.find((one) => one.start <= start && start <= one.end) : null;
  return item ? { start: item.start, end: item.end, label: item.label, follows: 'quarter' } : none;
}
/** FW4-09: the day the client's books are owed from (RW-05, the SAME day the owner's To do reads), pure on the firm's row */
const owedFromOfRow = (row) => (require('./books-start').owedFromIn(Object.assign({}, row.setting, { timezone: (row.identity || {}).timezone }), row.books_start, row.gov) || {}).day;

/** ACC-588: what "which return is late, which is next" is read from, as the columns of a per-client statement (no apostrophe or semicolon in a comment inside SQL: readBatch counts them) */
const returnFactsColumns = (shop) => `(SELECT to_jsonb(s) FROM (SELECT country, fy_start_month, functional_currency, enabled, enabled_at, to_jsonb(books_setting) -> 'live_from' AS live_from, to_jsonb(books_setting) -> 'moved_in_until' AS moved_in_until FROM books_setting WHERE entity_id = ${shop}) s) AS setting,
      (SELECT jsonb_build_object('fy_start_month', fy_start_month, 'setup_source', setup_source, 'registered_on', tax_registration->>'registered_on', 'created', to_char(minted_at, 'YYYY-MM-DD'), 'tax_registration', tax_registration) FROM entity_governance WHERE entity_id = ${shop}) AS gov,
      (SELECT to_jsonb(i) FROM (SELECT display_name, country, currency_code, timezone, gstn, policy_flags->>'gst_registration' AS reg_type FROM identities WHERE identity_id = ${shop}) i) AS identity,
      (SELECT jsonb_build_object('fiscal_year', f.fiscal_year, 'period', f.period, 'start_date', f.start_date::text) FROM fiscal_period f WHERE f.entity_id = ${shop} AND f.period >= 1 AND EXISTS (SELECT 1 FROM journal_entry j WHERE j.entity_id = f.entity_id AND j.fiscal_year = f.fiscal_year AND j.period = f.period) ORDER BY f.fiscal_year, f.period LIMIT 1) AS books_start,
      (SELECT COALESCE(jsonb_agg(jsonb_build_object('fiscal_year', f.fiscal_year, 'period', f.period, 'end_date', f.end_date::text, 'status', f.status, 'reason', f.reason)), '[]'::jsonb) FROM fiscal_period f WHERE f.entity_id = ${shop} AND f.period >= 1) AS month_rows,
      ${taxCloseRefsSql(shop)} AS close_refs`;

/** the period codes a tax close of this pack's return names */
function closesOf(refs, pack, mark = '') {
  const head = mark + 'gstclose:' + ((pack.returns && pack.returns.id) || '') + ':';
  return new Set((refs || []).filter((ref) => String(ref).startsWith(head)).map((ref) => String(ref).slice(head.length)));
}

/** ACC-588: a row of those columns → { start, registration, held, closes } for return-overdue.returnsOwed, or null when the books name no country */
function returnFactsOf(row) {
  const setting = row && row.setting;
  if (!setting || !setting.country) return null;
  const pack = require('./books').packOf(setting),
    identity = row.identity || {},
    said = (row.gov || {}).tax_registration || null;
  return {
    start: owedFromOfRow(row),
    registration: require('./country-setup').registrationOf({ country: identity.country, number: identity.gstn, scheme: identity.reg_type, tax_registration: said }),
    held: require('./country-asks').returnQueryOf(said ? said.asked : null, {}, pack),
    closes: closesOf(row.close_refs, pack),
    nil: closesOf(row.close_refs, pack, 'nil:')
  };
}
/** FW4-09: where the "checked" quarter starts: the row's quarter start, or the day its books begin when that is LATER (a client whose books begin 1 Oct is not checked against Jul–Sep). ONE start for the label and the window: shape and the marks read both through here */
function checkedFromOf(row) {
  const start = String(row.quarter_start || ''), own = start ? owedFromOfRow(row) : null; /* both are 'YYYY-MM-DD' text already: compared as text, no day cut */
  return own && own > start ? own : row.quarter_start;
}
/** a client's practice row: who, health, queries, return due, checks, bank, grant, what changed — and the derived to_check, year end, stage, blocker and action count */
function shape(row, grant, looked, today, since) {
  const costsOk = require('./practice-rollup').costsFor(grant);
  const owedFrom = owedFromOfRow(row); /* RW-05: the SAME day the owner's To do reads (books-start.owedFromOf): a client set up today is not late for a quarter before it */
  row = Object.assign({}, row, { month_rows: require('./books').markBeforeBooks(row.month_rows, owedFrom) }); /* E3 · PATTERN-A: one rule for months before the books start (lib/books-start: the switch-on day or the first entry month, the earlier) */
  const figures = figuresOf(row, today, costsOk, row.setting);
  const verdict = health.statusOf(figures);
  const out = Object.assign(whoOf(row, grant), {
    health: Object.assign({ status: verdict.status, words: health.WORDS[verdict.status], reasons: verdict.reasons, codes: verdict.codes }, figures),
    queries: queriesOf(row),
    bas: basOf(row.setting, today, row.month_rows, returnFactsOf(row)),
    months_unlocked: require('./books').monthsNotLocked(row.month_rows, today),
    checked: { n: Number(row.entries_checked || 0), of: Number(row.entries_of || 0), period: row.checked_period !== undefined ? row.checked_period : checkedPeriodOf(row.setting, checkedFromOf(row), today, row.month_rows, returnFactsOf(row)) }, /* R6 P2-8: the quarter this count is of, named */
    bank: bankOf(row.bank),
    grant: grantViewOf(grant, today, grant.can_see_costs === true), /* what the CLIENT shared, whoever reads */
    last_look: looked || null,
    changed: { n: Number(row.changed_n || 0), since: since ? since.at : null, never: since ? since.never : true } /* rank 10: entries posted since THIS person last said checked (never = no act yet: counted from the start of the grant) */
  });
  out.to_check = Math.max(0, out.checked.of - out.checked.n); /* the server's subtraction (entries this quarter without a clear mark); the FY Checked stage waits for the 0c coverage read */
  out.year_end = health.yearEndOf(row.month_rows, out.bank, today, row.fy_cover);
  out.stage = health.stageOf(out);
  out.stage_blocker = stageBlockerOf(out.year_end, out.queries);
  out.health.withheld = withheldOf(row, costsOk, require('./practice-rollup').hiddenWhy(grant));
  out.action_count = health.actionOf(out);
  return out;
}

const PAGE_MAX = require('./bounds').LIMIT_MAX, PAGE_DEFAULT = 50; /* the contract's own limit maximum (bounds.LIMIT_MAX): a limit the schema admits is honoured, never silently halved (PRAC150: limit=200 answered 100 rows) */
/** the page when NOTHING was asked: page 1 at the contract maximum, from the ONE shared reader (lib/page-limit.firstPageOf) */
function firstPage(query) {
  const pg = require('./page-limit').firstPageOf(query, PAGE_MAX, PAGE_MAX);
  return { page: pg.page, limit: pg.limit };
}
/** the page asked: { page, limit } from the query words, or null (no page words = the whole list, as before, so the current web keeps working); limit is capped at PAGE_MAX on the server */
function pageAsked(query) {
  if (!query || (query.page === undefined && query.limit === undefined)) return null;
  const whole = (v, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 1 ? n : d; };
  return { page: whole(query.page, 1), limit: Math.min(whole(query.limit, PAGE_DEFAULT), PAGE_MAX) };
}
/**
 * the answer's page of a worst-first list: the band is over ALL the clients (counted once, here, from the same rows the order needs: the verdict of a client
 * needs its own books' figures, so there is no cheaper pass that sorts correctly), `clients` is the page. No page asked → every client, the old answer.
 */
function pageOf(all, asked, bandOpts) {
  const band = health.bandOf(all, bandOpts);
  if (!asked) return { band, clients: all, paging: { total: all.length, page: 1, limit: all.length, has_more: false } };
  const from = (asked.page - 1) * asked.limit;
  return { band, clients: all.slice(from, from + asked.limit), paging: { total: all.length, page: asked.page, limit: asked.limit, has_more: from + asked.limit < all.length } };
}
/** the firm's grants read, bound to the firm's own id (boundRead): every grant the firm holds, with the grantor's name, the last look of this person, the check point, whether the firm trades itself, its country and whether the role columns exist */
function grantsRead(execute, firm, opts, baselineReady) {
  return boundRead(execute, firm, `SELECT g.grant_id, g.grantor_entity::text AS grantor_entity, g.grantee_entity, g.preset, g.can_see_costs, g.granted_at, g.expires_at, g.revoked_at,
        (SELECT display_name FROM identities WHERE identity_id = g.grantor_entity) AS grantor_name,
        (SELECT max(l.at) FROM books_access_log l WHERE l.grantee_entity = g.grantee_entity AND l.grantor_entity = g.grantor_entity AND l.actor_identity_id = $2::uuid AND l.route_pattern <> $3::text AND l.outcome = 'allowed') AS last_look,
        ${baseline.checkPointSql(baselineReady, 'g')} AS check_seen_to, /* rank 10: this person, real allowed looks only - the list read, other staff and refused looks never count */
        ${require('./people').ownTradeSql('$1::uuid')} AS own_trade, /* the ONE test (lib/people ownTradeSql): the firm's own job chits are not a trade */
        (SELECT country FROM identities WHERE identity_id = $1::uuid) AS firm_country,
        (SELECT timezone FROM identities WHERE identity_id = g.grantor_entity) AS grantor_timezone, (SELECT country FROM identities WHERE identity_id = g.grantor_entity) AS grantor_country,
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'books_access_log' AND column_name = 'preset') AS role_columns,
        ${grants.stateColumnsSql('g')} /* last in the list: the one row-state rule sits right above the FROM it applies to (readers-one-rule reads the 900 characters before it) */
      FROM books_access_grant g WHERE g.grantee_entity = $1::uuid ORDER BY g.granted_at DESC`, [firm, (opts && opts.actor) || null, baseline.LIST_READ]);
}
/**
 * ONE row per client, chosen among the LIVE grants only (newest first): an ended or run-out grant on the same client never hides the live one.
 * ⭐ ASSIGN-1: the live test AND the assignment test are grants.liveAmong's (the list twin of finalOutcome, never verdictOf called here): under switch `assigned` a client the caller does not hold is left out of every row, total and count (the partner, the owner, sees all).
 * → { live: Map(grantor → row), ended: clients whose access has run out (an unassigned client is NOT ended) }
 */
async function chooseLive(transaction, rows, roles, request) {
  const mine = rows.filter((row) => roles.includes(row.preset));
  const seen = new Set(mine.map((row) => row.grantor_entity));
  const { live: standing, kept } = await grants.liveAmong(transaction, mine, request);
  const live = new Map();
  for (const row of kept) if (!live.has(row.grantor_entity)) live.set(row.grantor_entity, row);
  return { live, ended: seen.size - new Set(standing.map((row) => row.grantor_entity)).size };
}
/**
 * the holder column: who holds each kept client (grants.liveAmong's sibling read, ONE statement per role), whatever the firm's switch says (A1, 18 Nov: who holds is not the same fact as "staff see only theirs").
 * → null (no client kept) | Map(grantor → [{ actor_id, name }])
 */
async function holdersOf(transaction, firm, kept) {
  if (!kept.length) return null;
  const register = require('./assign-register');
  const out = new Map();
  for (const role of [...new Set(kept.map((row) => row.preset))]) {
    const holderRead = await register.holdersAmong(transaction, { plug: 'client', entity_id: firm, members: kept.filter((row) => row.preset === role).map((row) => String(row.grantor_entity)), role });
    holderRead.holders.forEach((holder, subject) => out.set(subject, holder));
  }
  return out;
}
/** a row reached only through a role the seat does not hold (W12: the accountant seat on an auditor grant) is read only */
const readOnlyOf = (grant, seats) => !(seats || []).includes(grants.roleOf(grant.preset));
/** the clients of this answer, each grant marked when THIS person's seat hides costs (SEC-219: a named person is shown them only when the door says so). The stored-health refresh and the paged read have no ceiling (REQ) */
function keptFor(allowed, opts) {
  const given = opts || {};
  const blind = !!given.actor && given.sees_costs !== true;
  const rows = given.uncapped ? allowed : allowed.slice(0, MAX_CLIENTS);
  return { blind, kept: blind ? rows.map((row) => Object.assign({}, row, { reader_blind: true })) : rows };
}
/** the firm's live clients in ONE transaction: the grants, the clients kept (up to MAX_CLIENTS), one log row per client the answer names, the check points */
async function readLiveClients(firm, opts, roles, baselineReady) {
  const request = { owner: !!(opts && opts.owner), manager: !!(opts && opts.manager), actor: opts && opts.actor, actor_name: opts && opts.actor_name, pattern: baseline.LIST_READ, method: 'GET', listed: true, query_shape: null };
  return grants.asEntity(firm, async (transaction) => {
    const execute = transaction.query.bind(transaction);
    const rows = (await grantsRead(execute, firm, opts, baselineReady)).rows;
    const { live, ended } = await chooseLive(transaction, rows, roles, request);
    const allowed = [...live.values()];
    const { blind, kept } = keptFor(allowed, opts);
    kept.forEach((row) => grants.tooMany(firm, row.grantor_entity));
    const withRole = rows.length > 0 && rows[0].role_columns === true; /* b866 run? asked in the grants read itself (same as grants.roleColumnsReady, no probe trip); with no grant row nothing is logged */
    if (kept.length && !(opts && opts.noLog)) await grants.writeLogRows(transaction, withRole, kept, firm, request, { status: 200, outcome: 'allowed' });
    const checkPoints = new Map(rows.filter((row) => row.check_seen_to).map((row) => [String(row.grantor_entity), { seen_to: row.check_seen_to }])); /* rank 10: the caller's check points ride the grants read above (no extra trip) */
    const holders = await holdersOf(transaction, firm, kept);
    return { blind, kept, holders, checkPoints, truncated: allowed.length > kept.length, ended, own_trade: rows.some((row) => row.own_trade === true), zone: (rows[0] && rows[0].firm_country) || undefined };
  });
}
/**
 * HOMESPEED (1130): the per-client statements (cash, year on year) went down ONE connection, one client after the other (149 clients = 2.5 s + 1.3 s on a 2-core box: the planner plans each client's text anew). They now go as up to `ways` contiguous slices,
 * each ONE queryAsEach message on its own pool connection, at the same time. Same statement, same binding per client, rows joined in ids order, so the answer is byte for byte the one before; a list under two slices of MIN_SLICE clients stays ONE message (the 1-trip read).
 * Every slice is a read; a client's figures never depended on another client's, so no cross-client snapshot is lost.
 */
const MIN_SLICE = 20;
const PLAN_ONCE = { planOnce: true }; /* db.query.asEach plans the statement once per message, not once per client */
const CASH_SLICES = 6; /* the marks run in 6 slices at once (MARK_SLICES); the cash read runs alone, so it may use the same 6 of the pool of 10 */
const YOY_SLICES = 2; /* the year on year runs WHILE the marks run (6 connections): 6 + 2 stays inside the pool of 10, room left for the page's other reads */
async function eachInSlices(ids, text, paramsOf, ways) {
  const count = Math.max(1, Math.min(ways, Math.floor(ids.length / MIN_SLICE)));
  if (count < 2) return db.query.asEach(ids, text, paramsOf, PLAN_ONCE);
  const size = Math.ceil(ids.length / count);
  const slices = Array.from({ length: count }, (_, i) => ids.slice(i * size, (i + 1) * size)).filter((slice) => slice.length);
  const parts = await Promise.all(slices.map((slice) => db.query.asEach(slice, text, paramsOf, PLAN_ONCE)));
  const rows = [].concat(...parts.map((part) => part.rows));
  return { rows, rowCount: rows.length };
}
/** ACC-468: each client's year-start month through the ONE resolver (books setting, else registration, else the country pack); null when its books are off or none says */
const fiscalStartsOf = (answerRows) => new Map(answerRows.map((row) => {
  if (!(row.setting && row.setting.enabled)) return [String(row.entity_id), null]; /* the row set is develop's: only a client whose books are on has a year on year */
  const country = String((row.setting && row.setting.country) || (row.identity && row.identity.country) || '').trim().toUpperCase();
  const pack = country ? require('./regulation').packFor(country) : null;
  return [String(row.entity_id), require('./books-fy-month').fyMonthOf({ country, setting: row.setting, governance: row.gov, pack })];
}));
const askableOf = (clients, answerRows) => { const fiscalStart = fiscalStartsOf(answerRows); return clients.filter((client) => Number(fiscalStart.get(String(client.entity_id))) >= 1); };
/** the year-on-year rows of the askable clients: the statement of each client whose financial year is known, under its own binding */
async function yoyRowsOf(askable, answerRows, today) {
  const fiscalStart = fiscalStartsOf(answerRows);
  const datesOf = (id) => yoyDates(today, Number(fiscalStart.get(String(id))));
  return askable.length ? eachInSlices(askable.map((client) => client.entity_id), YOY_STATEMENT, (id) => [id].concat(datesOf(id)), YOY_SLICES) : { rows: [] };
}
/** the year on year of each page client whose financial year is known, put on its health; `ahead` = the rows already asked for these same clients (the whole list, started beside the marks), absent = read them now (a page) */
async function addYearOnYear(clients, answerRows, byId, today, ahead) {
  const fiscalStart = fiscalStartsOf(answerRows);
  const askable = askableOf(clients, answerRows);
  const datesOf = (id) => yoyDates(today, Number(fiscalStart.get(String(id))));
  const yearOnYear = ahead ? await ahead : await yoyRowsOf(askable, answerRows, today);
  const yoyById = new Map(yearOnYear.rows.map((row) => [String(row.entity_id), row]));
  clients.forEach((client) => Object.assign(client.health, yoyOf(yoyById.get(String(client.entity_id)), byId.get(String(client.entity_id)), askable.includes(client) ? datesOf(client.entity_id) : null, today)));
}
/** ASSIGN-1: each client carries who holds it, only under switch `assigned` (an empty list = Unassigned, the partner sees it); under `all` the key is absent, the answer is today's byte for byte */
function addHolders(clients, holders) {
  if (holders) clients.forEach((client) => { client.holders = holders.get(String(client.entity_id)) || []; });
}
/** the cash-and-queries rows of the kept clients, one statement per client (none when there are none) */
async function cashRowsOf(ids, bankLog, today, sinceOf, dayFor, keptFiles) {
  if (!ids.length) return { rows: [] };
  return eachInSlices(ids, statement(cashflow.POSITION_ROLES, bankLog, keptFiles), (id) => [id, today, sinceOf(id).at, dayFor(id)], CASH_SLICES);
}
/** the last stages' words (REP-73 B6) from the firm's filing verb: ready to lodge | file, and done */
const stageWords = (verb) => ({ ready: 'Ready to ' + verb, done: (verb === 'lodge' ? 'Lodged' : 'Filed') + " (owner's word)" });
/** XC-1119: the filing verb every client's pack agrees on, else the neutral one; the firm's own country only when it has no client to ask */
function filingVerbOf(clients, firmZone) {
  const words = require('./pack-words');
  const verbs = new Set((clients || []).filter((client) => client.country).map((client) => words.wordsFor(client.country).filingVerb));
  return verbs.size === 1 ? [...verbs][0] : verbs.size === 0 ? words.wordsFor(firmZone).filingVerb : words.wordsFor(null).filingVerb;
}
/** the grant's role and whether this seat may only read it, put on the row's grant */
const withRole = (row, grant, seats) => { row.grant = Object.assign({}, row.grant, { role: grants.roleOf(grant.preset), read_only: readOnlyOf(grant, seats) }); return row; };
/** the ONE per-client computation of the practice rows (shared by the list read and the stored-health refresh, REQ D1): the cash rows, the marks and the year-on-year read-ahead for the live clients */
async function computeCore(live, given, asked, present) {
  const marks = present.review_mark, bankLog = await require('./bank-rec-signoff').bankModeOf(present.bank_rec_log); /* false | true | 'end' (b916: the rows carry statement_to) */
  const today = given.today || CLOCK.today(live.zone);
  const ids = live.kept.map((row) => row.grantor_entity);
  const grantStart = new Map(live.kept.map((row) => [String(row.grantor_entity), row.granted_at]));
  const sinceOf = (id) => baseline.sinceFor(live.checkPoints, id, grantStart.get(String(id)));
  const zoneOfClient = new Map(live.kept.map((row) => [String(row.grantor_entity), { timezone: row.grantor_timezone, country: row.grantor_country }]));
  const dayFor = (id) => given.today || CLOCK.today(zoneOfClient.get(String(id))); /* each client on its OWN shop day; an asked day (a test) holds for all */
  const answer = await cashRowsOf(ids, bankLog, today, sinceOf, dayFor, present.bank_statement_file);
  const yoyAhead = asked ? null : yoyRowsOf(askableOf(live.kept.map((grant) => ({ entity_id: grant.grantor_entity })), answer.rows), answer.rows, today); /* HOMESPEED: no page = the whole list = every client's year on year, which needs only the cash rows, so it runs beside the marks */
  if (yoyAhead) yoyAhead.catch(require('./logger').orElse('year on year not read ahead — raised where it is awaited', null, 'debug')); /* a failure is raised where it is awaited (addYearOnYear), never as an unhandled rejection while the marks run */
  if (marks) await withMarks(answer.rows, today);
  const byId = new Map(answer.rows.map((row) => [String(row.entity_id), row]));
  return { today, sinceOf, answer, byId, yoyAhead };
}
/** practice(firm, { roles (usable: decide the clients), seats (held: decide the order and read_only), today, actor, actor_name, owner (the firm's owner sees every client; absent = not the owner), manager, query }) → { rule, today, band, clients (the page), total, page, limit, has_more, truncated, ended } */
async function practice(firm, opts) {
  const given = opts || {}; /* the caller's options, none = {} */
  const roles = given.roles || [grants.AUDITOR];
  const present = await require('./schema').hasTables(['review_mark', 'bank_rec_log', 'bank_statement_file', baseline.TABLE]); /* ONE probe for the three optional tables */
  const stored = require('./practice-rollup-read'); /* the stored client health pages the list when the request asks with its words and b955 has run */
  const bank = require('./books-practice-bank'); /* ACC-675: bank_books=1 is read over every live client, so the list is then the live one */
  if (stored.wanted(bank.storedWords(given.query)) && (await stored.readyForHybrid())) return stored.storedPractice(firm, given, roles, present);
  const live = await readLiveClients(firm, opts, roles, present[baseline.TABLE]);
  const asked = pageAsked(given.query); /* a page was asked: the one flag both the year-on-year read-ahead and the paging read */
  const today = given.today || CLOCK.today(live.zone);
  const { served, rest } = await stored.splitFresh(firm, live, given, today, { eachInSlices }); /* A0-13: the clients whose stored row is exactly fresh are served, only the rest are computed */
  const { sinceOf, answer, byId, yoyAhead } = await computeCore(Object.assign({}, live, { kept: rest }), given, asked, present);
  const seats = given.seats || roles; /* the seats HELD decide the order; the roles USABLE decide the clients */
  const seat = health.seatOf(seats);
  const changed = served.size ? await stored.changedOf(live.kept.filter((grant) => served.has(String(grant.grantor_entity))), live, { eachInSlices }) : new Map();
  const rowOf = (grant) => {
    const row = served.get(String(grant.grantor_entity));
    if (!row) return withRole(shape(byId.get(grant.grantor_entity) || { entity_id: grant.grantor_entity, queries: null }, grant, grant.last_look, today, sinceOf(grant.grantor_entity)), grant, seats);
    if (changed.has(String(grant.grantor_entity))) row.changed = changed.get(String(grant.grantor_entity));
    return withRole(row, grant, seats);
  };
  const everyone = live.kept.map(rowOf).sort(seat === 'accountant' ? health.byOldest : health.byUrgency);
  addHolders(everyone, live.holders); /* A1: always (an empty list = Unassigned); a client with no kept row has no key */
  const { band, clients, paging } = pageOf(everyone, asked || firstPage(given.query), { seat }); /* PG-5: nothing asked = the first page of PAGE_MAX (the web follows has_more), never every client */
  const verb = filingVerbOf(everyone, live.zone); /* REP-73 B6 + XC-1119: the last stages' words from the CLIENTS' packs (lodge · file); clients under different verbs get the neutral word, never the firm's country for all */
  await addYearOnYear(clients.filter((client) => !served.has(String(client.entity_id))), answer.rows, byId, today, yoyAhead); /* a served row carries its year on year from the refresh */
  const bankPart = await bank.addTo(given.query, live, today, clients, eachInSlices, CASH_SLICES);
  return { ...bankPart, rule: health.RULE, words: stageWords(verb), today, band, clients, total: paging.total, page: paging.page, limit: paging.limit, has_more: paging.has_more, truncated: live.truncated, ended: live.ended, own_trade: live.own_trade, ...require('./practice-rollup').staleSummary(clients) };
}
module.exports = { bankOf, unsignedSql, returnFactsColumns, returnFactsOf, stageWords, readLiveClients, computeCore, addYearOnYear, checkedPeriodOf, checkedFromOf, oldestOverdueOf, eachInSlices, practice, addHolders, chooseLive, readOnlyOf, yoyOf, withMarks, markFigures, YOY_STATEMENT, yoyDates, pageOf, pageAsked, firstPage, PAGE_MAX, shape, statement, figuresOf, basOf, bankOf, filingVerbOf, whoOf, MAX_CLIENTS };
