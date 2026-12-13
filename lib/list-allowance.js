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
  'entities.js /usage': 'one entity\'s usage summary',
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
  'books.js /party/:id/statement': 'one party\'s statement over a date range — its lines carry a running balance a page would break (keyset later, as /ledger)',
  'books.js /trial-balance': 'one row per account — bounded by the chart',
  'books.js /bank/rail': 'one range\'s bank-vs-rail reconciliation summary',
  'books.js /year/:fy/status': 'one year\x27s status — the year\x27s twelve month rows are read for closed_with, the answer is one object',
  'books.js /periods': 'the year\'s periods — twelve rows',
  'books.js /fx-revalue': 'one revaluation proposal',
  'chits.js /rollup': 'grouped sums over my chits — one row per group',
  'chits.js /unread': 'the unread ids for the badge — ids only',
  'chits.js /:chit_id/disputes': 'one chit\'s disputes',
  'chits-trace.js /:id/children': 'one chit\'s children',
  'chits-trace.js /:id/trace': 'one chit\'s trace graph',
  'chits-trace.js /trace/by-batch': 'one batch\'s reconstructed graph',
  'chits-trace.js /trace/networks': 'the networks I trace in — a small vocabulary',
  'entities.js /routing': 'one entity\'s routing summary',
  'entities.js /populations': 'the fixed population vocabulary',
  'entities.js /mis': 'one entity\'s MIS summary',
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
  'books.js /cashflow': { default: 7, max: 30, file: 'lib/books-cashflow.js', proof: 'const HORIZONS = [7, 30];', why: 'the series is one row per day of the horizon: 7 when nothing is asked, 30 at most (any other ?days is a 400 BOOKS_BAD_REQUEST)' }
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
