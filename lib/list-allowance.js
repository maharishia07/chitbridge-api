'use strict';
// @stage tested
/**
 * lib/list-allowance.js — the GET list-shaped routes that are NOT a growing list (one record, a summary, a fixed vocabulary), each with its reason.
 * OWNS      ALLOWED: 'routes-file.js /path-in-router' -> why it is not a growing list (moved out of tests/list-paging-guard.test.cjs, 26 Nov 2026, so the API register's
 *           paged_read column (lib/paged-read.js) and the guard read ONE list and never two)
 * CALLED BY tests/list-paging-guard.test.cjs · lib/paged-read.js
 * OWNER     cb-speed
 * RISK      plain
 * CARD      28-platform-and-operations/api-standard
 * FLOW      a route's file + path -> reasonFor() -> ALLOWED[key] -> the reason, or undefined (then a list read must page)
 */
const ALLOWED = {
  'work.js /list': 'paged inside lib/work-rows (page and limit, clamped to PAGE_MAX, with a total); the route only names the output keys (API-8 #522)',
  'adopt.js /:chit_id': 'one chit',
  'chits.js /:chit_id': 'one chit and its lines',
  'chits.js /:chit_id/diagnosis': 'one chit\'s diagnosis',
  'service.js /:chit_id': 'one service chit',
  'crm.js /parties/:id': 'one party',
  'definitions.js /:id': 'one definition and its versions',
  'entities.js /constitutions': 'the fixed constitution vocabulary of the installation',
  'assist.js /regions': 'the fixed region vocabulary (region_layer)',
  'schemas.js /fields': 'the shop\'s field dictionary — bounded by its schema',
  'connectors.js /:actorId/provisioning': 'one connector\'s provisioning',
  'till.js /snapshot': 'one counter\'s snapshot (its own round-trip budget, round-trips-till)',
  'till.js /summary': 'one day\'s summary',
  'till.js /verify': 'the counter\'s sign-in check',
  'folders.js /:id/metrics': 'one folder\'s metrics',
  'testing.js /report': 'one report document over the whole board',
  /* W1-PLAT (LIM2): not growing lists — a summary, a graph, one record's rows, a fixed vocabulary */
  'assist.js /penetration': 'a summary by locality (orders per locality), not a list',
  'books.js /trial-balance': 'one row per account — bounded by the chart',
  'books.js /bank/rail': 'one range\'s bank-vs-rail reconciliation summary',
  'books.js /periods': 'the year\'s periods — twelve rows',
  'books.js /fx-revalue': 'one revaluation proposal',
  'chits.js /rollup': 'grouped sums over my chits — one row per group',
  'chits.js /unread': 'the unread ids for the badge — ids only',
  'chits.js /:chit_id/disputes': 'one chit\'s disputes',
  'chits-trace.js /:id/children': 'one chit\'s children',
  'chits-trace.js /:id/trace': 'one chit\'s trace graph',
  'chits-trace.js /trace/by-batch': 'one batch\'s reconstructed graph',
  'chits-trace.js /trace/networks': 'the networks I trace in — a small vocabulary',
  'entities.js /routing/preview': 'one entity\'s routing summary (its read steps sit beside this route since the split)',
  'entities.js /populations': 'the fixed population vocabulary',
  'folders-totals.js /reconcile': 'one reconciliation summary',
  'folders-totals.js /mis': 'the folders\' MIS summary',
  'integrations.js /reconcile': 'one range\'s books-vs-connector reconciliation summary',
  'network-design.js /availability': 'one availability question across the network\'s members',
  'products.js /:id/versions': 'one product\'s versions',
  'products.js /lists': 'the Product Lab\'s tick-and-grey: what the shop sells beside the blueprint lists (a vocabulary)',
  'relationships.js /scorecard/:entity_id': 'one counterparty\'s scorecard',
  'simulator.js /content': 'the simulator\'s fixed content tables',
  'tax.js /ledger': 'one month\'s tax ledger',
  'testing.js /stale': 'a summary of stale items',
  'testing.js /coverage': 'the coverage summary',
  'testing.js /reliability': 'the reliability summary',
  'till.js /worth-an-offer': 'a computed shortlist (sixty at most)',
  'till.js /stock': 'the counter\'s stock balances — one object keyed by item',
};

