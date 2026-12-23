#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/sold-cash-ledgers.test.cjs - FW5-01 (23 Dec 2026): the Sold rule finds its cash ledgers by the ONE predicate (books-store-sql.cashLedgerSql, the SQL twin of
 * cash-roles.inRoleGroup), never by role alone. Both directions: a card taking banked to an owner-added (role-less) bank ledger counts, with its currency, so Sales by month
 * keeps the month; a suspense ledger, a role-less ledger in another group and a sales / debtors sibling do not. Hand: invoices on credit 1,650 + 3,300 + 880 = 5,830 and
 * card takings 990 (main bank) + 660 (second bank) = 1,650 -> Sold 7,480.00 (748000).
 * OWNS the offline proof of the one cash-ledger finder.   CALLED BY scripts/guards.cjs.   CARD 26-reporting-mis-and-bi
 */
'use strict';
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = '';
const S = require('../lib/books-store'), M = require('./support/books-memory.cjs'), SQL = require('../lib/books-store-sql');
let pass = 0, fail = 0;
const t = (name, got, want) => { const a = JSON.stringify(got), b = JSON.stringify(want); if (a === b) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + '\n     got  ' + a + '\n     want ' + b); } };
(async () => {
  const E = '11111111-1111-4111-8111-111111111111', store = M.create(), T = store.T;
  const acc = (id, code, role, parent, extra) => T.accounts.push(Object.assign({ account_id: id, entity_id: E, code, name: code, role, parent_id: parent, is_group: false }, extra || {}));
  acc('g-bank', '1500', null, 'g-assets', { is_group: true }); acc('g-other', '1900', null, 'g-assets', { is_group: true });
  acc('main', '1510', 'bank', 'g-bank'); acc('second', '1501', null, 'g-bank'); acc('susp', '1999', 'suspense', 'g-bank'); acc('stray', '1901', null, 'g-other');
  acc('debt', '1200', 'debtors', 'g-ar'); acc('debt2', '1201', null, 'g-ar'); acc('sales', '4000', 'sales', 'g-inc');
  let n = 0;
  const sale = (day, lines) => { const id = 'e' + (++n); T.entries.push({ entry_id: id, entity_id: E, event_type: 'sale_bill', posting_date: day, source_chit_ids: ['c' + n] }); lines.forEach(([account, dr, cr]) => T.lines.push({ entry_id: id, entity_id: E, account_id: account, dr_minor: dr, cr_minor: cr, currency: 'AUD' })); };
  sale('2026-10-05', [['debt', 165000, 0], ['sales', 0, 165000]]); sale('2026-11-05', [['debt', 330000, 0], ['sales', 0, 330000]]); sale('2026-11-20', [['debt', 88000, 0], ['sales', 0, 88000]]);
  sale('2026-12-01', [['main', 99000, 0], ['sales', 0, 99000]]);
  sale('2026-12-14', [['second', 66000, 0], ['sales', 0, 66000]]);
  const days = await store.soldByDay(null, E, {});
  t('hand: Sold = 5,830 on credit + 990 + 660 banked = 7,480.00', days.reduce((x, d) => x + d.sold.minor, 0), 748000);
  t('December is there, with its currency (Sales by month keeps the month)', days.filter((d) => d.day >= '2026-12-01').map((d) => [d.day, d.sold.minor, d.sold.currency]), [['2026-12-01', 99000, 'AUD'], ['2026-12-14', 66000, 'AUD']]);
  t('taken (what came in across the counter) holds the second bank too: 990 + 660', days.reduce((x, d) => x + d.taken.minor, 0), 165000);
  /* the other direction: these never count */
  sale('2026-12-15', [['susp', 50000, 0], ['sales', 0, 50000]]); sale('2026-12-16', [['stray', 70000, 0], ['sales', 0, 70000]]); sale('2026-12-17', [['debt2', 30000, 0], ['sales', 0, 30000]]);
  const after = await store.soldByDay(null, E, { from: '2026-12-15', to: '2026-12-31' });
  t('a suspense ledger, a role-less ledger in another group and a role-less debtors sibling do not count', after.map((d) => [d.sold.minor, d.taken.minor]), [[0, 0], [0, 0], [0, 0]]);
  /* the SQL text: no role-only finder for sold / taken */
  const text = S.soldEntriesSql('$1::uuid', {});
  t('the Sold fragment finds sold and taken ledgers through cashLedgerSql, never role = ANY(cash roles)', [text.includes(SQL.cashLedgerSql('la', '$1::uuid')), /role = ANY\(ARRAY\['cash'/.test(text)], [true, false]);
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exit(1); });
