// @guard
/* ACC-604: a newer pack takes a ledger number or name the shop already uses. The book never stops; the shop's ledger keeps number, name and figures; the pack's gives way.
 * CALLED BY the test library (api T1). Run: node tests/pack-clash-1225.test.cjs
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
'use strict';
const path = require('path');
const lib = (name) => require(path.join(__dirname, '..', 'lib', name));
const PC = lib('pack-clash'), E = lib('books-engines'), REG = lib('regulation'), GR = lib('gst-returns'), Books = lib('books'), ChartRows = lib('books-chart-rows');
let failed = 0, ran = 0;
const ok = (name, pass, seen) => { ran++; if (!pass) failed++; console.log((pass ? '  ok   ' : '  FAIL ') + name + (pass ? '' : ' -> ' + JSON.stringify(seen))); };

const pack = REG.packFor('AU');
const own = (code, name, extra) => Object.assign({ code, name, role: null, active: true }, extra);
const ledger = (usedPack, key) => E.packs().accountOf(usedPack, key);
const spend = (usedPack, amount) => E.posting().post({ type: 'expense', class: 'wages', date: '2026-11-05', currency: 'AUD', amount, paid_from: 'cash' }, { pack: usedPack, functional: 'AUD' });
const groupOf = (key) => (pack.groups || []).find((group) => group.code === key);
const groupRow = (key) => ({ account_id: key, is_group: true, code: E.groupCode(groupOf(key)), name: key });
const inGroup = (key, code, name, extra) => Object.assign(own(code, name), { account_id: code + name, parent_id: key, is_group: false }, extra);
const chartOf = (rows) => ['operating_expenses', 'current_liabilities'].map(groupRow).concat(rows);
const joinedRow = (usedPack, chart, code) => E.chartRows(E.packWith(usedPack, chart)).find((row) => !row.is_group && String(row.code) === String(code));

/* the shop's own 6015 "Wages" (the pack's wages ledger is 6015) */
const one = PC.apply(pack, [own('6015', 'Wages')]);
const moved = ledger(one.pack, 'wages').code;
ok('number: the standard wages ledger takes the next free number', moved === '6016', moved);
ok('number: 6015 is no longer the pack\'s', ledger(one.pack, '6015') === null, ledger(one.pack, '6015'));
ok('name: the standard one is "Wages (standard)"', ledger(one.pack, 'wages').name === 'Wages (standard)', ledger(one.pack, 'wages').name);
ok('number and name at once are both told', one.moves.length === 1 && one.renames.length === 1, one);
ok('"(standard)" is skipped when a ledger already has that name', ledger(PC.apply(pack, [own('6015', 'Wages'), own('6998', 'Wages (standard)')]).pack, 'wages').name === 'Wages (standard 2)', 'name');

/* the pay run of 2,000.00: posted by role, and found where the first use looks for it */
const chart = chartOf([inGroup('operating_expenses', '6015', 'Wages')]);
const posted = spend(E.packWith(pack, chart), 2000);
const debit = (posted.lines || []).find((line) => line.dr_minor);
ok('2,000.00 posts on the standard ledger', !!debit && debit.code === moved && debit.dr_minor === 200000, posted);
const found = joinedRow(pack, chart, moved);
ok('first use finds the ledger to add, with its role and name', !!found && found.role === 'wages' && found.name === 'Wages (standard)', found);
ok('the own 6015 is still the shop\'s, with no role', ledger(E.packWith(pack, chart), '6015').role === null, ledger(E.packWith(pack, chart), '6015'));

/* the number holds */
const nextOwn = E.packs().nextCode(one.pack, 'operating_expenses', ['6015', '6000']);
ok('a new own ledger is not offered the standard one\'s number', !!nextOwn && nextOwn !== moved, [nextOwn, moved]);
const written = [own('6015', 'Wages'), own('6016', 'Wages (standard)', { role: 'wages' })];
ok('once written, it is held by its role', ledger(PC.apply(pack, written).pack, 'wages').code === '6016' && PC.apply(pack, written).moves[0].held === true, PC.apply(pack, written).moves);

/* a later version adds a ledger on the number given */
const later = Object.assign({}, pack, { ledgers: pack.ledgers.concat({ role: 'later_thing', code: '6016', name: 'Later thing', group: 'operating_expenses' }) });
const after = PC.apply(later, written);
ok('a later pack ledger on 6016 gives way, wages stays', ledger(after.pack, 'wages').code === '6016' && ledger(after.pack, 'later_thing').code !== '6016', after.moves);

