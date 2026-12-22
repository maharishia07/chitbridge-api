'use strict';
/**
 * tests/support/api-problem-books-count.cjs — the sweep's rows for POST /api/books/bank/statement-files/:id/count (FW4-04, b963)
 * OWNS      the four answers the count route is tested for: 200 kept, 400 COUNT_INVALID, 503 STATEMENT_NOT_READY, 404 no such file
 * CALLED BY tests/api-problem-books.test.cjs (spread into the scenario list)
 * FLOW      X(id, route, status, { body, patch, inWorlds }) rows; the library calls are patched, so no database is read
 */
// the count's own column exists too, so an unknown or another shop's id reaches the read and is the one 404
const SF_COUNT = { schema: { hasTable: async () => true, hasColumn: async () => true } };
module.exports = (X, BSF) => [
  X('statement-count-kept', 'POST /api/books/bank/statement-files/:id/count', 200, { body: { open_lines: 3 }, patch: { bsf: { noteLines: async (withEntity, entity, id, open) => ({ id, open_lines: open }) } }, inWorlds: SF_COUNT }),
  X('statement-count-invalid', 'POST /api/books/bank/statement-files/:id/count', 400, { body: { open_lines: -1 }, patch: { bsf: { noteLines: async () => { throw BSF.refuse('The count of lines still to answer must be a whole number from 0 to 100000.', 'COUNT_INVALID', 400); } } }, inWorlds: SF_COUNT }),
  X('statement-count-not-ready', 'POST /api/books/bank/statement-files/:id/count', 503, { body: { open_lines: 3 }, patch: { bsf: { noteLines: async () => { throw BSF.refuse('The database update that keeps the count of lines to answer has not been run yet. Nothing was changed.', 'STATEMENT_NOT_READY', 503); } } }, inWorlds: SF_COUNT }),
  X('statement-count-no-such-file', 'POST /api/books/bank/statement-files/:id/count', 404, { body: { open_lines: 3 }, patch: { bsf: { noteLines: async () => null } }, inWorlds: SF_COUNT }),
];
