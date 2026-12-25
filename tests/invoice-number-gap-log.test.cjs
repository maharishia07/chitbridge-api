/**
 * invoice-number-gap-log.test.cjs - CNFOLLOW-1224 (critic, api #2087): a number of the invoice series that could NOT go back (another number was taken in between) leaves a gap, and that gap is SAID in one log line, never silent.
 * HAND: the counter stands at 8 (7 was the last number taken).
 *   give back 7 -> the store's UPDATE matches (next_no = 7 + 1), answers true, the counter stands at 7, NO log line.
 *   the counter stands at 9 (8 was taken in between), give back 7 -> the UPDATE matches nothing, the store answers false, the counter still stands at 9, ONE warn line that names the issuer and the number 7.
 *   a note series (a prefix) reserves nothing: no statement, no log line.
 * The real lib/price-note.giveBackNumber and the real lib/books-store.giveBackNo run; only the database is a stand-in (one books_counter row).
 * Run: the api test runner on a SIT box or CI.
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/price-note.js
 * MIN unit-per-rule
 * MIN refusal-path
 */
// @guard
'use strict';
const path = require('path');
process.env.DATABASE_URL = '';
const HERE = path.join(__dirname, '..');
const dbFile = require.resolve(path.join(HERE, 'db'));
const real = require(dbFile);
const row = { next_no: 8 };
const statements = [];
const query = async (sql, params) => {
  statements.push(sql);
  if (/^UPDATE books_counter SET next_no/.test(sql)) {
    if (row.next_no !== params[3] + 1) return { rows: [] };
    row.next_no = params[3];
    return { rows: [{ next_no: row.next_no }] };
  }
  return { rows: [] };
};
require.cache[dbFile].exports = Object.assign({}, real, { query, withEntity: async (entity, work) => work({ query }) });
const log = require(path.join(HERE, 'lib', 'logger'));
const series = require(path.join(HERE, 'lib', 'price-note'));

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

(async () => {
  const lines = [];
  const realWarn = log.warn;
  log.warn = (what, facts) => { lines.push({ what: String(what), facts }); };
  try {
    await series.giveBackNumber('shop-1', '', 7);
    ok('the last number taken goes back: the counter stands at 7 and nothing is logged', row.next_no === 7 && lines.length === 0 && statements.length === 1, JSON.stringify([row, lines, statements.length]));

    row.next_no = 9; /* 8 was taken in between */
    await series.giveBackNumber('shop-1', '', 7);
    ok('another number was taken in between: the counter is left at 9 (no behaviour change)', row.next_no === 9, JSON.stringify(row));
    ok('the gap is said in ONE warn line that names the issuer and the number', lines.length === 1 && /gap/.test(lines[0].what) && / 7 /.test(lines[0].what) && lines[0].facts && lines[0].facts.issuer === 'shop-1' && lines[0].facts.sequence === 7, JSON.stringify(lines));

    const before = statements.length;
    await series.giveBackNumber('shop-1', 'CN', 3);
    ok('a note series reserves nothing: no statement and no further log line', statements.length === before && lines.length === 1, JSON.stringify([statements.length, lines.length]));
  } finally {
    log.warn = realWarn;
  }
  console.log('\n' + (fail ? '  FAILED ' + fail : '  passed ' + pass) + ' of ' + (pass + fail) + ' checks\n');
  process.exitCode = fail ? 1 : 0;
})();