/* name only: own "Staff deductions payable" against the pack's 2440 */
const free = E.packs().nextCode(pack, 'current_liabilities', []);
const deductions = ledger(PC.apply(pack, [own(free, 'Staff deductions payable')]).pack, 'deductions_payable');
ok('name only: 2440 keeps its number, named (standard)', deductions.code === '2440' && deductions.name === 'Staff deductions payable (standard)', deductions);

/* odd own ledgers never stop the book */
const odd = chartOf([inGroup('operating_expenses', '4990', 'Old sales'), inGroup('operating_expenses', '61A', 'Letters'), inGroup('operating_expenses', '6997', ''), inGroup('operating_expenses', '6996', 'Twice'), inGroup('operating_expenses', '6995', 'Twice')]);
let read = null, threw = null;
try { read = E.packWith(pack, odd); } catch (err) { threw = err.message; }
ok('outside its group, not 4 digits, nameless, twice named: the join still reads', !threw && !!read, threw);
ok('each is read under its own group', !!read && ledger(read, '4990').group === 'operating_expenses' && !!ledger(read, '6995'), read && ledger(read, '4990'));
const told = [];
PC.addClashRows((kind, count, words) => told.push(words), { country: 'AU', ledger_marks: odd.filter((row) => !row.is_group).map((row) => Object.assign({ group_code: E.groupCode(groupOf('operating_expenses')) }, row)) });
ok('and told to the accountant', told.length === 1 && /4990/.test(told[0]) && /4 digits/.test(told[0]) && /same name/.test(told[0]) && /no name/.test(told[0]), told);

/* BAS W1 goes by role: a pay run 2,000.00 and a journal 100.00 on the standard ledger; 1,000.00 on the own 6015 changes nothing */
const tag = pack.returns.payg.tag;
const onStandard = [{ role: 'wages', for: tag, dr_minor: 200000, cr_minor: 0 }, { role: 'wages', for: tag, dr_minor: 10000, cr_minor: 0 }];
const w1 = (rows) => (GR.returnFor(one.pack, '2026-Q2', rows).boxes.find((box) => box.code === 'W1') || {}).amount_minor;
ok('W1 is 2,100.00, with or without 1,000.00 on the own ledger', w1(onStandard) === 210000 && w1(onStandard.concat({ role: null, dr_minor: 100000, cr_minor: 0 })) === 210000, [w1(onStandard)]);

/* a move-in file's "Wages" finds the shop's own 6015 by name, the same ledger each run */
const Names = lib('move-in-names');
const mine = { account_id: 'a', code: '6015', name: 'Wages', role: null }, standard = { account_id: 'b', code: '6016', name: 'Wages (standard)', role: 'wages' };
const index = { bySource: new Map(), byName: new Map([['wages', mine], ['wages (standard)', standard]]), byRole: new Map([['wages', standard]]) };
ok('move-in "Wages" lands on the own ledger, once, both runs', Names.ledgerOfAccount(index, '', 'Wages') === mine && Names.ledgerOfAccount(index, '', 'Wages') === mine, Names.ledgerOfAccount(index, '', 'Wages'));
ok('move-in "Wages and salaries" (no ledger of that name) finds the standard one by role', Names.ledgerOfAccount(index, '', 'Wages and salaries') === standard, Names.ledgerOfAccount(index, '', 'Wages and salaries'));

/* the other door, the accounts file: it takes the ROLE first, so "Wages" goes to the standard ledger; with the standard one not in the chart yet, to the own 6015 */
const MoveIn = lib('move-in');
const fileTarget = (chart) => {
  const ctx = { index: MoveIn.chartIndex({ chart, pack }), map: { roleFor: () => null, groupFor: () => null }, source: 'xero', srcWord: 'Xero', claimed: new Map() };
  const answer = MoveIn.accountTarget(ctx, { line: 2 }, { name: 'Wages', type: '', code: '', what: 'account Wages', nature: 'expense' });
  return answer && answer.data && answer.data.account_id;
};
const ownRow = Object.assign({ nature: 'expense' }, mine), standardRow = Object.assign({ nature: 'expense' }, standard);
ok('accounts file, standard present: the standard wages ledger', fileTarget([ownRow, standardRow]) === 'b', fileTarget([ownRow, standardRow]));
ok('accounts file, standard absent: the own 6015', fileTarget([ownRow]) === 'a', fileTarget([ownRow]));
ok('journals or trial balance, standard absent: the own 6015', Names.ledgerOfAccount({ bySource: new Map(), byName: new Map([['wages', mine]]), byRole: new Map() }, '', 'Wages') === mine, null);

/* a ledger whose group the pack does not have is left out of the statements, never added into another group, and it is told */
const lost = [];
PC.addClashRows((kind, count, words) => lost.push(words), { country: 'AU', ledger_marks: [own('7999', 'No class', { group_code: '9999' })] });
ok('a ledger under no known group is told, not added up elsewhere', lost.length === 1 && /7999/.test(lost[0]) && /no group/.test(lost[0]) && ledger(E.packWith(pack, chartOf([Object.assign(own('7999', 'No class'), { account_id: 'z', parent_id: 'nowhere', is_group: false })])), '7999') === null, lost);

