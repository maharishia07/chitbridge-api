// @guard
'use strict';
/**
 * CARD  16-finance/cash-position
 * OWNER cb-accounting · RISK money
 * tests/cash-overdrawn-by-ledger.test.cjs — an account in credit no longer hides an overdrawn one (31 Dec 2026). Figures by hand, cents. No DB, no network.
 */
const assert = require('./support/counted-assert.cjs');
const { channelRows, apartFromTransit } = require('../lib/cash-channels');
const { overdraftFigures, splitOpening } = require('../lib/books-cashflow-opening');

const ledger = (code, role, net_minor) => ({ code, name: code, role, net_minor, group: 'bank_accounts' });
/** → [cash as the net, overdraft, the bank figure] */
const read = (list) => {
  const { opening } = apartFromTransit(channelRows(Object.fromEntries(list.map((one) => [one.code, one])), 'AUD', { bank: 'bank_accounts', cash: 'cash_on_hand' }));
  return [opening.reduce((total, row) => total + row.balance_minor, 0), overdraftFigures(opening, 'AUD').overdraft_minor, splitOpening(opening, 'AUD').bank_minor];
};
const bank = (net) => ledger('1500', 'bank', net), second = (net) => ledger('1501', null, net);

/* the walked shop: in credit 12,350 + 1,000 + 2,000 + 50 = 15,400; overdrawn 5,000 + 400 = 5,400; net 10,000 */
assert.deepStrictEqual(read([bank(1235000), second(100000), ledger('1502', null, -500000), ledger('1503', null, -40000), ledger('1504', null, 200000), ledger('1505', null, 5000)]), [1000000, 540000, 1000000]);
assert.deepStrictEqual(read([bank(100000), second(-30000)]), [70000, 30000, 70000], 'one in credit, one overdrawn');
assert.deepStrictEqual(read([bank(-20000), second(-30000)]), [-50000, 50000, -50000], 'both overdrawn');
assert.deepStrictEqual(read([bank(20000), second(30000)]), [50000, 0, 50000], 'both in credit');
assert.deepStrictEqual(read([bank(0), second(-30000)]), [-30000, 30000, -30000], 'one exactly nothing');
assert.deepStrictEqual(read([bank(100000), second(-30000), ledger('2020', 'bank_od', -70000)]), [70000, 30000, 70000], 'the overdraft ledger 2020 is not a cash ledger: nothing counted twice');
assert.strictEqual(Object.prototype.hasOwnProperty.call(channelRows({ a: bank(-20000) }, 'AUD', {})[0], 'overdrawn_minor'), false, 'a row whose net says it all carries nothing new');
console.log('  ok  overdrawn, ledger by ledger');
