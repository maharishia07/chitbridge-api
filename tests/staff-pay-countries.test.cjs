#!/usr/bin/env node
// @guard
/**
 * tests/staff-pay-countries.test.cjs — pay in the books, once per country pack (IN, AU, AE, NZ), through the real routes on the manual rig.
 * PROVES (hand figures, minor units):
 *   advance   500.00 given from the bank: Dr the staff ledger 50000 / Cr bank 50000; 200.00 back: Dr bank 20000 / Cr the ledger 20000; the grid names the pack's own advance group
 *   owed      a salary accrual of 4,800.00 into the pack's own payable shows 480000 owed, and "Pay staff" for 480000 posts and leaves 0
 *   warning   wages typed as an expense from the bank while they are owed are flagged in the preview (never refused); not for rent, a supplier on credit, an earlier date, a seat that may not read, or once paid
 * One child process per country (the rig keeps one shop per process). Run: CB_ENGINES_DIR=… node tests/staff-pay-countries.test.cjs
 */
'use strict';
const { spawnSync } = require('child_process');

const COUNTRIES = {
  IN: { row: null, group: 'Loans & Advances (Asset)', payable: 'salary_payable' },
  AU: { row: ['AUD', 'Australia/Sydney'], group: 'Advances and Prepayments', payable: 'wages_payable' },
  AE: { row: ['AED', 'Asia/Dubai'], group: 'Advances and prepayments', payable: 'wages_payable' },
  NZ: { row: ['NZD', 'Pacific/Auckland'], group: 'Advances and prepayments', payable: 'wages_payable' }
};

if (!process.argv[2]) {
  const failed = Object.keys(COUNTRIES).filter((code) => spawnSync(process.execPath, [__filename, code], { stdio: 'inherit' }).status !== 0);
  if (failed.length) console.log('\n  ✗ failed for ' + failed.join(', '));
  process.exitCode = failed.length ? 1 : 0;
  return;
}

const { rig, addStaffLedger, counter, SUPP } = require('./support/books-manual-rig.cjs');
const code = process.argv[2], country = COUNTRIES[code];
const row = country.row && { country: code, currency_code: country.row[0], timezone: country.row[1], gstn: null, policy_flags: { gst_registration: 'regular' } };

