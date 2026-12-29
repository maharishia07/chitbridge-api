'use strict';
/**
 * tests/period-end-risk-modules.test.cjs — lib/books-period-end-route, lib/period-end-contract, lib/item-sales and lib/risk-market, with the database and the other reads stood in:
 * the rule, the refusal and the fail-closed path of each. The words of the Period end page and the Market figures have their own tests.
 * Run: node tests/period-end-risk-modules.test.cjs
 */
// @guard
const assert = require('./support/counted-assert.cjs');
const path = require('path');
const LIB = path.join(__dirname, '..', 'lib');

const stand = (file, exports) => { const at = require.resolve(file); require.cache[at] = { id: at, filename: at, loaded: true, exports }; };
const world = { bankFails: false, months: [] };
stand(path.join(__dirname, '..', 'db'), { withEntity: async (_store, run) => run({}), trySavepoint: async (_handle, run, otherwise) => { try { return await run(); } catch (_failure) { return otherwise; } } });
stand(path.join(LIB, 'crm-followups.js'), { zoneOfShop: async () => 'Australia/Sydney' });
stand(path.join(LIB, 'books-periods-read.js'), { read: async () => ({ setting: {}, rows: [] }), advise: () => ({ advised: [], shopDay: '2026-12-27', beginDay: null }) });
stand(path.join(LIB, 'books-period-choices.js'), { yearsOf: () => [], underReview: () => null });
stand(path.join(LIB, 'books-month-advice.js'), { markBeforeBooks: (rows) => rows });
stand(path.join(LIB, 'books-period-end.js'), { monthsOfYear: () => world.months, view: (facts) => facts });
stand(path.join(LIB, 'access.js'), { canEdit: () => true });
stand(path.join(LIB, 'books-store.js'), { accounts: async () => { if (world.bankFails) throw new Error('no chart'); return []; }, zeroRateSalesByMonth: async () => [], waiting: async () => [] });
stand(path.join(LIB, 'books.js'), { packOf: () => ({}), curOf: () => 'AUD', yearState: async () => ({ closed: false }) });
stand(path.join(LIB, 'books-period.js'), { shopChargesTax: async () => false });
stand(path.join(LIB, 'return-overdue.js'), { asksReturns: () => false });

const mount = require('../lib/books-period-end-route'); /* named plainly, so the trace sees which test reaches which module */
const { PERIOD_MONTH } = require('../lib/period-end-contract');
const { soldByItem } = require('../lib/item-sales');
const { marketOf } = require('../lib/risk-market');

/** the handler the module mounts, with the router's own gates stood in */
function door() {
  let handler = null;
  const deps = { declaresStatuses: () => null, checked: () => [], ctx: () => 'shop', isOwner: () => true, curOf: () => 'AUD', ownerOnly: 'Only the owner may do this.', withEntity: async (_store, run) => run({ query: async () => ({ rows: [] }) }),
    refusalOf: (failure) => ({ status: failure.status, code: failure.code }), problem: (_req, res, refusal) => res.json({ refused: refusal }) };
  mount({ get: (...chain) => { handler = chain[chain.length - 1]; } }, deps);
  return async (query) => { let answered; await handler({ query, identity: {} }, { json: (body) => { answered = body; } }); return answered; };
}

(async () => {
  const ask = door();
  /* rule: a year with no month in the books answers with nothing read, never a made-up line */
  const empty = await ask({ fy: '2025' });
  assert.deepStrictEqual([empty.fy, empty.banks, empty.tax, empty.yearClosed], ['2025', null, null, false]);
  /* refusal path: a year that is not text is refused as bad input, never read as "2025,2026" */
  assert.deepStrictEqual((await ask({ fy: ['2025', '2026'] })).refused, { status: 400, code: 'INVALID_INPUT' });
  /* fail-closed: a bank read that fails is "not known" (null), never an empty, clean bank */
  world.months = [{ start_date: '2025-07-01', end_date: '2025-07-31', period: 1 }];
  world.bankFails = true;
  assert.strictEqual((await ask({ fy: '2025' })).banks, null);

  /* rule: every key of a month is named; fail-closed: a key nobody named does not leave */
  assert.strictEqual(PERIOD_MONTH.additionalProperties, false);
  assert.ok(PERIOD_MONTH.required.includes('state') && PERIOD_MONTH.required.includes('steps'));

  /* rule: sold less returned, and the last sale's day in the shop's zone (14:00 UTC is the next day in Sydney) */
  const movements = (rows) => async (_store, run) => run({ query: async () => ({ rows }) });
  const sold = await soldByItem('shop', null, { from: '2026-12-01', to: '2026-12-27' }, movements([{ item_id: 'a', unit: 'kg', quantity: '2.5', last_at: '2026-12-10T14:00:00.000Z' }, { item_id: 'b', unit: null, quantity: '0', last_at: null }]));
  assert.deepStrictEqual(sold.get('a'), { unit: 'kg', quantity: 2.5, last_sold: '2026-12-11' });
  /* fail-closed: only returns give no sale day, and an item with no movement is absent */
  assert.strictEqual(sold.get('b').last_sold, null);
  assert.strictEqual(sold.has('c'), false);
  /* refusal path: a read that fails is thrown to the caller, never answered as "nothing sold" */
  await assert.rejects(soldByItem('shop', null, { from: '2026-12-01', to: '2026-12-27' }, async () => { throw new Error('no read'); }), /no read/);

  /* fail-closed: a purchase with no known tax basis is left apart, never compared */
  const market = marketOf({ currency: 'AUD', today: '2026-12-27', items: [{ item_id: 'a', purchases: [{ on: '2026-12-01', rate_minor: 100, unit: 'kg', basis: null, currency: 'AUD' }] }] });
  assert.deepStrictEqual([market.state, market.apart.not_compared, market.less_a_month_minor], ['none', 1, 0]);

  console.log('period-end-risk-modules: all cases pass');
})().catch((error) => { console.error(error); process.exitCode = 1; });
