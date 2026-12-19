// @guard
/**
 * books-reclass.test.cjs — MOVEIN-RECLASS-1 (the owner 16 Dec 2026): a ledger's class change applies from the month AFTER it is made; earlier months and lodged returns keep the old class.
 * HAND CASE (AU shop, FY 1 Jul, minor units): ledger "Imported Mystery" sits in NON-CURRENT ASSETS (an import default). Journals, each against the bank ledger:
 *   5 Nov 2026 Dr Mystery 1,000.00 · 20 Dec 2026 Dr Mystery 200.00 · (the owner moves it to EXPENSES on 10 Dec 2026: effective 1 Jan 2027) · 15 Jan 2027 Dr Mystery 300.00.
 *   Nov P&L: expenses 0 · Dec P&L: expenses 0 (still an asset) · Jan P&L: expenses 30,000 (A$300.00), profit -30,000.
 *   Trial balance: Dr = Cr on every day; at 31 Jan two rows for the ledger (120,000 old part, 30,000 new part) adding to the account's whole 150,000.
 *   UNDONE (no link): Jan expenses 0, the 300.00 sits in the asset: the figure above comes only from the link.
 * Also: BAS return identical with and without the reclass; refused: dark flag, a role ledger, a group, the same group, a statement change not said, no reason; moved twice (back again); a move made in May.
 */