/**
 * The reverse list (REQ-1133, 3 Dec): GET routes that DO answer a growing list, but through a lib the page scan cannot follow (the handler only calls misOverview.read(..) and the paging sits in that lib).
 * They are counted as failing (cause unproven_unasked) until the lib is read through lib/page-limit where the scan can see it, then the key goes. Before the scan resolved callees by module + name these eight were only
 * flagged by a name collision with another lib's `read`; listed by hand here so fixing the scan does not hide them.
 */
const LISTS_BEHIND_A_LIB = {
};

/**
 * Lists the scan cannot follow (the handler only calls P().listLoans(..)) that ARE bounded when nothing is asked: each names its default, its maximum, the lib file and the text that proves it.
 * tests/list-bounded-behind-lib-1133.test.cjs reads each lib file for its proof text, so a claim cannot outlive the paging it names (REQ-1133, 3 Dec).
 */
const BOUNDED_BEHIND_A_LIB = {
  'books.js /dues': { default: 100, max: 200, file: 'routes/books.js', proof: 'pageLimit.firstPageOf(req.query, DUES_PAGE_DEFAULT, DUES_PAGE_MAX)', why: 'duesRoute cuts ONE page of parties after the seat\'s cut (PG-1): 100 when nothing is asked, 200 at most; the totals beside it stay the whole set\'s' },
  'books.js /bank/statement-files': { default: 50, max: 200, file: 'lib/bank-statement-page.js', proof: 'const DEFAULT_LIMIT = 50;', why: 'bank-statement-page.list answers one page of kept files, newest first (PG-4): 50 when no limit is asked, 200 at most (bounds.LIMIT_MAX), never the whole box' },
  'books.js /loans': { default: 100, max: 500, file: 'lib/books-period.js', proof: 'limit: (query || {}).limit || store.PAGE_DEFAULT }, store.PAGE_DEFAULT, store.PAGE_MAX)', why: 'listLoans reads pageArgs with a limit that falls back to the default: one page of 100, at most 500, total beside' },
  'books.js /move-in/imports': { default: 20, max: 20, file: 'lib/move-in-proof.js', proof: 'ORDER BY created_at DESC LIMIT ${LIST_MAX}', why: 'the latest imports with their proofs: the statement itself reads at most LIST_MAX (20), newest first' },
  'books.js /overview': { default: 12, max: 12, file: 'lib/books-mis.js', proof: 'const BARS = 12;', why: 'a fixed-shape summary: its longest arrays are the 12 month bars and profit_by_month[12] (barSpans(today, BARS)), whatever the books hold' },
  'books.js /cashflow': { default: 7, max: 90, file: 'lib/books-cashflow.js', proof: 'const HORIZONS = [7, 30, 60, 90];', why: 'the series is one row per day of the horizon: 7 when nothing is asked, 90 at most (any other ?days is a 400 BOOKS_BAD_REQUEST)' },
  /* R6 (19 Dec 2026, paged-reads-1219): lists that answer one default page behind a lib the scan cannot follow; each proof text is read from its lib by tests/list-bounded-behind-lib-1133.test.cjs */
  'books-actions.js /books-actions': { default: 25, max: 100, file: 'lib/books-action-queue.js', proof: 'pageLimit.limitOf(query.limit, 25, MAX_PAGE)', why: 'queueAsked cuts the action queue to one page: 25 when nothing is asked, 100 at most' },
  'flags.js /flags': { default: 50, max: 200, file: 'lib/private-flag.js', proof: 'parseInt(options.limit, 10) || 50, 1), MAX_IDS)', why: 'listAsked cuts the open flags to one page: 50 when nothing is asked, MAX_IDS (200, lib/review-mark) at most' },
  'books-grants.js /log': { default: 50, max: 200, file: 'lib/books-grant-looks.js', proof: 'pager.limitOf(limit, 50, 200)', why: 'looksPage answers one page of the access log (limit + 1 rows, a cursor): 50 when nothing is asked, 200 at most' },
  'books.js /bank/rules': { default: 200, max: 500, file: 'lib/bank-rules.js', proof: 'Math.min(MAX_PAGE, Math.max(1, Number.parseInt((query || {}).limit, 10) || DEFAULT_PAGE))', why: 'Rules.read cuts the payee rules to one page: DEFAULT_PAGE 200 when nothing is asked, MAX_PAGE 500 at most' },
  'entities.js /search': { default: 10, max: 20, file: 'lib/business-search.js', proof: 'Math.min(MAX_LIMIT, Math.max(1, Math.floor(Number(asked)) || DEFAULT_LIMIT))', why: 'the search answers at most MAX_LIMIT (20) matches, DEFAULT_LIMIT (10) when nothing is asked' },
  'till.js /invoice-lease/report': { default: 20, max: 100, file: 'lib/invoice-lease.js', proof: 'Math.min(REPORT_LEASE_MAX, Math.max(1, Math.floor(Number(query && query.limit)) || REPORT_LEASE_LIMIT))', why: 'reportFor pages the leases: REPORT_LEASE_LIMIT 20 when nothing is asked, REPORT_LEASE_MAX 100 at most' },
  'work.js /list': { default: 50, max: 100, file: 'lib/work-rows.js', proof: 'Math.max(1, Math.min(PAGE_MAX, Math.floor(Number(o.limit)) || PAGE_DEFAULT))', why: 'the work list is one page of the rows: PAGE_DEFAULT 50 when nothing is asked, PAGE_MAX 100 at most' },
  'books.js /ledger/:account': { default: 500, max: 500, file: 'lib/books-daybook.js', proof: 'pageLimit.limitOf(query.limit, store.PAGE_MAX, store.PAGE_MAX)', why: 'pageQ cuts the ledger to one keyset page (limit + after cursor): store.PAGE_MAX (500) lines when nothing is asked, 500 at most; the page keys (limit, next) ride on the answer, and ?entries= takes at most PAGE_MAX ids' },
  'books-grants.js /practice': { default: 200, max: 200, file: 'lib/books-practice.js', proof: 'pageOf(everyone, asked || firstPage(given.query), { seat })', why: 'practice cuts the firm client list to one page: firstPage (PAGE_MAX, bounds.LIMIT_MAX 200) when nothing is asked, 200 at most; total and has_more ride on the answer, and the band stays the whole set\'s' },
};

