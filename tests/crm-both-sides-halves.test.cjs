'use strict';
/**
 * tests/crm-both-sides-halves.test.cjs — CRM-PARTY-MONEY (was net-gross #4): a party on BOTH lists carries the two figures the books made (owes_us_minor, we_owe_minor) beside the net, and the
 * CRM row's `dues` is a WHITELIST of output keys, fail closed (lib/dues-view crmDuesView). Pure node on lib/crm.js crmDues and lib/dues-view.js.
 */
const assert = require('assert');
const crm = require('../lib/crm');
const DuesView = require('../lib/dues-view');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok  ' + name); } catch (err) { console.error('  XX  ' + name + '\n' + (err && err.stack)); process.exit(1); } };
const BOTH = { owes_us_minor: 100000, we_owe_minor: 61835, net_minor: 38165, net_label: 'they owe you', customer_oldest_due: '2026-09-01', customer_no_terms: false };
const money = (row) => ({ rows: new Map([['p1', row]]), day: '2026-11-30' });

t('both lists: the CRM dues RENAMES the reader\'s figures (owes us 1,000.00, we owe 618.35, net 381.65) and adds none', () => {
  const dues = crm.crmDues(money(BOTH), 'p1', { customer: true, supplier: true });
  assert.strictEqual(dues.side, 'both');
  assert.deepStrictEqual([dues.owes_us_minor, dues.we_owe_minor, dues.net_minor, dues.balance_minor], [100000, 61835, 38165, 38165]);
  assert.strictEqual(dues.sides, undefined, 'the mixed per-side object is not sent');
  assert.strictEqual(dues.oldest_due, undefined, 'the merged due day mixes both sides and is not sent');
});
t('owed each way and netting to 0: both figures are there (the net alone would say "Settled")', () => {
  const dues = crm.crmDues(money({ owes_us_minor: 500000, we_owe_minor: 500000, net_minor: 0 }), 'p1', { customer: true, supplier: true });
  assert.deepStrictEqual([dues.owes_us_minor, dues.we_owe_minor, dues.net_minor, dues.open_side], [500000, 500000, 0, true]);
});
t('a party the reader has no row for is settled: 0 and 0, never absent; an unread ledger is unknown, null, never 0', () => {
  const settled = crm.crmDues(money(BOTH), 'p2', { customer: true });
  assert.deepStrictEqual([settled.owes_us_minor, settled.we_owe_minor, settled.open_side], [0, 0, false]);
  const unread = crm.crmDues({ unknown: true }, 'p1', { customer: true });
  assert.deepStrictEqual([unread.balance_minor, unread.owes_us_minor, unread.unknown], [null, null, true]);
  assert.strictEqual(crm.crmDues({ off: true }, 'p1', { customer: true }), null);
});
t('fail-closed: a blind reader and a reader the books refuse get EVERY money key null and cost_hidden, the key set stays the whitelist', () => {
  const dues = crm.crmDues(money(BOTH), 'p1', { customer: true, supplier: true });
  for (const hidden of [DuesView.crmDuesView(dues, false), DuesView.crmDuesView(dues, true)]) {
    assert.deepStrictEqual(Object.keys(hidden).sort(), DuesView.CRM_DUES_KEYS.slice().sort());
    DuesView.CRM_MONEY_KEYS.forEach((key) => assert.strictEqual(hidden[key], null, key));
    assert.strictEqual(hidden.cost_hidden, true);
  }
});
t('a key the reader adds later is NOT sent (whitelist): an extra key never reaches a blind seat', () => {
  const hidden = DuesView.crmDuesView(Object.assign({}, crm.crmDues(money(BOTH), 'p1', { customer: true, supplier: true }), { disputed_minor: 999, advance_minor: 777, buckets: { d0_30: 5 } }), false);
  assert.ok(!('disputed_minor' in hidden) && !('advance_minor' in hidden) && !('buckets' in hidden));
});
t('a customer-only party with nothing owed to a supplier keeps its figures under a blind seat; a supplier half hides them all', () => {
  const customerOnly = DuesView.crmDuesView(crm.crmDues(money({ owes_us_minor: 3200, we_owe_minor: 0, net_minor: 3200, net_label: 'they owe you' }), 'p1', { customer: true }), false);
  assert.deepStrictEqual([customerOnly.owes_us_minor, customerOnly.net_minor, customerOnly.cost_hidden], [3200, 3200, false]);
  const customerWithSupplierHalf = DuesView.crmDuesView(crm.crmDues(money(BOTH), 'p1', { customer: true }), false); /* listed as a customer only, but the books hold supplier money: C1's case */
  assert.strictEqual(customerWithSupplierHalf.owes_us_minor, null);
});
console.log('  ' + pass + ' checks');
