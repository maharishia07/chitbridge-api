'use strict';
/**
 * tests/lib/books-routes-mine.cjs - which routes the big books proof (api-problem-books) proves, and which have a proof file of their own.
 *
 * OWNS      MOUNTS · ELSEWHERE (proved in api-problem-books-may and api-problem-books-correct) · MINE(route).
 * CALLED BY tests/api-problem-books.test.cjs
 * CARD      14-accounting/books
 */
const MOUNTS = ['/api/books', '/api/tax', '/api/invoice'];
/** GET /may first: it has no entry in the OPERATIONS words, the others have */
const ELSEWHERE = ['GET /api/books/may', 'POST /api/books/entries/:id/correct', 'POST /api/books/accounts/:id/rename', 'POST /api/books/party/:id/bills/both-real'];
/** a route under one of the mounts that no other file proves */
const MINE = (route) => MOUNTS.some((mount) => route.includes(' ' + mount + '/')) && !ELSEWHERE.includes(route);

module.exports = { MOUNTS, ELSEWHERE, MINE };
