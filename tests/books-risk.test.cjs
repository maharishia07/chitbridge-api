'use strict';
/**
 * books-risk.test.cjs - REQ-RISK-COMPLIANCE step 1: GET /api/books/risk gathers existing reads, decides a state per CHECK, never reads a failed or unrun check
 * as "nothing late", carries a stable key per item, and answers the owner only. Pure: the reads are stubs; no server, no database.
 */
const assert = require('assert');
const path = require('path');
const RiskView = require(path.join(__dirname, '..', 'lib', 'risk-view'));

let passed = 0, failed = 0;
async function ok(name, run) {
  try { await run(); passed++; console.log('  ok   ' + name); } catch (err) { failed++; console.log('  FAIL ' + name + ' - ' + err.message); }
}

const reads = (over = {}) => Object.assign({
  dues: async () => ({
    rows: [
      { party_id: 'p1', name: 'Customer A', side: 'customer', balance_minor: 540000, over_limit: true, credit_limit_minor: 500000, needs: { overdue_minor: 440000 } },
      { party_id: 'p2', name: 'Customer B', side: 'customer', balance_minor: 120000, over_limit: false, needs: { overdue_minor: 0 } }
    ],
    noTaxInvoice: 8
  }),
  cash: async () => ({ days: 30, to: '2027-01-23', shortfall: { date: '2027-01-02', short_minor: 170000 } }),
  todo: async () => [{ kind: 'cash_below_zero', count: 1, words: 'Cash went below zero.', action: { screen: 'daybook' } }, { kind: 'months_not_locked', count: 2, words: 'x', action: { screen: 'lock' } }],
  returns: async () => ({ overdue: [{ form: 'BAS', label: 'Jul-Sep', period: '2026-Q1', due: '2026-10-28', days_late: 58 }], next: { form: 'BAS', label: 'Oct-Dec', period: '2026-Q2', due: '2027-02-28' } }),
  privacy: async () => ({ late: 0, requests: [{ request_id: 'r1', due_at: '2027-01-12T00:00:00.000Z' }] })
}, over);
const view = (over) => RiskView.view({ asOf: '2026-12-25', currency: 'AUD', reads: reads(over), report: () => 'ref-1' });
const kind = (out, key) => out.kinds.find((one) => one.key === key);
const boom = async () => { throw new Error('read failed'); };

(async () => {
  await ok('five kinds in one order, Market not looked at', async () => {
    const out = await view();
    assert.deepStrictEqual(out.kinds.map((one) => one.key), ['credit', 'cash', 'operations', 'market', 'compliance']);
    assert.strictEqual(kind(out, 'market').state, 'not_looked');
    assert.deepStrictEqual(kind(out, 'market').items, []);
  });
  await ok('summary: late customers by party + overdue returns + late requests; earliest coming date; the shortfall with its window', async () => {
    const out = await view();
    assert.strictEqual(out.summary.late, 2);
    assert.strictEqual(out.summary.next_date, '2027-01-12');
    assert.deepStrictEqual(out.summary.short, { minor: 170000, date: '2027-01-02', window_days: 30 });
    assert.strictEqual(out.summary.complete, true);
    assert.strictEqual(out.summary.accepted, null);
  });
  await ok('a failed read marks its kind failed and the summary never says a number for late', async () => {
    const out = await view({ returns: boom });
    assert.strictEqual(kind(out, 'compliance').checks.find((one) => one.key === 'returns').state, 'failed');
    assert.strictEqual(kind(out, 'compliance').state, 'failed');
    assert.strictEqual(out.summary.late, null);
    assert.strictEqual(out.summary.complete, false);
  });
  await ok('a failed cash read is failed, not "never short"', async () => {
    const out = await view({ cash: boom });
    assert.strictEqual(kind(out, 'cash').state, 'failed');
    assert.strictEqual(out.summary.complete, false);
  });
  await ok('bank patterns are not run by the server: that check says not_looked', async () => {
    const check = kind(await view(), 'operations').checks.find((one) => one.key === 'bank_patterns');
    assert.strictEqual(check.state, 'not_looked');
  });
  await ok('a late return carries no amount', async () => {
    const item = kind(await view(), 'compliance').items.find((one) => one.rule === 'return_overdue');
    assert.ok(item && !Object.keys(item).some((key) => /_minor$/.test(key)));
  });
  await ok('every item has a key of kind, rule, subject and facts; the key changes when the amount changes', async () => {
    const first = kind(await view(), 'credit').items[0];
    assert.strictEqual(first.key, 'credit|late|p1|440000');
    const second = kind(await view({ dues: async () => ({ rows: [{ party_id: 'p1', name: 'Customer A', side: 'customer', needs: { overdue_minor: 100 } }], noTaxInvoice: 0 }) }), 'credit').items[0];
    assert.strictEqual(second.key, 'credit|late|p1|100');
  });
  await ok('cash names what it does not count', async () => {
    assert.deepStrictEqual(kind(await view(), 'cash').not_counted, ['wages', 'super']);
  });
  await ok('at most five items a kind, the rest counted', async () => {
    const rows = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ party_id: 'p' + n, name: 'C' + n, side: 'customer', needs: { overdue_minor: n } }));
    const credit = kind(await view({ dues: async () => ({ rows, noTaxInvoice: 0 }) }), 'credit');
    assert.strictEqual(credit.items.length, 5);
    assert.strictEqual(credit.more, 2);
  });
  await ok('the route answers the owner only: a key, a co-assist and a firm under a grant are refused', () => {
    assert.strictEqual(RiskView.ownerOnly({}), true);
    assert.strictEqual(RiskView.ownerOnly({ api_key: {} }), false);
    assert.strictEqual(RiskView.ownerOnly({ identity: { parent_entity_id: 'e' } }), false);
    assert.strictEqual(RiskView.ownerOnly({ acting_for_grant: {} }), false);
  });
  console.log('books-risk: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