/** the key a route is allowed under: its routes file's name and its path inside that router (the register's full path ends with it) */
const reasonFor = (file, fullPath) => {
  const base = String(file).replace(/^.*[\/]/, '');
  const hit = Object.keys(ALLOWED).find((key) => key.startsWith(base + ' ') && String(fullPath).endsWith(key.slice(base.length + 1)));
  return hit ? ALLOWED[hit] : null;
};
/** the reason a route is a list behind a lib the scan cannot follow, or null */
const listBehindLib = (file, fullPath) => {
  const base = String(file).replace(/^.*[/]/, '');
  const hit = Object.keys(LISTS_BEHIND_A_LIB).find((key) => key.startsWith(base + ' ') && String(fullPath).endsWith(key.slice(base.length + 1)));
  return hit ? LISTS_BEHIND_A_LIB[hit] : null;
};
/** the proven-bounded entry of a list behind a lib, or null */
const boundedBehindLib = (file, fullPath) => {
  const base = String(file).replace(/^.*[/]/, '');
  const hit = Object.keys(BOUNDED_BEHIND_A_LIB).find((key) => key.startsWith(base + ' ') && String(fullPath).endsWith(key.slice(base.length + 1)));
  return hit ? BOUNDED_BEHIND_A_LIB[hit] : null;
};
module.exports = { ALLOWED, LISTS_BEHIND_A_LIB, BOUNDED_BEHIND_A_LIB, reasonFor, listBehindLib, boundedBehindLib };
