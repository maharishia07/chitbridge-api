'use strict';
/**
 * lib/tax-ledger-page.js — THE PAGE OF THE TAX LEDGER'S ROWS (ACC-291): GET /api/tax/ledger pages only its `rows` list; the month's output, itc, net and count are summed over EVERY row before this runs.
 * OWNER     cb-accounting
 * OWNS      rowsPageOf(all, query) → { rows, total, page, limit, next, cap }: ?page= and ?limit= read by the one pager (lib/page-limit firstPageOf, peek, pageOut, capOf); nothing asked = ONE page of 200, the server maximum.
 * CALLED BY routes/tax.js GET /ledger · tests/books-paged-rest.test.cjs.
 * FLOW      every row of the month (already totalled) + the query → slice of limit + 1 → peek (next = page + 1 or null) → the envelope: total is ALL the month's rows, so a cut list says so.
 * CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
 * RISK      plain · it never sees a total: nothing here can turn a month's figures into a page's.
 */
const pageLimit = require('./page-limit');
const ROWS_MAX = 200; /* the contract's own page-size maximum (lib/bounds LIMIT_MAX) */

/** the page of `all` asked for in `query`, with the words that say what was cut */
function rowsPageOf(all, query) {
  const paging = pageLimit.firstPageOf(query, ROWS_MAX, ROWS_MAX);
  const cut = pageLimit.peek(all.slice(paging.offset, paging.offset + paging.limit + 1), paging.limit, () => paging.page + 1);
  const envelope = pageLimit.pageOut('rows', cut.rows, paging, all.length);
  return { rows: cut.rows, total: envelope.total, page: envelope.page, limit: envelope.limit, next: cut.next, cap: pageLimit.capOf(paging, cut.rows.length, all.length) };
}
module.exports = { rowsPageOf, ROWS_MAX };
