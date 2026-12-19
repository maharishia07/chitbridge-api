/**
 * tests/crm-dues-disputed-supplier-keys.test.cjs — the CRM row's `dues` carries the CUSTOMER half's disputed part (DISP-G1) and the SUPPLIER half's oldest due,
 * no-terms flag and overdue word (CRM P1-1b), each built once (books-dues figuresOf), renamed once (crm-party-money crmDues), whitelisted once (dues-view crmDuesView).
 * HAND FIGURES: a customer owing 500.00 with 120.00 disputed → customer_disputed_minor 12000; a supplier we owe 300.00 due 2026-10-01 on 2026-11-16 → supplier_overdue true;
 * a both-sides party takes ONLY its customer half's 12000, never the merged figure; customers not read → null, never 0. A blind reader gets none of the supplier keys.
 * Run: node tests/crm-dues-disputed-supplier-keys.test.cjs   (no database)
 */
'use strict';
// @guard
const assert = require('assert');
const Dues = require('../lib/books-dues'), Money = require('../lib/crm-party-money'), View = require('../lib/dues-view'), Crm = require('../lib/crm');
const ctx = (sides) => ({ sides, currency: 'AUD', late: { debtors: new Map([['c', { oldest_due: '2026-09-01', no_terms: false }]]), creditors: new Map([['s', { oldest_due: '2026-10-01', no_terms: true }], ['b', { oldest_due: '2026-10-01', no_terms: false }]]) } });
const mk = (extra) => Object.assign({ balance_minor: 0, disputed_minor: 0 }, extra);
const figures = (row, sides) => Dues.figuresOf(row, ctx(sides || ['debtors', 'creditors']));
const cust = figures(mk({ party_id: 'c', side: 'customer', balance_minor: 50000, disputed_minor: 12000 }));
assert.strictEqual(cust.customer_disputed_minor, 12000);
const sup = figures(mk({ party_id: 's', side: 'supplier', balance_minor: -30000, disputed_minor: -5000 }));
assert.strictEqual(sup.customer_disputed_minor, 0); /* a supplier-only row has no customer half: 0, not its signed supplier figure */
assert.deepStrictEqual([sup.supplier_oldest_due, sup.supplier_no_terms], ['2026-10-01', true]);
const both = figures(mk({ party_id: 'b', side: 'both', balance_minor: 20000, disputed_minor: 7000, sides: { customer: { disputed_minor: 12000 }, supplier: { disputed_minor: -5000 } } }));
assert.strictEqual(both.customer_disputed_minor, 12000);
assert.strictEqual(figures(mk({ party_id: 'c', side: 'customer', disputed_minor: 99 }), ['creditors']).customer_disputed_minor, null);
const money = { rows: new Map([['b', both], ['s', sup]]) };
const dues = Money.crmDues(money, 'b', { customer: true, supplier: true });
assert.deepStrictEqual([dues.customer_disputed_minor, dues.supplier_oldest_due], [12000, '2026-10-01']);
/* the overdue word: the same isLate on the supplier's own due day, computed before the view */
const row = { dues: Object.assign({}, dues, { we_owe_minor: 30000, owes_us_minor: 0 }) };
Crm.markLate([row], 'AU', '2026-11-16');
assert.strictEqual(row.dues.supplier_overdue, true);
const none = { dues: Object.assign({}, dues, { we_owe_minor: 0, owes_us_minor: 0 }) };
Crm.markLate([none], 'AU', '2026-11-16');
assert.strictEqual(none.dues.supplier_overdue, false);
/* the view: a sighted reader of a customer-only party sees the disputed part; a blind or no-money reader, and a both-sides party, see none (null / false) */
const seen = View.crmDuesView(Object.assign({}, cust, { we_owe_minor: 0, side: 'customer', supplier_overdue: false }), false);
assert.strictEqual(seen.customer_disputed_minor, 12000);
const blind = View.crmDuesView(Object.assign({}, row.dues, { side: 'supplier' }), false), nomoney = View.crmDuesView(Object.assign({}, row.dues, { side: 'customer', we_owe_minor: 0 }), true);
assert.deepStrictEqual([blind.customer_disputed_minor, blind.supplier_oldest_due, blind.supplier_overdue], [null, '2026-10-01', true]); /* cost-blind: the figure goes, the date and the late word stand (rail146i R2) */
assert.deepStrictEqual([nomoney.customer_disputed_minor, nomoney.supplier_oldest_due, nomoney.supplier_no_terms, nomoney.supplier_overdue], [null, null, false, false]); /* a seat the books refuse gets none */
const bothView = View.crmDuesView(row.dues, false); /* we_owe_minor is not 0 → the money hides */
assert.deepStrictEqual([bothView.customer_disputed_minor, bothView.supplier_oldest_due], [null, '2026-10-01']);
console.log('crm dues disputed + supplier keys: 15 checks');