'use strict';
process.env.NODE_ENV = 'test';
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = 'bbbbbbbb-6666-4111-8111-161216121612';
(async () => {
  if (!H.enginesSrc().dir) { console.log('SKIP: ' + H.enginesSrc().why); process.exitCode = 1; return; }
  const X = H.load();
  const CLOCK = require('../lib/shop-clock');
  const R = require('../lib/books-reclass');
  X.T.identities.push({ identity_id: SHOP, gstn: '12345679016', display_name: 'Reclass Grocer', country: 'AU', policy_flags: { gst_registration: 'regular' } });
  CLOCK.set('2026-11-06T02:00:00Z');
  await X.store.saveSetting(X.db, SHOP, { enabled: false, country: 'AU', fy_start_month: 7, functional_currency: 'AUD' });
  await X.B.enable(null, SHOP, { by: SHOP });
  await X.store.lowerStart(X.db, SHOP, '2026-07-02T00:00:00Z');
  const chart = () => X.T.accounts.filter((a) => a.entity_id === SHOP);
  const assets = chart().find((a) => a.is_group && /non-current assets/i.test(a.name)), expenses = chart().find((a) => a.is_group && a.nature === 'expense');
  const bank = chart().find((a) => a.role === 'bank') || chart().find((a) => a.role === 'cash');
  ok('the AU chart has a non-current assets group, an expense group and a bank ledger', !!(assets && expenses && bank), JSON.stringify([assets && assets.name, expenses && expenses.name, bank && bank.role]));
  const mystery = await X.B.addAccount(null, SHOP, { name: 'Imported Mystery', parent_id: assets.account_id, by: SHOP });
  const journal = (date, amount) => X.B.postEntry(X.db, SHOP, { type: 'manual', owner: true, date, currency: 'AUD', narration: 'mystery', source_ref: 'k:' + date + ':' + amount, lines: [{ account: mystery.code, dr: amount }, { account: bank.code, cr: amount }] });
  await journal('2026-11-05', 1000);
  CLOCK.set('2026-12-10T02:00:00Z');
  await journal('2026-12-20', 200);
  const call = (over) => R.reclass(X.db, SHOP, Object.assign({ account_id: mystery.account_id, to_group_id: expenses.account_id, why: 'it was depreciation', statement_change: true, by: SHOP }, over));
  const refused = async (over) => { try { await call(over); return { message: 'NOT REFUSED' }; } catch (e) { return e; } };
  delete process.env.CB_RECLASS;
  ok('dark: refused RECLASS_OFF until the flag is on', (await refused()).code === 'RECLASS_OFF');
  process.env.CB_RECLASS = 'on';
  ok('a bank ledger (it holds a role) is refused', /how the books find/.test((await refused({ account_id: bank.account_id })).message));
  ok('a group is refused', /group cannot be moved/.test((await refused({ account_id: assets.account_id })).message));
  ok('the group it is already in is refused', /already in that group/.test((await refused({ to_group_id: assets.account_id })).message));
  ok('a statement change not said is refused with its code', (await refused({ statement_change: false })).code === 'RECLASS_STATEMENT_CHANGE');
  ok('a ledger or group of ANOTHER shop is refused (both are read from this shop only)', /no such ledger/i.test((await refused({ account_id: '00000000-0000-4000-8000-0000000000ff' })).message) && /Pick the group/.test((await refused({ to_group_id: '00000000-0000-4000-8000-0000000000ff' })).message));
  ok('a reason is needed', /why/i.test((await refused({ why: ' ' })).message));
  const readAll = async () => {
    const pl = (a, b) => X.B.profitAndLoss(X.db, SHOP, a, b);
    return { nov: await pl('2026-11-01', '2026-11-30'), dec: await pl('2026-12-01', '2026-12-31'), jan: await pl('2027-01-01', '2027-01-31'), tbDec: await X.B.trialBalance(X.db, SHOP, '2026-12-31'), tbJan: await X.B.trialBalance(X.db, SHOP, '2027-01-31'), bsDec: await X.B.balanceSheet(X.db, SHOP, '2026-12-31') };
  };
  CLOCK.set('2027-01-15T02:00:00Z');
  await journal('2027-01-15', 300);
  CLOCK.set('2026-12-10T02:00:00Z');
  const before = await readAll();
  const done = await call();
  ok('effective from the first day of the NEXT month, said in words', done.effective_from === '2027-01-01' && /From 1 January 2027/.test(done.words) && /stays where it is/.test(done.words), JSON.stringify(done));
  CLOCK.set('2027-01-15T02:00:00Z');
  const after = await readAll();
  const exp = (pl) => pl.total_expenses_minor;
  ok('hand: Jan expenses 0 before, 30,000 after (A$300.00), profit -30,000', exp(before.jan) === 0 && exp(after.jan) === 30000 && after.jan.profit_minor === -30000, JSON.stringify([exp(before.jan), exp(after.jan), after.jan.profit_minor]));
  ok('November and December P&L are untouched (same totals before and after) and Dec expenses are 0', JSON.stringify([before.nov.total_expenses_minor, before.nov.profit_minor, before.dec.total_expenses_minor, before.dec.profit_minor]) === JSON.stringify([after.nov.total_expenses_minor, after.nov.profit_minor, after.dec.total_expenses_minor, after.dec.profit_minor]) && exp(after.dec) === 0);
  const tbTotal = (tb) => JSON.stringify([tb.total_dr_minor, tb.total_cr_minor]);
  ok('trial balance Dr = Cr on both days, totals did not move', after.tbJan.total_dr_minor === after.tbJan.total_cr_minor && after.tbDec.total_dr_minor === after.tbDec.total_cr_minor && tbTotal(before.tbJan) === tbTotal(after.tbJan), tbTotal(before.tbJan) + ' ' + tbTotal(after.tbJan));
  const rowsOf = (tb) => (tb.rows || []).filter((r) => String(r.name).indexOf('Imported Mystery') === 0);
  const net = (r) => Number(r.debit_minor || 0) - Number(r.credit_minor || 0);
  ok('31 Jan: two rows for the ledger, 120,000 and 30,000 (its whole 150,000)', rowsOf(after.tbJan).length === 2 && rowsOf(after.tbJan).map(net).sort((a, b) => a - b).join() === '30000,120000', JSON.stringify(rowsOf(after.tbJan)));
  ok('31 Dec: one row, the same figure as before the move', rowsOf(after.tbDec).length === 1 && net(rowsOf(after.tbDec)[0]) === 120000 && JSON.stringify(rowsOf(before.tbDec).map(net)) === JSON.stringify(rowsOf(after.tbDec).map(net)));
  ok('the balance sheet of 31 Dec is untouched by the move', JSON.stringify(before.bsDec) === JSON.stringify(after.bsDec));
  const P = require('../lib/books-period'), setting = await X.store.setting(X.db, SHOP);
  const ret = async () => JSON.stringify(await P.taxReturn(SHOP, setting, {}).catch((e) => 'refused:' + e.message));
  const withLink = await ret(); const held = X.T.reclass.splice(0);
  const without = await ret(); X.T.reclass.push(...held);
  ok('BAS return identical with and without the reclass', withLink === without && withLink.length > 20, withLink.slice(0, 160));
  const held2 = X.T.reclass.splice(0); const undone = await X.B.profitAndLoss(X.db, SHOP, '2027-01-01', '2027-01-31'); X.T.reclass.push(...held2);
  ok('undone: no link = Jan expenses 0 (the 30,000 comes only from the link)', exp(undone) === 0);
  CLOCK.set('2027-01-20T02:00:00Z');
  const back = await call({ to_group_id: assets.account_id, why: 'it was an asset after all' });
  ok('moved twice: another row, back in assets from 1 Feb; the first stays', back.effective_from === '2027-02-01' && X.T.reclass.length === 2 && back.code !== done.code);
  CLOCK.set('2027-05-20T02:00:00Z');
  const cross = await call({ to_group_id: expenses.account_id, why: 'again' });
  ok('a move made in May takes effect 1 June', cross.effective_from === '2027-06-01');
  const L = require('../lib/books-class-as-at'), idx = L.indexOf(await X.store.reclassLinks(X.db, SHOP));
  ok('one reader: own code before 1 Jan, segment 1 from 1 Jan, segment 2 from 1 Feb, segment 3 from 1 Jun', L.codeAt(idx, mystery.code, '2026-12-31') === mystery.code && L.codeAt(idx, mystery.code, '2027-01-31') === done.code && L.codeAt(idx, mystery.code, '2027-02-01') === back.code && L.codeAt(idx, mystery.code, '2027-06-01') === cross.code);
  console.log(pass + ' passed, ' + fail + ' failed');
  if (fail) process.exitCode = 1;
})().catch((e) => { console.log('CRASH ' + (e && e.stack || e)); process.exitCode = 1; });
