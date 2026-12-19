// @guard
/**
 * tests/w625-year-follows-registration.test.cjs — W6-25 / W6-28 (the owner 10 Dec 2026, "year start per registration").
 * Proves: the country-setup save writes the books setting's fy_start_month from the registration answer (NZ registered 1 Apr, an AU shop registered Oct) ONLY while the shop has no chit
 * and no books entry, ONLY for a setting of the same country, and only when the month differs; then every reader (fyMonthOf, Books.packOf, ledger fyStart) starts the year there.
 * FAILS WHEN: the save stops writing the setting, writes after entries exist (the SQL loses its chit/entry guard) or ignores the country.
 * Limit (said in the PR): once entries exist the year stays as it is; a change after entries is a separate row for the owner. The SQL itself runs on SIT (this stand-in judges its text and parameters).
 */
'use strict';
const real = require('assert');
let checks = 0;
const assert = new Proxy(real, { get: (target, key) => (typeof target[key] === 'function' ? (...args) => { checks++; return target[key](...args); } : target[key]) });
const schema = require('../lib/schema');
schema.hasTable = async () => true;
const CS = require('../lib/books-fy-month');
const { fyMonthOf } = require('../lib/books-fy-month');
const Books = require('../lib/books');
const Daybook = require('../lib/books-daybook');
const Regulation = require('../lib/regulation');

(async () => {
  const calls = [];
  const handle = { query: async (sql, params) => { calls.push({ sql, params }); return { rowCount: 1, rows: [] }; } };

  await CS.settingFollowsRegistration(handle, 'E1', { country: 'NZ', fy_start_month: 4 });
  await CS.settingFollowsRegistration(handle, 'E2', { country: 'AU', fy_start_month: 10 });
  assert.strictEqual(calls.length, 2, 'one UPDATE per save');
  assert.deepStrictEqual(calls[0].params, ['E1', 4, 'NZ']);
  assert.deepStrictEqual(calls[1].params, ['E2', 10, 'AU']);
  calls.forEach((call) => {
    assert.ok(/UPDATE books_setting SET fy_start_month = \$2/.test(call.sql), 'writes the books setting');
    assert.ok(/upper\(country\) = upper\(\$3\)/.test(call.sql), 'only the same country (CS2)');
    assert.ok(/NOT EXISTS \(SELECT 1 FROM chit_header/.test(call.sql) && /NOT EXISTS \(SELECT 1 FROM journal_entry/.test(call.sql), 'never once a chit or an entry exists');
    assert.ok(/fy_start_month <> \$2/.test(call.sql), 'only when the month differs');
  });

  calls.length = 0;
  await CS.settingFollowsRegistration(handle, 'E3', { country: 'NZ', fy_start_month: null });
  await CS.settingFollowsRegistration(handle, 'E4', { country: null, fy_start_month: 4 });
  assert.strictEqual(calls.length, 0, 'no month or no country: nothing is written');

  /* the readers, given the written setting: NZ 1 Apr, AU 1 Oct (the pack says July) */
  const NZ = Regulation.packFor('NZ'), AU = Regulation.packFor('AU');
  assert.strictEqual(fyMonthOf({ country: 'NZ', setting: { fy_start_month: 4, country: 'NZ' }, pack: NZ }), 4);
  assert.strictEqual(fyMonthOf({ country: 'AU', setting: { fy_start_month: 10, country: 'AU' }, pack: AU }), 10);
  const au = { country: 'AU', fy_start_month: 10 };
  assert.strictEqual(Books.packOf(au).fy_start_month, 10, 'packOf follows the written setting');
  assert.strictEqual(Daybook.fyStart({ books: au }, '2026-12-05'), '2026-10-01', 'the ledger year starts 1 Oct 2026');
  assert.strictEqual(Daybook.fyStart({ books: au }, '2026-08-05'), '2025-10-01');
  assert.strictEqual(Daybook.fyStart({ books: { country: 'NZ', fy_start_month: 4 } }, '2026-12-05'), '2026-04-01');
  console.log('w625-year-follows-registration: ok · ' + checks + ' checks');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
