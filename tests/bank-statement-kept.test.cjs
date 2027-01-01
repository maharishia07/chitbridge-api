#!/usr/bin/env node
/* bank-statement-kept.test.cjs - critic A4: GET /bank/statement-files sends `kept` (every file the figures are worked from) beside the one page `files`.
 * Cases against a stand-in database: 30 statements over 3 accounts · a search that finds nothing · the next page · the read of older unsigned files · the file ceiling.
 * NOT proved here: the SQL itself on a real database (which older files the sign-off log leaves in).
 * Run: node tests/bank-statement-kept.test.cjs */
// @guard
'use strict';
const asserts = require('assert');
let checks = 0; /* one more as each check passes: the guard runner reads "<n> checks" */
const counted = (name) => (...args) => { asserts[name](...args); checks += 1; };
const assert = { ok: counted('ok'), strictEqual: counted('strictEqual'), deepStrictEqual: counted('deepStrictEqual') };
const stub = (name, exports) => { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; };
stub('../lib/schema', { hasTable: async () => true, hasColumn: async () => true });
stub('../lib/bank-last4', { readLast4: async () => new Map() });
const Page = require('../lib/bank-statement-page');
const StatementFile = require('../lib/bank-statement-file');

const MONTHS = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'];
const ACCOUNTS = ['a1', 'a2', 'a3'].map((id) => ({ account_id: id, code: id, name: 'Bank ' + id }));
const ALL = MONTHS.slice().reverse().flatMap((month, m) => ACCOUNTS.map((account, a) => ({
  id: account.account_id + '-' + month, account_id: account.account_id, name: month + '.csv', period_from: month + '-01', period_to: month + '-28', currency: 'AUD',
  overlaps: false, by_name: null, by_firm: null, created_at: month + '-28T00:00:00Z', closing_minor: '1000', size: 1, mime: 'text/csv', kind: 'csv', source: 'bank', seq: 1000 - m * 3 - a
})));

/** answers the reads list() makes; `found` = what the typed search matches */
function database({ kept = ALL, found = ALL, seen = [] } = {}) {
  return { seen, async query(sql) {
    seen.push(sql);
    if (/GROUP BY account_id/.test(sql)) return { rows: ACCOUNTS.map((a) => ({ account_id: a.account_id, label: null })) };
    if (/FROM bank_statement_file_event/.test(sql)) return { rows: kept.map((f) => ({ file_id: f.id, reads: 0, read_at: null, open_lines: 2 })) };
    if (/FROM bank_statement_file f /.test(sql)) return { rows: kept };
    if (/count\(\*\)/.test(sql)) return { rows: [{ n: /NOT \(period_from/.test(sql) ? 0 : found.length }] };
    const limit = Number((sql.match(/LIMIT (\d+)/) || [])[1]);
    return { rows: (/\(period_to, seq\) </.test(sql) ? found.slice(25) : found).slice(0, limit) };
  } };
}
const ask = (db, extra) => Page.list(db, 'e1', Object.assign({ accounts: ACCOUNTS, chart: ACCOUNTS, months: MONTHS, limit: 25 }, extra || {}));

(async () => {
  const db = database(), first = await ask(db);
  assert.strictEqual(first.files.length, 25, 'one page');
  assert.strictEqual(first.kept.length, 30, 'every kept file');
  assert.strictEqual(first.kept_capped, false);
  assert.strictEqual(first.kept[0].open_lines, 2);
  assert.strictEqual(first.kept[0].closing_minor, 1000);
  assert.deepStrictEqual(Object.keys(first.kept[0]).sort(), ['account_id', 'added_at', 'by_firm', 'by_name', 'closing_minor', 'counting_minor', 'currency', 'id', 'name', 'open_lines', 'overlaps', 'period_from', 'period_to'], 'only what the page reads');
  assert.ok(first.cells.every((cell) => !cell.missing), 'every account month has its statement');

  const next = await ask(database(), { after: first.next });
  assert.strictEqual(next.files.length, 5, 'the next page');
  assert.strictEqual(next.kept.length, 30, 'kept is not paged');

  const none = await ask(database({ found: [] }), { q: 'nothing-like-it' });
  assert.strictEqual(none.files.length, 0);
  assert.strictEqual(none.kept.length, 30, 'kept is not searched');
  assert.ok(none.cells.every((cell) => !cell.missing), 'a search leaves no month "missing"');

  const read = db.seen.find((sql) => /FROM bank_statement_file f /.test(sql));
  assert.ok(/f\.period_to < \$2::date AND NOT EXISTS \(SELECT 1 FROM bank_rec_log b/.test(read), 'older files stay while no sign-off holds them');
  assert.ok(read.includes('LIMIT ' + StatementFile.MAX_FILES) && !/ILIKE/.test(read), 'the ceiling, and no search');

  const full = Array.from({ length: StatementFile.MAX_FILES }, (_, n) => Object.assign({}, ALL[0], { id: 'f' + n }));
  assert.strictEqual((await ask(database({ kept: full }))).kept_capped, true, 'the ceiling is said');
  console.log('  bank-statement-kept: ' + checks + ' checks');
})().catch((error) => { console.error(error); process.exitCode = 1; });
