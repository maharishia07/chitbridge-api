/**
 * books-card-clearing.test.cjs — P2-11 (R4 walk 28 Nov): card takings unsettled beyond 7 days are flagged with their age, first in first out.
 * HAND CASES (shop day 2026-11-28, minor units): Jul 1 +100000 then Jul 3 -100000 settles it (nothing left);
 *   Sep 1 +92400 stays: balance 92400, aged 92400, since 2026-09-01, age 88 days; a 5000 takings on Nov 27 is 1 day old (balance 97400, aged stays 92400);
 *   a part settlement of 2400 on Sep 5 clears the OLDEST first: balance 90000 + 5000 = 95000, since still 2026-09-01; a credit balance is nothing unsettled (balance 0).
 * Run: node tests/books-card-clearing.test.cjs
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const { fifoOf, unsettledCard, openCard, takingsOpen, cardLedgers, CARD_SETTLE_DAYS } = require('../lib/books-card-clearing');
const TODAY = '2026-11-28';
const d = (day, net_minor) => ({ day, net_minor });
const base = [d('2026-07-01', 100000), d('2026-07-03', -100000), d('2026-09-01', 92400)];
assert.deepStrictEqual(fifoOf(base, TODAY, 'AUD'), { balance_minor: 92400, aged_minor: 92400, since: '2026-09-01', age_days: 88 });
assert.deepStrictEqual(fifoOf(base.concat(d('2026-11-27', 5000)), TODAY, 'AUD'), { balance_minor: 97400, aged_minor: 92400, since: '2026-09-01', age_days: 88 });
assert.deepStrictEqual(fifoOf(base.concat(d('2026-09-05', -2400)), TODAY, 'AUD'), { balance_minor: 90000, aged_minor: 90000, since: '2026-09-01', age_days: 88 });
assert.deepStrictEqual(fifoOf([d('2026-07-01', 1000), d('2026-07-02', -5000)], TODAY, 'AUD'), { balance_minor: 0, aged_minor: 0, since: null, age_days: 0 });
assert.strictEqual(fifoOf([d('2026-11-25', 5000)], TODAY, 'AUD').aged_minor, 0, '3 days old is inside the settle window');
assert.strictEqual(CARD_SETTLE_DAYS, 7);
(async () => {
  const chart = [{ account_id: 'a1', code: 1520, name: 'Card and EFTPOS settlements', role: 'card' }, { account_id: 'a2', code: 1500, name: 'Bank', role: 'bank' }];
  const handle = { query: async () => ({ rows: [{ account_id: 'a1', day: '2026-09-01', net_minor: '92400' }] }) };
  const out = await unsettledCard(handle, 'e', chart, TODAY, 'AUD');
  assert.deepStrictEqual(out.accounts.map((item) => [item.code, item.balance_minor, item.aged_minor, item.since, item.age_days, item.currency]), [['1520', 92400, 92400, '2026-09-01', 88, 'AUD']]);
  assert.deepStrictEqual((await unsettledCard({ query: async () => ({ rows: [] }) }, 'e', chart, TODAY, 'AUD')).accounts, [], 'nothing posted: nothing flagged');
  assert.deepStrictEqual((await unsettledCard(handle, 'e', [chart[1]], TODAY, 'AUD')).accounts, [], 'a shop with no card ledger: nothing');
  /* W-56 (walk 3 Dec): openCard is the ONE read of what the card clearing still holds, however young; the bank rail's card_sales is it. Both directions: takings on the books (the till) -> open 55000 since the day; nothing posted -> nothing open (the settlement is then no clearing, the engine asks). */
  const young = { query: async () => ({ rows: [{ account_id: 'a1', day: '2026-11-27', net_minor: '55000' }] }) };
  assert.deepStrictEqual((await openCard(young, 'e', chart, TODAY, 'AUD')).map((item) => [item.code, item.balance_minor, item.since]), [['1520', 55000, '2026-11-27']], 'a 1-day-old takings is open though the flag (7 days) ignores it');
  assert.deepStrictEqual((await unsettledCard(young, 'e', chart, TODAY, 'AUD')).accounts, [], 'the Bank home flag is unchanged: 1 day old is not aged');
  assert.deepStrictEqual(await openCard({ query: async () => ({ rows: [] }) }, 'e', chart, TODAY, 'AUD'), [], 'no takings on the books: nothing open');
  const settled = { query: async () => ({ rows: [{ account_id: 'a1', day: '2026-11-26', net_minor: '55000' }, { account_id: 'a1', day: '2026-11-27', net_minor: '-55000' }] }) };
  assert.deepStrictEqual(await openCard(settled, 'e', chart, TODAY, 'AUD'), [], 'takings settled to the bank: nothing open');
  const read = (file) => fs.readFileSync(require('path').join(__dirname, '..', file), 'utf8');
  assert.ok(/card_sales/.test(read('lib/bank-open.js')) && /openDocuments\([^)]*\{[^}]*chart: await Store\.accounts\([^)]*\)[^}]*shopDay: today\(req\)/.test(read('routes/books.js')), 'GET /bank/rail hands the chart and the shop day to openDocuments (else books.card_sales is empty and every settlement is asked)');
  /* HAND: 200.00 AUD and 130.00 USD of card takings open on one ledger; what an AUD deposit may be part of is 200.00, the USD is not counted. The stand-in answers by the currency the read asks for (its 4th value), as the books do. */
  const both = [{ account_id: 'a1', day: '2026-11-27', currency: 'AUD', net_minor: '20000' }, { account_id: 'a1', day: '2026-11-27', currency: 'USD', net_minor: '13000' }];
  const mixed = { query: async (sql, params) => ({ rows: both.filter((row) => !params[3] || row.currency === params[3]) }) };
  assert.deepStrictEqual((await takingsOpen(mixed, 'e', cardLedgers(chart), TODAY, 'AUD')).map((item) => [item.code, item.balance_minor, item.currency]), [['1520', 20000, 'AUD']], 'takings in another currency are not part of an AUD figure');
  console.log('books-card-clearing: refusal-free, 15 passed');
})();
