// @guard
'use strict';
/**
 * tests/move-in-myob.test.cjs — MOVE IN FROM MYOB (Athi, 11 Dec 2026): a synthetic MYOB General Ledger [Detail] (tests/support/move-in-myob-gl.cjs: example names, account headings over
 * their lines, a repeated column header, a zero line, a GST sale, a GST purchase, a discount line on a sale invoice, a refund by Receive Money) is moved in as the chart, the opening
 * balances and the journals, as a CSV and as a workbook; our trial balance and our GST equal the figures worked out by hand in the support file.
 *   · positive: chart (account = its MYOB number, GST ledgers merge by MYOB's default name, Trade Debtors is an ordinary ledger) · opening (balance sheet by account, profit and loss to Retained
 *     earnings, the gap to Suspense) · 6 journals + 1 nil line skipped · TB and GST equal the hand figures · the workbook gives the same plan · a re-run writes nothing
 *   · negative: a file with no Date and Debit/Credit row is refused in words · a line with no account above it is refused · MYOB is offered to an AU shop only
 *   · the tables: every MYOB name the reader needs is in the engines' map (no literal MYOB type or tax code in this file's reader)
 * Runs on the in-memory books rig (tests/support/books-harness.cjs) on a SIT box; never on the laptop.
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const MI = require('../lib/move-in');
const MY = require('../lib/move-in-myob');
const G = require('./support/move-in-myob-gl.cjs');
const { book } = require('./xlsx-fixture.cjs');

let pass = 0, fail = 0;
const ta = async (name, fn) => { try { await fn(); console.log('  PASS  ' + name); pass++; } catch (e) { console.log('  FAIL  ' + name + '\n        ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n      ')); fail++; } };
const SHOP = '11111111-1111-4111-8111-111111111111', START = '2026-07-01', END = '2026-09-30';
const confirm = (kind, parsed) => MI.guess(kind, parsed.headers).guess.filter((g) => g.field).map((g) => ({ incoming: g.incoming, field: g.field }));
const upload = (extra) => Object.assign({ csv: G.csv() }, extra);

(async () => {
  console.log('\nmove-in · MYOB (in-memory books, the sibling engines)');
  const H = require('./support/books-harness.cjs');
  const X = H.load();
  if (!X.src.dir) { console.log('  SKIP  ' + X.src.why); return; }
  const M = require('./support/books-memory.cjs'); M.fakeDb.countryRow = { country: 'AU', currency_code: 'AUD', gstn: null, timezone: 'Australia/Sydney', policy_flags: {} };
  await X.store.saveSetting(X.db, SHOP, { enabled: false });
  await X.B.enable(X.db, SHOP, { country: 'AU', today: '2026-10-15' });
  const setting = await X.B.settingOf(X.db, SHOP);
  const ctx = (extra) => Object.assign({ setting, by: 'u1', currency: 'AUD', as_at: END }, extra);
  /** one file, as the routes read it: readInput → guess → cells → world → plan → apply */
  const run = async (kind, up, extra) => {
    const parsed = MI.readInput(kind, 'myob', up || upload());
    const rows = MI.cells(kind, parsed, confirm(kind, parsed));
    const world = await MI.world(X.db, SHOP, kind, setting);
    const pl = MI.plan(kind, Object.assign({ country: 'AU', source_country: 'AU', source: 'myob', currency: 'AUD', as_at: END, rows, world }, extra));
    const out = await MI.apply(X.db, SHOP, pl, ctx({ world, as_at: (extra && extra.as_at) || END }));
    return { pl, out, parsed };
  };
  const E = G.expected();
  const nameOf = async () => new Map((await X.store.accounts(X.db, SHOP)).map((a) => [String(a.code), a.name]));
  const ourNet = async () => { const names = await nameOf(); return new Map((await X.B.trialBalance(X.db, SHOP, END)).rows.map((r) => [names.get(String(r.code)) || String(r.code), (r.debit_minor || 0) - (r.credit_minor || 0)])); };

  await ta('MYOB is a source; Tally and Zoho still are not; the words a person types read as myob; an AU shop is offered it ready, an IN shop is not', () => {
    assert.ok(MI.SOURCES.includes('myob')); assert.strictEqual(MI.sourceOf('MYOB'), 'myob'); assert.strictEqual(MI.sourceOf('AccountRight'), 'myob'); assert.strictEqual(MI.sourceOf('MYOB Business'), 'myob');
    assert.throws(() => MI.sourceOf('tally'), /not built/);
    const au = MI.sourcesFor('AU').find((s) => s.source === 'myob'), inn = MI.sourcesFor('IN');
    assert.ok(au && au.ready === true && au.why === null && au.label === 'MYOB', JSON.stringify(au));
    assert.ok(!inn.some((s) => s.source === 'myob'), 'India is not offered MYOB'); assert.ok(inn.some((s) => s.source === 'tally' && !s.ready));
  });
  await ta('the reader: headings carried down, repeated headers and totals dropped, the zero line kept for the planner; 7 lines of 6 accounts; a workbook reads the same', () => {
    const csv = MI.readInput('general_ledger', 'myob', upload()), xl = MI.readInput('general_ledger', 'myob', { xlsx: book(G.rows()).toString('base64') });
    const lines = G.JOURNALS.reduce((n, j) => n + j[4].length, 0);
    assert.strictEqual(csv.rows.length, lines, 'one row per journal line'); assert.deepStrictEqual(xl.rows, csv.rows); assert.deepStrictEqual(xl.headers, csv.headers);
    assert.deepStrictEqual(csv.headers.slice(0, 3), ['Account code', 'Account name', 'Date']);
    assert.strictEqual(csv.rows[0]['Account code'], '1-1110'); assert.strictEqual(csv.rows[0]['Account name'], 'Cheque Account');
    assert.ok(csv.rows.every((r) => /^\d-\d{4}$/.test(r['Account code'])), 'every line has its account');
    const g = MI.guess('general_ledger', csv.headers);
    assert.deepStrictEqual(g.missing, [], JSON.stringify(g.missing)); const field = (h) => (g.guess.find((x) => x.incoming === h) || {}).field;
    assert.strictEqual(field('Reference number'), 'reference'); assert.strictEqual(field('Transaction type'), 'source'); assert.strictEqual(field('Transaction description'), 'description');
    assert.strictEqual(field('Debit ($)'), 'debit'); assert.strictEqual(field('Credit ($)'), 'credit'); assert.strictEqual(field('Date'), 'date');
  });
  await ta('the chart: seven accounts (two named Advertising keep their numbers apart); GST Collected and GST Paid merge into the pack\'s GST ledgers by MYOB\'s default name; Trade Debtors merges into the pack's debtors control; their number kept', async () => {
    const { pl, out } = await run('accounts');
    const by = (what) => pl.rows.find((r) => String(r.what).includes(what));
    assert.strictEqual(pl.rows.length, 7, JSON.stringify(pl.rows.map((r) => [r.what, r.action])));
    assert.strictEqual(by('GST Collected').action, 'merge'); assert.strictEqual(by('GST Paid').action, 'merge');
    assert.strictEqual(by('Trade Debtors').action, 'merge', by('Trade Debtors').why);
    assert.strictEqual(by('Cheque Account').action, 'add'); assert.strictEqual(pl.counts.hold, 0, JSON.stringify(pl.rows.filter((r) => r.action === 'hold')));
    assert.ok(out.added + out.merged >= 7, JSON.stringify(out));
    assert.ok(pl.rows.some((r) => String(r.what).includes('Advertising (5-1700)')) && pl.rows.some((r) => String(r.what).includes('Advertising') && !String(r.what).includes('(5-1700)')), JSON.stringify(pl.rows.map((r) => r.what)));
  });
  await ta('the opening: the Cheque Account on its own row, the profit-and-loss opening on Retained earnings, the gap on Suspense; the file balances', async () => {
    const parsed = MI.readInput('trial_balance', 'myob', upload());
    assert.deepStrictEqual(parsed.rows.map((r) => [r.Account, r.Debit, r.Credit]), [['Cheque Account', '5000.00', ''], ['Retained earnings', '', '1000.00'], ['Suspense', '', '4000.00']]);
    const { pl, out } = await run('trial_balance', upload(), { as_at: START });
    assert.strictEqual(pl.refusal, null); assert.strictEqual(out.added, 3, JSON.stringify(out.rows));
  });
  await ta('⭐ the journals: 7 added, the nil line skipped, none held; OUR trial balance equals the hand figures, to the cent', async () => {
    const { pl, out } = await run('general_ledger');
    assert.deepStrictEqual(pl.counts, { add: 7, merge: 0, skip: 1, hold: 0 }, JSON.stringify(pl.rows.filter((r) => r.action !== 'add')));
    assert.strictEqual(out.added, 7, JSON.stringify(out.rows)); assert.strictEqual(out.held, 0);
    const ours = await ourNet();
    const debtorsName = (await X.store.accounts(X.db, SHOP)).find((a) => a.role === 'debtors').name;
    const want = { 'Cheque Account': E.open['1-1110'] + E.lines['1-1110'], [debtorsName]: E.lines['1-1200'], 'GST collected': E.lines['2-1310'], 'GST paid': E.lines['2-1330'], Sales: E.lines['4-1100'], Advertising: E.lines['6-1100'], 'Advertising (5-1700)': E.lines['5-1700'], 'Retained earnings': E.carried, Suspense: -E.gap };
    Object.keys(want).forEach((name) => assert.strictEqual(ours.get(name), want[name], name + ' ' + JSON.stringify([...ours])));
    assert.strictEqual([...ours.values()].reduce((a, b) => a + b, 0), 0, 'debits equal credits');
    assert.strictEqual(-ours.get('GST collected') - ours.get('GST paid'), 15000 - 3000, 'BAS 1A less 1B: 150.00 collected, 30.00 paid, 120.00 owed');
    assert.strictEqual(-(ours.get('Sales') + ours.get('Advertising') + ours.get('Advertising (5-1700)')), 145000 - 25000 - 3000, 'the year profit 1,170.00');
  });
  await ta('⭐ the debtors control: the history sits under ONE placeholder party; the aged file moves each customer off it; the control is unchanged and the parties add up to it', async () => {
    const control = async () => (await X.B.trialBalance(X.db, SHOP, END)).rows.find((r) => r.code === debtorsCode);
    const debtorsCode = String((await X.store.accounts(X.db, SHOP)).find((a) => a.role === 'debtors').code);
    const before = await control();
    assert.strictEqual((before.debit_minor || 0) - (before.credit_minor || 0), E.lines['1-1200'], 'the control holds 495.00 after the journals');
    const aged = { csv: G.agedCsv() };
    assert.deepStrictEqual(MI.readInput('contacts', 'myob', aged).rows.map((r) => r.Name), G.AGED.map((a) => a[0]));
    assert.deepStrictEqual(MI.readInput('open_bills', 'myob', aged).rows.map((r) => r['Amount still owed']), ['540.00', '-45.00']);
    const contacts = await run('contacts', aged, { side: 'customer' }); assert.strictEqual(contacts.out.added, 2, JSON.stringify(contacts.out.rows));
    const bills = await run('open_bills', aged, { side: 'receivable' });
    assert.strictEqual(bills.out.added, 2, JSON.stringify(bills.out.rows)); assert.ok(bills.out.notes.some((n) => /does not change/.test(n)), JSON.stringify(bills.out.notes));
    const after = await control();
    assert.strictEqual((after.debit_minor || 0) - (after.credit_minor || 0), E.lines['1-1200'], 'the control did not move');
    const world = await MI.world(X.db, SHOP, 'open_bills', setting);
    const net = async (name) => { const party = world.parties.find((x) => x.name === name); const items = await X.store.items(X.db, SHOP, party.party_id, (await X.store.accounts(X.db, SHOP)).find((a) => String(a.code) === debtorsCode).account_id); return items.reduce((sum, i) => sum + Number(i.amount_minor), 0); };
    assert.strictEqual(await net('Example Customer B'), 54000); assert.strictEqual(await net('Example Customer C'), -4500);
    const checked = await X.B.controls(X.db, SHOP, END); assert.strictEqual(checked.ok, true, JSON.stringify(checked.mismatches));
    const again = await run('open_bills', aged, { side: 'receivable' }); assert.strictEqual(again.out.added, 0, 'a re-run on the same date writes nothing twice');
  });
  await ta('the same file again writes nothing; the workbook of the same file writes nothing either', async () => {
    const again = await run('general_ledger'); assert.strictEqual(again.out.added, 0); assert.strictEqual(again.out.skipped, 7);
    const xl = await run('general_ledger', { xlsx: book(G.rows()).toString('base64') }); assert.strictEqual(xl.out.added, 0); assert.strictEqual(xl.out.skipped, 7);
  });
  await ta('negative: a file with no Date and Debit/Credit row is refused in words; a line with no account above it is refused; a file with no Open column has no opening', () => {
    assert.throws(() => MI.readInput('general_ledger', 'myob', { csv: 'Name,Amount\nA,1\n' }), /does not look like a MYOB General Ledger/);
    const text = 'Date,Reference number,Transaction type,Open ($),Debit ($),Credit ($)\n03/07/2026,1,Invoice,0.00,10.00,\n';
    assert.throws(() => MI.readInput('general_ledger', 'myob', { csv: text }), /no account above it/);
    const noOpen = '1-1110 | Cheque Account\nDate,Reference number,Debit ($),Credit ($)\n03/07/2026,1,10.00,\n';
    assert.throws(() => MI.readInput('trial_balance', 'myob', { csv: noOpen }), /no Open column/);
    assert.strictEqual(MI.readInput('contacts', 'myob', { csv: 'Name\nA\n' }).rows.length, 1, 'a kind MYOB does not shape reads as any other file');
  });
  await ta('the heading rule: a total, a title and a dated line are not headings; the number and the name may sit in two cells', () => {
    const columns = { date: [0], money: [4, 5] };
    assert.deepStrictEqual(MY.headingOf(['1-1110 | Cheque Account'], columns, MI.isoDate), { code: '1-1110', name: 'Cheque Account' });
    assert.deepStrictEqual(MY.headingOf(['1-1110', 'Cheque Account'], columns, MI.isoDate), { code: '1-1110', name: 'Cheque Account' });
    assert.deepStrictEqual(MY.headingOf(['1-1110 Cheque Account'], columns, MI.isoDate), { code: '1-1110', name: 'Cheque Account' });
    ['Total 1-1110 | Cheque Account', 'General Ledger [Detail]', 'Example Trading Pty Ltd', '', 'Opening balance'].forEach((text) => assert.strictEqual(MY.headingOf([text], columns, MI.isoDate), null, text));
    assert.strictEqual(MY.headingOf(['03/07/2026', 'x'], columns, MI.isoDate), null); assert.strictEqual(MY.headingOf(['1-1110 | Cheque Account', '', '', '', '', '10.00'], columns, MI.isoDate), null);
  });
  await ta('guards: the reader names no MYOB account type or tax code (the engines map holds them); MYOB is in every source list the move-in reads', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'move-in-myob.js'), 'utf8');
    assert.ok(!/\b(Accounts Receivable|Other Current Asset|Long Term Liability|GST Collected|\bFRE\b|\bN-T\b)/.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), 'no pack literal');
    assert.deepStrictEqual(MI.SOURCES, ['xero', 'qbo', 'myob']);
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
