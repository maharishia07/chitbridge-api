'use strict';
/**
 * tests/honeycomb-r31-opening.realstack.cjs - a shop with no opening balance typed, and a month before its books start (Bank rows SE1 SE2, walk rows W11 W12).
 * REQUIREMENT the opening is recorded once and only once; a month the books do not hold is never signed off.
 * HAND      worked before any run (shots/cb-structure/HONEYCOMB-23-1228.md, rows SE1 SE2). AU, GST, accrual. Books from 1 Sep, nothing in them.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/honeycomb-r31-opening.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const path = require('path');
const H = require('./lib/honeycomb-shop.cjs').honeycomb('hr31', 5);
const { API } = require('./lib/in-realstack-shop.cjs');

H.run(async () => {
  const M = await H.business('m');
  await H.withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  await H.post(M, 'books on', '/enable', { start_date: '2026-09-01' });
  const got = await H.get(M, '/accounts'), chart = got.accounts || got.rows || got;
  const code = (role) => chart.find((a) => !a.is_group && a.role === role).code;
  const bank = code('bank'), capital = code('capital'), power = code('electricity');
  const cheque = async () => H.netOf(await H.trial(M, '2026-09-30'), bank);
  const opening = () => H.call(M.own, 'POST', '/api/books/opening', { date: '2026-09-01', client_ref: 'open-' + H.RUN, require_balanced: true, rows: [{ code: bank, dr_minor: 500000 }, { code: capital, cr_minor: 500000 }] });

  await H.must('opening', opening());
  H.is('SE1 the owner records the opening', await cheque(), 500000);
  const again = await opening();
  H.ok('SE1 once only: the same again changes nothing', (await cheque()) === 500000, [again.status, again.body]);

  await H.post(M, 'power', '/entries', { narration: 'Power 110.00', date: '2026-09-12', client_ref: H.ref(1), lines: [{ code: power, dr_minor: 11000 }, { code: bank, cr_minor: 11000 }] });
  const entry = (await H.withEntity(M.id, (h) => h.query('SELECT entry_no FROM journal_entry WHERE entity_id = $1 AND source_ref IS NOT NULL ORDER BY posting_date DESC LIMIT 1', [M.id]))).rows[0].entry_no;
  const statement = await H.keep(M, bank, '2026-09-01', '2026-09-30', 489000, 1, [['2026-09-12', 'power', -11000]]);
  await H.accept(M, bank, H.ref(1), [entry]);
  await H.count(M, statement, 0);
  const signed = await H.sign(M, statement, 500000, 489000, 489000);
  H.ok('SE1 September signs at 4,890.00', signed.status < 300, [signed.status, signed.body]);

  const august = await H.keep(M, bank, '2026-08-01', '2026-08-31', 500000, 0, [['2026-08-20', 'older', 0]]);
  const before = await H.sign(M, august, 500000, 500000, 500000);
  H.ok('SE2 a month before the books start is not signed off', before.status >= 400, [before.status, before.body]);
  H.ok('SE2 and no sign-off is kept for it', !/2026-08-31/.test(JSON.stringify(await H.get(M, '/bank/log?account=' + bank))), '');
});
