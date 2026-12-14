// @guard
/**
 * tests/fin-15b-buckets-balance.test.cjs — FIN-15b: on a /dues row the ageing buckets and the balance are one set of figures: buckets total - advance_minor = balance_minor, even when a bill is disputed (a disputed bill cannot take an advance).
 * OWNS      six hand-computed cases (plain · disputed · advance covers · advance over-covers · disputed + advance · disputed + ok bill + advance): the two carried totals agree; disputed_minor is the disputed bill's own figure
 * CALLED BY npm test (pure node, no database)   FLOW  items → books-engines.dues → books-dues-rows.partyRow
 * CARD      16-finance/receivables-and-payables
 */
'use strict';
const path = require('path');
const H = require('./support/books-harness.cjs');
if (!H.enginesSrc().dir) { console.log('\n   SKIP: ' + H.enginesSrc().why + '\n'); process.exit(1); }
const E = require(path.join(H.API, 'lib', 'books-engines'));
const PACK = require(path.join(H.API, 'lib', 'regulation')).packFor('IN');
const Rows = require(path.join(H.API, 'lib', 'books-dues-rows'));
let pass = 0, fail = 0;
const t = (label, got, want) => { const same = JSON.stringify(got) === JSON.stringify(want); same ? pass++ : fail++; console.log('  ' + (same ? 'ok  ' : 'FAIL') + '  ' + label + (same ? '' : '\n      got  ' + JSON.stringify(got) + '\n      want ' + JSON.stringify(want))); };
let seq = 0;
const item = (o) => Object.assign({ item_id: 'i-' + (++seq), party: 'c1', party_id: 'c1', side: 'receivable', currency: 'INR' }, o);
const bill = (ref, minor) => item({ ref_kind: 'bill', kind: 'sale', ref, against_ref: ref, amount_minor: minor, date: '2026-10-01', doc_date: '2026-10-01', due_date: '2026-10-31' });
const paid = (ref, minor) => item({ ref_kind: 'advance', kind: 'payment', ref, against_ref: ref, amount_minor: minor, date: '2026-10-10' });
const dispute = (ref) => item({ ref_kind: 'status', kind: 'status', ref, against_ref: ref, amount_minor: 0, status: 'disputed', date: '2026-10-05' });
const ctx = { currency: 'INR', ageOpts: () => ({ creditDaysOf: () => null }) }, needs = { by_party: new Map() };
const rowOf = (items) => {
  const dues = E.dues(items, '2026-11-16', 'receivable', { pack: PACK });
  const docs = Object.keys(dues.open.by_ref).map((ref) => dues.open.by_ref[ref]).filter((d) => String(d.party) === 'c1');
  return Rows.partyRow(ctx, 'debtors', 'c1', dues, docs, needs);
};
const aged = (row) => Object.keys(row.buckets).reduce((sum, key) => sum + row.buckets[key], 0);
/** the two carried totals and the parts, one line */
const figures = (row) => ({ balance: row.balance_minor, aged: aged(row), advance: row.advance_minor, disputed: row.disputed_minor });

/* hand, minor units (1,000.00 = 100000): */
t('plain bill 1,000.00: balance 1,000.00, aged 1,000.00, no advance', figures(rowOf([bill('B1', 100000)])), { balance: 100000, aged: 100000, advance: 0, disputed: 0 });
t('disputed bill 1,000.00: balance and aged 1,000.00, disputed 1,000.00', figures(rowOf([bill('B1', 100000), dispute('B1')])), { balance: 100000, aged: 100000, advance: 0, disputed: 100000 });
t('bill 1,000.00 and 400.00 on account, undisputed: the advance covers, balance 600.00 = aged 600.00', figures(rowOf([bill('B1', 100000), paid('P1', -40000)])), { balance: 60000, aged: 60000, advance: 0, disputed: 0 });
t('bill 1,000.00 and 1,700.00 paid: nothing aged, 700.00 on account, balance -700.00', figures(rowOf([bill('B1', 100000), paid('P1', -170000)])), { balance: -70000, aged: 0, advance: 70000, disputed: 0 });
const held = figures(rowOf([bill('B1', 100000), dispute('B1'), paid('P1', -40000)]));
t('disputed bill 1,000.00 and 400.00 on account: the advance is NOT used against a disputed bill: aged 1,000.00, advance 400.00, balance 600.00', held, { balance: 60000, aged: 100000, advance: 40000, disputed: 100000 });
t('the carried totals agree: aged - advance = balance (disputed case)', held.aged - held.advance, held.balance);
const mixed = figures(rowOf([bill('B1', 100000), dispute('B1'), bill('B2', 50000), paid('P1', -70000)]));
t('disputed 1,000.00 + ok bill 500.00 + 700.00 on account: the ok bill is covered (500.00), 200.00 stays on account: aged 1,000.00, balance 800.00', mixed, { balance: 80000, aged: 100000, advance: 20000, disputed: 100000 });
t('the carried totals agree: aged - advance = balance (mixed case)', mixed.aged - mixed.advance, mixed.balance);
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
