'use strict';
/**
 * tests/support/lock-answer.cjs — THE STAND-IN DATABASE'S ANSWER TO THE SHOP'S TRY-LOCK (BAS-X3-NONDET-1): every stand-in world asks this ONE helper first, so none of them holds its own copy.
 * OWNS      lockAnswer(sql) → { rows: [{ got: true }] } for lib/xact-lock TRY_LOCK_SQL, else null (the world answers as before)
 * CALLED BY tests/support/books-memory.cjs fakeDb.query · tests/api-problem-books.test.cjs rowsFor
 * CARD      16-finance/xact-lock
 */
const { TRY_LOCK_SQL } = require('../../lib/xact-lock');
/** the free-lock answer a stand-in gives (nobody else holds the key in a one-process world) */
const lockAnswer = (sql) => (String(sql) === TRY_LOCK_SQL ? { rows: [{ got: true }], rowCount: 1 } : null);
module.exports = { lockAnswer };
