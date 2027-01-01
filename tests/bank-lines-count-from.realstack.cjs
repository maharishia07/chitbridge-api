'use strict';
/* HAND, written before any run. The statement list says per account the first day a line of it can be booked (accounts[].lines_count_from), and the sign-off waits on nothing that ended before it: the two are one helper.
 *   plain shop, books start 1 Sep                                       list 2026-09-01 = the sign-off's day
 *   a moved-in shop: switched on back to 1 Jul, its own books from 1 Sep   list 2026-07-01 = the sign-off's day, while books_start (the shop's own books) stays 2026-09-01
 *   savings opened with a balance on 1 Oct                                list 2026-10-01 = the sign-off's day; cheque stays 2026-09-01
 *   node tests/bank-lines-count-from.realstack.cjs [--capture F] (F: the list's answers, for tools/api-allowlist.cjs) */
const fs = require('fs');
/* statements sent to the database, counted while `counting`: patched before the app connects (lib/dbwatch keeps the method it finds on each connection) */
const pg = require('pg'), plain = pg.Client.prototype.query;
let queries = 0, counting = false;
pg.Client.prototype.query = function (...args) { if (counting) queries += 1; return plain.apply(this, args); };
const H =require('./lib/honeycomb-shop.cjs').honeycomb('from', 5);
const Capture = require('./support/books-capture.cjs');

const ROUTE = 'GET /api/books/bank/statement-files';
const captured = {};
const listOf = async (M) => {
  const got = await H.call(M.own, 'GET', '/api/books/bank/statement-files?accounts=' + M.acct.cheque + ',' + M.acct.savings + '&months=12&to=2026-12&asOf=2026-12-31&limit=25');
  captured[ROUTE + '|lines-count-from-' + (Object.keys(captured).length + 1)] = { route: ROUTE, status: got.status, type: 'application/json', body: got.body };
  return got.body;
};
const rowOf = (list, code) => list.accounts.filter((one) => String(one.code) === String(code))[0] || {};
/** what the sign-off itself reads for the account of that row */
const signOffDay = (M, row) => H.withEntity(M.id, (h) => require('../lib/bank-rec-signoff').linesCountFrom(h, M.id, { account_id: row.account_id }));
const both = async (M, list, code) => [rowOf(list, code).lines_count_from, await signOffDay(M, rowOf(list, code))];

H.run(async () => {
  const P = await H.shopOf('p');
  await H.keep(P, P.acct.cheque, '2026-09-01', '2026-09-30', 1000000, 0);
  counting = true;
  const first = await listOf(P);
  counting = false;
  console.log('queries of one statement list: ' + queries);
  H.is('plain shop: one day, both places', await both(P, first, P.acct.cheque), ['2026-09-01', '2026-09-01']);

  const M = await H.shopOf('v');
  await H.withEntity(M.id, (h) => h.query("UPDATE books_setting SET live_from = enabled_at, enabled_at = '2026-07-01T02:00:00Z' WHERE entity_id = $1", [M.id]));
  await H.keep(M, M.acct.cheque, '2026-09-01', '2026-09-30', 1000000, 0);
  const moved = await listOf(M);
  H.is("moved-in shop: the sign-off's day, both places", await both(M, moved, M.acct.cheque), ['2026-07-01', '2026-07-01']);
  H.is("moved-in shop: books_start stays the day of the shop's own books", moved.books_start, '2026-09-01');

  const S = await H.shopOf('s');
  await H.post(S, 'savings opened 1 Oct', '/opening', { rows: [{ code: S.acct.savings, dr_minor: 200000 }, { code: S.acct.capital, cr_minor: 200000 }], date: '2026-10-01', client_ref: 'late-' + H.RUN });
  await H.keep(S, S.acct.savings, '2026-10-01', '2026-10-31', 200000, 0);
  await H.keep(S, S.acct.cheque, '2026-09-01', '2026-09-30', 1000000, 0);
  const late = await listOf(S);
  H.is('opened later: the day of its balance, both places', await both(S, late, S.acct.savings), ['2026-10-01', '2026-10-01']);
  H.is('opened later: the other account keeps the start', await both(S, late, S.acct.cheque), ['2026-09-01', '2026-09-01']);

  const out = Capture.captureFile(process.argv);
  if (out) fs.writeFileSync(out, JSON.stringify(captured, null, 1));
  else console.log('CAPTURE ' + JSON.stringify(captured));
});
