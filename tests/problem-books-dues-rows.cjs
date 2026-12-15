/* tests/problem-books-dues-rows.cjs — the refusals GET /api/books/dues and GET /api/books/dues/ids are tested for (list controls, 4 Dec): rows of the sweep in tests/api-problem-books.test.cjs, which reads them, runs them and writes them into docs/contracts/api-error-tests.json (the register's error_tests column).
 * CARD      28-platform-and-operations/page-limit
 * Not a test of its own: api-problem-books.test.cjs hands in its row maker X, the mount path and the staff seat. */
'use strict';
module.exports = (X, MOUNT, STAFF) => [
  X('dues-ids-date', 'GET /api/books/dues/ids', 400, { url: MOUNT + '/dues/ids?asOf=2026-02-30' }),
  X('dues-ids-staff-collections', 'GET /api/books/dues/ids', 403, { setup: { who: STAFF }, url: MOUNT + '/dues/ids?finance=1' }),
  X('dues-ids-sort-not-allowed', 'GET /api/books/dues/ids', 422, { url: MOUNT + '/dues/ids?sort=password' }),
  X('dues-sort-not-allowed', 'GET /api/books/dues', 422, { url: MOUNT + '/dues?sort=password' }),
];