/* a closed quarter: read with the old pack against today's chart, the same to the cent */
const old = REG.packFor('AU', '1.0.17');
const then = chartOf([inGroup('operating_expenses', '6015', 'Wages')]);
const today = then.concat(inGroup('current_liabilities', '2440', 'Staff deductions payable', { role: 'deductions_payable' }), inGroup('operating_expenses', '6016', 'Wages (standard)', { role: 'wages' }));
const line = (code, dr, cr) => ({ code, dr_minor: dr, cr_minor: cr, currency: 'AUD', date: '2026-11-05', fiscal_year: '2026-27', period: 5 });
const cash = ledger(old, 'cash').code, sales = ledger(old, 'sales').code, gst = ledger(old, 'gst_collected').code;
const quarter = [line(cash, 1100000, 0), line(sales, 0, 1000000), line(gst, 0, 100000), line('6015', 100000, 0), line(cash, 0, 100000)];
const tb = (rows) => E.ledger().trialBalance({ pack: E.packWith(old, rows), asOf: '2026-12-31', lines: quarter });
const pl = (rows) => E.ledger().profitAndLoss({ pack: E.packWith(old, rows), from: '2026-10-01', to: '2026-12-31', lines: quarter });
ok('closed quarter: the trial balance is the same', JSON.stringify(tb(then)) === JSON.stringify(tb(today)), [tb(then), tb(today)]);
ok('closed quarter: the profit and loss is the same', JSON.stringify(pl(then)) === JSON.stringify(pl(today)), [pl(then), pl(today)]);
const byRole = [{ role: 'sales', dr_minor: 0, cr_minor: 1000000 }, { role: 'gst_collected', dr_minor: 0, cr_minor: 100000 }, { role: 'gst_paid', dr_minor: 4567, cr_minor: 0 }, { role: null, dr_minor: 100000, cr_minor: 0 }];
const bas = GR.returnFor(old, '2026-Q2', byRole), basToday = GR.returnFor(PC.apply(old, today.filter((row) => !row.is_group)).pack, '2026-Q2', byRole);
ok('closed quarter: the BAS boxes are the same', bas.ok && JSON.stringify(bas.boxes) === JSON.stringify(basToday.boxes), [bas, basToday]);

/* a re-seed lays no pack name or role over an own ledger */
const laid = ChartRows.chartRowsWithParentCode(PC.apply(pack, [own('6015', 'Wages')]).pack);
ok('re-seed: nothing is laid on the own 6015', !laid.some((row) => row.code === '6015'), laid.filter((row) => row.code === '6015'));

/* the setting's reader, the To do row, a full group */
const setting = { country: 'AU', functional_currency: 'AUD', fy_start_month: 7, ledger_marks: [own('6015', 'Wages', { group_code: E.groupCode(groupOf('operating_expenses')) }), own(free, 'Staff deductions payable', { group_code: E.groupCode(groupOf('operating_expenses')) })] };
ok('packOf(setting) is the joined pack', ledger(Books.packOf(setting), 'wages').code === '6016', ledger(Books.packOf(setting), 'wages'));
const rows = [];
PC.addClashRows((kind, count, words) => rows.push({ kind, count, words }), setting);
ok('one To do row, naming each', rows.length === 1 && rows[0].kind === 'ledger_clash' && rows[0].count === 3 && /6015 Wages/.test(rows[0].words), rows);

const range = groupOf('operating_expenses').range;
const full = [];
for (let code = range[0]; code <= range[1]; code++) if (!pack.ledgers.concat(pack.expense_classes || [], pack.income_classes || []).some((row) => row.code === String(code))) full.push(own(String(code), 'Own ' + code));
const stuck = PC.apply(pack, full.concat(own('6015', 'My wages')));
ok('no free number: that one ledger is left out and named; the rest stands', stuck.dropped.length === 1 && stuck.dropped[0].role === 'wages' && !!ledger(stuck.pack, 'rent') && !!ledger(stuck.pack, 'debtors'), stuck.dropped);
ok('an entry that needs it is refused in words', spend(stuck.pack, 10).ok === false, spend(stuck.pack, 10));
ok('a shop with no clash reads the pack itself', PC.apply(pack, []).pack === pack && PC.apply(pack, [own('6999', 'Other')]).pack === pack, 'changed');

const EXPECTED = 31;
console.log(ran + ' checks, ' + failed + ' failed');
process.exitCode = failed || ran !== EXPECTED ? 1 : 0;
