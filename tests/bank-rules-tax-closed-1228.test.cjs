/**
 * tests/bank-rules-tax-closed-1228.test.cjs - a rule posts nothing into a closed return period, and a close with nothing to set off (no gstclose entry) counts too.
 * The books' one answer (books-cashflow-return closedReturnsOf) is stood in for; no database: the handle refuses every query, so no journal entry is ever read.
 */
// @guard
'use strict';
const assert = require('./support/counted-assert.cjs');
const Returns = require('../lib/books-cashflow-return');
const Post = require('../lib/bank-rules-post');

(async () => {
  const pack = require('../lib/regulation').resolve({ country: 'AU' });
  const handle = { query: async () => { throw new Error('no database here'); } };
  const table = Returns.returnPeriodsAround(pack, '2026-01-10', {});
  assert.strictEqual(table.ok, true);
  const own = table.periods.find((item) => item.start <= '2026-01-10' && '2026-01-10' <= item.end);
  const line = (date) => ({ date }), book = { pack, setting: {} };

  let closed = new Set([own.period]); /* closed with nothing to set off: the books say closed, no entry carries it */
  Returns.closedReturnsOf = async () => closed;
  assert.strictEqual(await Post.taxWaits(handle, 'book', line('2026-01-10'), book), 'RULE_WAIT_TAX_CLOSED');
  assert.strictEqual(await Post.taxWaits(handle, 'book', line(own.start), book), 'RULE_WAIT_TAX_CLOSED');
  assert.strictEqual(await Post.taxWaits(handle, 'book', line(own.end), book), 'RULE_WAIT_TAX_CLOSED');
  const after = new Date(Date.parse(own.end) + 86400000).toISOString().slice(0, 10);
  assert.strictEqual(await Post.taxWaits(handle, 'book', line(after), book), null);

  closed = new Set();
  assert.strictEqual(await Post.taxWaits(handle, 'book', line('2026-01-10'), book), null);
  closed = null; /* the closed returns could not be read: the line waits */
  assert.strictEqual(await Post.taxWaits(handle, 'book', line('2026-01-10'), book), 'RULE_WAIT_TAX_UNREAD');

  console.log('bank-rules-tax-closed-1228: all cases passed');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
