'use strict';
/**
 * tests/crm-both-sides-halves.test.cjs — net-gross sweep #4 (29 Nov 2026): the CRM party's dues for a party on BOTH lists carry each half (`sides`, the name the /dues row already uses) beside the net.
 * The halves add up to the net; a reader who may not see supplier money gets `sides` null (a half is purchase money), never the half.
 * Pure node on lib/crm.js net() and lib/dues-view.js.
 */
const assert = require('assert');
const crm = require('../lib/crm');
const DuesView = require('../lib/dues-view');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok  ' + name); } catch (err) { console.error('  XX  ' + name + '\n' + (err && err.stack)); process.exit(1); } };

t('both lists: they owe 1,000.00, you owe 618.35 → sides carry both halves, signed as /dues, and sum to the net', () => {
  const dues = crm.net({ balance_minor: 100000, oldest_due: '2026-09-01' }, { balance_minor: -61835, oldest_due: '2026-08-15' });
  assert.strictEqual(dues.side, 'both');
  assert.strictEqual(dues.balance_minor, 38165);
  assert.deepStrictEqual(dues.sides, { customer: { balance_minor: 100000 }, supplier: { balance_minor: -61835 } });
  assert.strictEqual(dues.sides.customer.balance_minor + dues.sides.supplier.balance_minor, dues.balance_minor, 'GUARD: the halves sum to the net');
});
t('owed each way and netting to 0: the halves still say 5,000.00 each way (the net alone says "Settled")', () => {
  const dues = crm.net({ balance_minor: 500000 }, { balance_minor: -500000 });
  assert.strictEqual(dues.balance_minor, 0);
  assert.deepStrictEqual(dues.sides, { customer: { balance_minor: 500000 }, supplier: { balance_minor: -500000 } });
});
t('one list only, or an unread side: no halves (a half is never invented)', () => {
  assert.strictEqual(crm.net({ balance_minor: 700 }, null).sides, undefined);
  assert.strictEqual(crm.net(null, { balance_minor: -700 }).sides, undefined);
  assert.strictEqual(crm.net({ balance_minor: 700 }, { balance_minor: null }).sides, undefined);
});
t('fail-closed: a blind reader and a reader the books refuse get sides null with the net hidden, the key stays', () => {
  const dues = crm.net({ balance_minor: 100000 }, { balance_minor: -61835 });
  for (const hidden of [DuesView.blindDues(dues), DuesView.hideParty({ dues }, true).dues]) { /* the cost-blind door, and the no-money door (Y-F-05) */
    assert.strictEqual(hidden.balance_minor, null);
    assert.strictEqual(hidden.sides, null);
  }
});
console.log('  ' + pass + ' checks');
