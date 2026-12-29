/**
 * tests/bank-rules-posted-list-1228.test.cjs - the list of what rules posted: one page of the run record, the whole count, figures as numbers; none before b982.
 * No database: the row reader is stood in for.
 */
// @guard
'use strict';
const assert = require('./support/counted-assert.cjs');
const Rows = require('../lib/bank-rules-rows');
const Rules = require('../lib/bank-rules');

(async () => {
  const asked = [];
  Rows.runPage = async (...parts) => { asked.push(parts.slice(1)); return [{ entry_id: 'e1', amount_minor: '4500', reversed: false, total_rows: '7' }]; };
  assert.deepStrictEqual(await Rules.postedRuns('db', 'book', 2, 3), { rows: [{ entry_id: 'e1', amount_minor: 4500, reversed: false }], total: 7, page: 2, limit: 3 });
  assert.deepStrictEqual(asked, [['book', 3, 3]], 'the second page of three starts after three');

  Rows.runPage = async () => null; /* the run record is not there yet */
  assert.deepStrictEqual(await Rules.postedRuns('db', 'book', 1, 20), { rows: [], total: 0, page: 1, limit: 20 });

  console.log('bank-rules-posted-list-1228: all cases passed');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
