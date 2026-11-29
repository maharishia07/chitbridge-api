/**
 * books-card-clearing.test.cjs — P2-11 (R4 walk 28 Nov): card takings unsettled beyond 7 days are flagged with their age, first in first out.
 * HAND CASES (shop day 2026-11-28, minor units): Jul 1 +100000 then Jul 3 -100000 settles it (nothing left);
 *   Sep 1 +92400 stays: balance 92400, aged 92400, since 2026-09-01, age 88 days; a 5000 takings on Nov 27 is 1 day old (balance 97400, aged stays 92400);
 *   a part settlement of 2400 on Sep 5 clears the OLDEST first: balance 90000 + 5000 = 95000, since still 2026-09-01; a credit balance is nothing unsettled (balance 0).
 * Run: node tests/books-card-clearing.test.cjs
 */
'use strict';
const assert = require('assert');
const { fifoOf, unsettledCard, CARD_SETTLE_DAYS } = require('../lib/books-card-clearing');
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
  console.log('books-card-clearing: refusal-free, 8 passed');
})();
