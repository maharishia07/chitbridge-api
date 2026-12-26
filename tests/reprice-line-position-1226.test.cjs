// @guard
/* tests/reprice-line-position-1226.test.cjs — POST /:chit_id/reprice apply: every correction carries the line's own place in the payload the chit was sent with.
 * module under test: lib/reprice.js apply, through the real lib/amend.record (its RAIL-148 check included). No database: one stand-in answers the reads and keeps the writes. */
'use strict';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://u:p@127.0.0.1:5432/x';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const assert = require('assert');
const path = require('path');

const CHIT = '11111111-1111-4111-8111-111111111111';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
let SENT = [], ROWS = [], AMENDED = [], AUDIT = [], LIVE = [], ORDERED_IN = null;
const db = {
  query: async (sql, params = []) => {
    if (/INSERT INTO chit_line_amendment/.test(sql)) {
      AUDIT.push({ line_index: params[2], line_id: params[3], line: JSON.parse(params[4]) });
      return { rows: [AUDIT[AUDIT.length - 1]] };
    }
    if (/FROM chit_line_amendment/.test(sql)) return { rows: AMENDED };
    if (/FROM chit_detail/.test(sql)) return { rows: [{ line_items: SENT, currency_code: ORDERED_IN }] };
    if (/UPDATE chit_line\b/.test(sql)) LIVE.push(params);
    if (/FROM chit_line WHERE entity_id = \$1 AND chit_id = \$2 ORDER BY/.test(sql.replace(/\s+/g, ' '))) return { rows: ROWS };
    return { rows: [], rowCount: 1 };
  }
};
const run = async (_entity, fn) => fn(db);
require.cache[require.resolve(path.join(__dirname, '..', 'db'))] = { exports: { query: db.query, withEntity: run, onEntity: async (_entity, given, fn) => fn(given || db) } };
const lib = (file) => path.join(__dirname, '..', 'lib', file);
require.cache[require.resolve(lib('itemmatch'))] = { id: 'itemmatch', filename: 'itemmatch', loaded: true, exports: {
  loadCatalogue: async () => ({ items: [{ name: 'Rice' }] }),
  match: () => ({ item: { name: 'Rice', price: { amount: 40, currency: 'INR' } } })
} };
const reprice = require('../lib/reprice');

const sent = (line_id, price) => Object.assign({ particulars: 'Rice', quantity: 2 }, line_id ? { line_id } : {}, price === null ? {} : { price });
const row = (line_id, price, extra) => Object.assign({ line_id, seq: 1, particulars: 'Rice', quantity: 2, price, removed: false }, extra);
/** apply on a chit → [position, line] of every correction written; the live row written must be the same line */
async function applied(chit, opts) {
  SENT = chit.sent; ROWS = chit.rows; AMENDED = chit.amended || []; AUDIT = []; LIVE = [];
  const out = await reprice.apply('E1', CHIT, opts || {}, {});
  assert.strictEqual(out.applied, AUDIT.length);
  assert.deepStrictEqual(LIVE.map((params) => [A, B, C, D, ...ROWS.map((r) => r.line_id)].find((id) => params.includes(id))), AUDIT.map((a) => a.line_id), 'the audit row and the live row name the same line');
  return AUDIT.map((a) => [a.line_index, a.line_id]);
}
let checks = 0;
const ok = (name) => console.log('  ok  ' + ++checks + ' ' + name);

(async () => {
  for (const [name, first, second] of [['without a price', null, null], ['with a price', 30, 35], ['one of each', 30, null]]) {
    assert.deepStrictEqual(await applied({ sent: [sent(A, first), sent(B, second)], rows: [row(A, first), row(B, second)] }), [[0, A], [1, B]]);
    ok('two lines ' + name + ': priced, each under its own place');
  }
  const two = { sent: [sent(A, null), sent(B, null)], rows: [row(A, null), row(B, null)] };
  assert.deepStrictEqual(await applied(two, { line_ids: [B] }), [[1, B]]);
  ok('the second line alone carries 1');
  assert.deepStrictEqual(await applied({ sent: [sent(A, null), sent(B, null)], rows: [row(A, null, { removed: true }), row(B, null)] }), [[1, B]]);
  ok('a line removed earlier: the next keeps its place, no number moves up');

  const added = { sent: [sent(A, 40), sent(B, null)], rows: [row(A, 40), row(B, null), row(C, null), row(D, null)] };
  assert.deepStrictEqual(await applied(added), [[1, B], [2, C], [3, D]]);
  ok('lines added by a correction take the next free numbers, each its own');
  assert.deepStrictEqual(await applied(Object.assign({}, added, { amended: [{ line_index: 0, line_id: C }, { line_index: 3, line_id: D }] })), [[1, B], [4, C], [3, D]]);
  ok('an added line keeps the number its corrections carry; a number stored under another line\'s place is not taken again');

  /* a chit sent before lines carried ids: the database's own rule names them */
  const { lineIdOf } = require('../lib/deliverline');
  const ids = [lineIdOf(CHIT, {}, 1), lineIdOf(CHIT, {}, 2)];
  assert.deepStrictEqual(await applied({ sent: [sent(null, null), sent(null, null)], rows: [row(ids[0], null), row(ids[1], null)] }), [[0, ids[0]], [1, ids[1]]]);
  ok('a payload with no line ids: the places of the ids the database gave');

  /* CUR-1: the order's currency and the line's own place hold together (the catalogue names INR) */
  const monied = { sent: [sent(A, null), sent(B, null)], rows: [row(A, null), row(B, null)] };
  ORDERED_IN = 'INR';
  assert.deepStrictEqual(await applied(monied), [[0, A], [1, B]]);
  ok('two lines of an order in the catalogue\'s currency: priced, each under its own place');
  ORDERED_IN = 'USD';
  assert.deepStrictEqual(await applied(monied), []);
  ok('the same two lines on an order in another currency: nothing is written');
  console.log('reprice-line-position: ' + checks + ' checks passed');
})().catch((failure) => {
  console.error(failure);
  process.exitCode = 1;
});