(async () => {
  const R = await rig(row, '2026-11-30');
  if (!R) return;
  const { q } = R, { ok, eq, done } = counter();
  let presses = 0;
  const event = (kind, extra) => Object.assign({ kind, client_ref: code + '-' + ++presses }, extra);
  const post = (kind, extra) => q('POST', '/events', { event: event(kind, extra) });
  const preview = async (kind, extra) => (await q('POST', '/preview', { event: event(kind, extra) })).body;
  const sides = (reply) => (reply.lines || []).map((line) => [String(line.code), line.dr_minor, line.cr_minor]);
  const owed = async () => ((await q('GET', '/bs?asOf=2026-10-31')).body.wages_owed || {}).wages_payable_minor;
  const flagOf = (reply) => (reply.flags || []).find((flag) => flag && flag.code === 'WAGES_STILL_OWED');
  const said = (reply) => JSON.stringify(reply).slice(0, 300);
  console.log('\n== ' + code);

  /* ── a staff advance and its recovery ── */
  const catalogue = (await q('GET', '/events')).body;
  const grid = catalogue.events;
  const wagesCode = String(catalogue.picks.expense_class.find((item) => item.role === 'wages').code);
  const accounts = (await q('GET', '/accounts')).body.accounts;
  const group = accounts.find((account) => account.is_group && account.name === country.group);
  ok('the pack has the group ' + country.group, !!group);
  const groupKey = grid.find((entry) => entry.kind === 'staff_advance').ledger_group;
  eq('both advance rows of the grid name one group, field and row alike', grid.filter((entry) => ['staff_advance', 'advance_recovered'].includes(entry.kind)).map((entry) => [entry.ledger_group, entry.fields[0].group]), [[groupKey, groupKey], [groupKey, groupKey]]);
  eq('that group is the country\'s own', groupKey, code === 'IN' ? 'loans_advances_asset' : 'advances');
  const ledger = await addStaffLedger(R, 'Advance - Sam', country.group);
  const advance = { ledger: ledger.code, from: 'bank', amount: 500, date: '2026-10-20' };
  const shown = await preview('staff_advance', advance);
  const bank = (sides(shown).find((line) => line[0] !== String(ledger.code)) || [])[0];
  eq('advance 500.00: Dr the staff ledger, Cr the bank', sides(shown), [[String(ledger.code), 50000, 0], [bank, 0, 50000]]);
  const given = await post('staff_advance', advance);
  ok('the advance posts', given.status === 200 && given.body.ok, said(given.body));
  const back = { ledger: ledger.code, into: 'bank', amount: 200, date: '2026-10-28' };
  eq('200.00 back: Dr the bank, Cr the staff ledger', sides(await preview('advance_recovered', back)), [[bank, 20000, 0], [String(ledger.code), 0, 20000]]);
  const recovered = await post('advance_recovered', back);
  ok('the recovery posts', recovered.status === 200 && recovered.body.ok, said(recovered.body));
  const wrong = await post('staff_advance', Object.assign({}, advance, { ledger: wagesCode }));
  ok('a ledger outside that group is still refused, naming the group', wrong.status === 400 && JSON.stringify(wrong.body).includes(country.group), said(wrong.body));

  /* ── wages owed, warned about, then paid ── */
  const wages = (extra) => Object.assign({ class: 'wages', amount: 4800, paid_from: 'bank', date: '2026-10-31' }, extra);
  ok('nothing owed: no warning', !flagOf(await preview('expense', wages())));
  const accrual = await post('journal', { date: '2026-10-31', narration: 'Salary of October, not yet paid', lines: [{ account: 'salary', dr: 4800, cr: 0 }, { account: country.payable, dr: 0, cr: 4800 }] });
  ok('the accrual posts', accrual.status === 200 && accrual.body.ok, said(accrual.body));
  eq('4,800.00 is owed, read from the pack\'s own payable', await owed(), 480000);
  const warned = await preview('expense', wages());
  ok('the same wages typed as an expense are flagged', !!flagOf(warned) && flagOf(warned).message.includes('4,800.00') && flagOf(warned).message.includes('wages'), said(warned.flags));
  ok('…and not refused', warned.ok === true && !warned.refusals.length, said(warned.refusals));
  const byCode = await preview('expense', wages({ class: wagesCode }));
  ok('flagged when the class is sent as a code (' + wagesCode + ')', !!flagOf(byCode), said({ flags: byCode.flags, refusals: byCode.refusals }));
  ok('flagged for salaries', !!flagOf(await preview('expense', wages({ class: 'salary' }))));
  ok('no flag for rent', !flagOf(await preview('expense', wages({ class: 'rent' }))));
  ok('no flag for a supplier on credit (no money left)', !flagOf(await preview('expense', wages({ paid_from: undefined, supplier: SUPP }))));
  ok('no flag for money dated before the pay entry (owed is read at the money\'s own date)', !flagOf(await preview('expense', wages({ date: '2026-10-30' }))));
  R.asStaff();
  const hidden = await preview('expense', wages());
  ok('a seat that may not read is told no figure', !flagOf(hidden) && !JSON.stringify(hidden).includes('4,800'), said(hidden));
  R.asOwner();
  const paid = await post('staff_payment', { pays: 'net_wages', amount_minor: 480000, date: '2026-10-31', paid_from: 'bank' });
  ok('Pay staff posts the 4,800.00', paid.status === 200 && paid.body.ok, said(paid.body));
  eq('nothing is owed after it', await owed(), 0);
  ok('and no warning after it', !flagOf(await preview('expense', wages())));

  /* ── Australia: super, from a pay run and from an accrual ── */
  if (code === 'AU') {
    const run = await post('pay_run', { gross: 6000, withheld: 1200, super: 720, date: '2026-10-31' });
    ok('the pay run posts', run.status === 200 && run.body.ok, said(run.body));
    const sup = wages({ class: 'superannuation', amount: 720 });
    const flag = flagOf(await preview('expense', sup));
    ok('super typed as an expense names the 720.00 of super', !!flag && flag.message.includes('720.00') && flag.message.includes('super'), said(flag));
    ok('wages after a pay run name the 4,800.00', (flagOf(await preview('expense', wages())) || { message: '' }).message.includes('4,800.00'));
    await post('staff_payment', { pays: 'super', amount_minor: 72000, date: '2026-10-31', paid_from: 'bank' });
    const after = flagOf(await preview('expense', sup));
    ok('super paid, wages still owed: super typed as an expense names the wages payable (an accrual of super sits there)', !!after && after.message.includes('4,800.00'), said(after));
  }

  R.close();
  done();
})().catch((error) => { console.error(error.stack); process.exitCode = 1; });
