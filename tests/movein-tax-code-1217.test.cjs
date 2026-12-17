// @guard
'use strict';
/**
 * tests/movein-tax-code-1217.test.cjs — THE TAX CODE OF A MOVED-IN LINE (REQ-MOVEIN-TAX-CODE-2026-12-17, T1-T9, T11-T13): MADE-UP journal files in the Xero and QuickBooks column shapes
 * (the optional "Tax code" column) are moved in; each line's code is read through the PACK's table and stamped on the journal line (tax_code, and tax_rate '0' on a role-less EXPENSE line).
 *   · T1 Xero "GST Free Expenses" purchase  → tax_code gst_free, tax_rate '0'      · T2 QuickBooks "GST Free" purchase → the same
 *   · T1b "Input Taxed" → input_taxed, '0'                                        · T4 "BAS Excluded" / QuickBooks "Out of Scope" → not_reported, tax_rate null (known, not counted, not asked)
 *   · T5 a code in no table on a purchase line → the journal is HELD (code tax_code), nothing posted for it
 *   · T6 a file with NO tax column → the same lines, tax_code and tax_rate null (nothing changes for today's files)
 *   · T11 a coded SALE line ("GST Free Income") → tax_code gst_free but tax_rate null (G3/G4 must not move)  · T12 an unknown code on a bank line → ignored, the journal posts
 *   · T13 a blank code on a purchase line → posted with no code (G11 asks)        · T7 the same file twice → one entry each (skipped)
 *   · it goes red when: the column is not read · the table is bypassed · an unknown code is guessed · tax_rate is written on income · a line's code is dropped on the way to the store.
 * Runs on the in-memory books rig (tests/support/books-harness.cjs); never on the laptop. The G11 count itself (a gst_free purchase in the box) is the reader's test (g11-gst-free-1217) once it lands.
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const MI = require('../lib/move-in');
const TC = require('../lib/move-in-tax-code');
let Stamp; /* loaded AFTER the rig: it clears every lib/books* module from the cache, and one ambient scope needs one instance */

let pass = 0, fail = 0;
const ta = async (name, fn) => { try { await fn(); console.log('  PASS  ' + name); pass++; } catch (e) { console.log('  FAIL  ' + name + '\n        ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n        ')); fail++; } };
const same = (got, want) => assert.deepStrictEqual(got, want, 'got ' + JSON.stringify(got) + ' want ' + JSON.stringify(want));
const FIX = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', 'move-in', f), 'utf8');
const confirm = (kind, parsed) => MI.guess(kind, parsed.headers).guess.filter((g) => g.field).map((g) => ({ incoming: g.incoming, field: g.field }));
const cellsOf = (kind, text) => { const p = MI.readFile({ csv: text }); return MI.cells(kind, p, confirm(kind, p)); };
const SHOP = '11111111-1111-4111-8111-111111111111', END = '2026-09-30';
const HEAD = 'Date,Journal Number,Source,Reference,Account,Debit,Credit,Tax Rate Name\n';
/* a purchase journal: expense line (with a code) against the bank line (with an optional code) */
const journal = (no, expense, amount, code, bankCode) => `2026-08-${String(10 + (Number(no) % 20)).padStart(2, "0")},${no},ACCPAY,R${no},${expense},${amount},,${code}\n2026-08-${10 + Number(no)},${no},ACCPAY,R${no},Business Bank Account (090),,${amount},${bankCode || ''}\n`;

(async () => {
  console.log('\nmove-in · tax code (in-memory books, the sibling engines)');
  const H = require('./support/books-harness.cjs');
  const X = H.load();
  Stamp = require('../lib/books-line-tax-code');
  if (!X.src.dir) { console.log('  SKIP  ' + X.src.why); return; }
  const M = require('./support/books-memory.cjs'); M.fakeDb.countryRow = { country: 'AU', currency_code: 'AUD', gstn: null, timezone: 'Australia/Sydney', policy_flags: {} };
  await X.store.saveSetting(X.db, SHOP, { enabled: false });
  await X.B.enable(X.db, SHOP, { country: 'AU', today: '2026-10-15' });
  const setting = await X.B.settingOf(X.db, SHOP);
  const memoryInsert = X.store.insertLines; /* the rig keeps its own insertLines: the real one stamps through readyFor(lines), so the rig's does the same stamping */
  const peeked = [];
  X.store.insertLines = async (db, entity, entryId, lines) => { peeked.push({ named: Stamp.current(), lines: lines.map((l) => [l.code, l.dr_minor, l.cr_minor]) }); return memoryInsert.call(X.store, db, entity, entryId, Stamp.stamp(lines)); };
  const run = async (text, source) => {
    const world = await MI.world(X.db, SHOP, 'general_ledger', setting);
    const pl = MI.plan('general_ledger', { country: 'AU', source_country: 'AU', source: source || 'xero', currency: 'AUD', as_at: END, rows: cellsOf('general_ledger', text), world });
    const out = await MI.apply(X.db, SHOP, pl, { setting, by: 'u1', currency: 'AUD', as_at: END, world });
    return { pl, out };
  };
  const chartWorld = await MI.world(X.db, SHOP, 'accounts', setting);
  await MI.apply(X.db, SHOP, MI.plan('accounts', { country: 'AU', source_country: 'AU', source: 'xero', rows: MI.cells('accounts', MI.readFile({ csv: FIX('xero-accounts.csv') }), confirm('accounts', MI.readFile({ csv: FIX('xero-accounts.csv') }))), world: chartWorld }), { setting, by: 'u1', currency: 'AUD', world: chartWorld, as_at: '2026-07-01' });
  const shown = (await MI.world(X.db, SHOP, 'general_ledger', setting)).chart.filter((x) => ['404', '200', '090'].includes(String(x.source_code))).map((x) => ({ source: x.source_code, code: x.code, role: x.role, nature: x.nature, group: x.is_group }));
  console.log('  chart as the importer reads it: ' + JSON.stringify(shown));
  const natureOfAccount = (id) => (X.T.accounts.find((a) => a.account_id === id) || {}).nature;
  /** the posted lines of one moved-in journal, as { code, tax_code, tax_rate } */
  const posted = (source, no) => {
    const entry = X.T.entries.find((e) => e.source_ref === 'movein-gl:' + source + ':' + no);
    return entry ? X.T.lines.filter((l) => l.entry_id === entry.entry_id).map((l) => ({ nature: natureOfAccount(l.account_id), tax_code: l.tax_code || null, tax_rate: l.tax_rate == null ? null : l.tax_rate })) : null;
  };
  const expenseLine = (source, no) => (posted(source, no) || []).find((l) => l.nature === 'expense');

  await ta('the Tax code column is guessed from a report header', () => {
    const guess = MI.guess('general_ledger', MI.readFile({ csv: HEAD }).headers).guess.find((g) => g.incoming === 'Tax Rate Name');
    assert.strictEqual(guess && guess.field, 'tax_code', JSON.stringify(guess));
  });
  await ta('T1 Xero GST-free purchase: tax_code gst_free, tax_rate 0 · T1b input taxed · T4 BAS excluded: not_reported, no rate', async () => {
    const text = HEAD + journal(1, 'Bank Fees (404)', '200.00', 'GST Free Expenses') + journal(2, 'Bank Fees (404)', '15.00', 'Input Taxed') + journal(3, 'Bank Fees (404)', '50.00', 'BAS Excluded');
    const { pl, out } = await run(text);
    const world = await MI.world(X.db, SHOP, 'general_ledger', setting), seen = () => JSON.stringify(peeked.slice(-1)), led = world.chart.find((a) => String(a.code) === '400');
    assert.strictEqual(out.added, 3, JSON.stringify(pl.rows.map((r) => [r.what, r.action, r.why])));
    assert.ok(pl.rows[0].data.lines.some((l) => l.tax_code), 'the plan carries no tax_code: ledger 400 = ' + JSON.stringify({ role: led && led.role, nature: led && led.nature }) + ' lines ' + JSON.stringify(pl.rows[0].data.lines) + ' cells ' + JSON.stringify(cellsOf('general_ledger', text)[0]));
    assert.ok(posted('xero', '1').some((l) => l.tax_code), 'no tax_code stored; the store saw ' + seen());
    same(expenseLine('xero', '1'), { nature: 'expense', tax_code: 'gst_free', tax_rate: '0' });
    same(expenseLine('xero', '2'), { nature: 'expense', tax_code: 'input_taxed', tax_rate: '0' });
    same(expenseLine('xero', '3'), { nature: 'expense', tax_code: TC.NOT_REPORTED, tax_rate: null });
  });
  await ta('T2 QuickBooks GST-free purchase and Out of Scope, by the QuickBooks table', async () => {
    const text = HEAD + journal(11, 'Bank Fees (404)', '80.00', 'GST Free') + journal(12, 'Bank Fees (404)', '60.00', 'Out of Scope');
    const { out } = await run(text, 'qbo');
    assert.strictEqual(out.added, 2, JSON.stringify(out.rows));
    same(expenseLine('qbo', '11'), { nature: 'expense', tax_code: 'gst_free', tax_rate: '0' });
    same(expenseLine('qbo', '12'), { nature: 'expense', tax_code: TC.NOT_REPORTED, tax_rate: null });
  });
  await ta('T5 fail-closed: a code in no table on a purchase line HOLDS the journal (code tax_code), nothing posted; T12 an unknown code on a bank line does not', async () => {
    const text = HEAD + journal(21, 'Bank Fees (404)', '70.00', 'Luxury Thing') + journal(22, 'Bank Fees (404)', '40.00', 'GST Free Expenses', 'Whatever');
    const { pl, out } = await run(text);
    const held = pl.rows.find((r) => r.action === 'hold');
    assert.ok(held && held.code === 'tax_code' && /Luxury Thing/.test(held.why), JSON.stringify(pl.rows.map((r) => [r.what, r.action, r.code])));
    assert.strictEqual(posted('xero', '21'), null, 'nothing posted for the held journal');
    assert.strictEqual(out.added, 1, JSON.stringify(out.rows));
    assert.deepStrictEqual(posted('xero', '22').find((l) => l.nature === 'asset'), { nature: 'asset', tax_code: null, tax_rate: null });
  });
  await ta('T13 a blank code on a purchase line posts with no code (asked later) · T6 a file with no tax column posts the same, no code', async () => {
    const withBlank = await run(HEAD + journal(31, 'Bank Fees (404)', '30.00', ''));
    assert.strictEqual(withBlank.out.added, 1, JSON.stringify(withBlank.out.rows));
    same(expenseLine('xero', '31'), { nature: 'expense', tax_code: null, tax_rate: null });
    const bare = 'Date,Journal Number,Source,Reference,Account,Debit,Credit\n2026-08-20,32,ACCPAY,R32,Bank Fees (404),30.00,\n2026-08-20,32,ACCPAY,R32,Business Bank Account (090),,30.00\n';
    const plain = await run(bare);
    assert.strictEqual(plain.out.added, 1, JSON.stringify(plain.out.rows));
    same(expenseLine('xero', '32'), { nature: 'expense', tax_code: null, tax_rate: null });
  });
  await ta('T11 a coded SALE line: tax_code gst_free but NO tax_rate (the zero readers would move G3/G4)', async () => {
    const text = HEAD + '2026-08-25,41,ACCREC,S41,Business Bank Account (090),90.00,,\n2026-08-25,41,ACCREC,S41,Sales (200),,90.00,GST Free Income\n';
    const { out } = await run(text);
    assert.strictEqual(out.added, 1, JSON.stringify(out.rows));
    assert.deepStrictEqual(posted('xero', '41').find((l) => l.nature === 'income'), { nature: 'income', tax_code: 'gst_free', tax_rate: null });
  });
  await ta('T7 the same file again writes nothing twice', async () => {
    const text = HEAD + journal(1, 'Bank Fees (404)', '200.00', 'GST Free Expenses');
    const again = await run(text);
    assert.strictEqual(again.out.added, 0); assert.strictEqual(again.out.skipped, 1);
  });
  await ta('the REAL store writes tax_code last, only once b945 has run, and the stamp comes from within() alone', async () => {
    const storeKey = require.resolve('../lib/books-store'), rigStore = require.cache[storeKey];
    delete require.cache[storeKey];
    const Store = require('../lib/books-store'), Schema = require('../lib/schema'), original = Schema.hasColumn;
    const lines = () => [{ line_no: 1, account_id: 'a1', code: '400', dr_minor: 500, cr_minor: 0, currency: 'AUD', fx_rate: 1 }, { line_no: 2, account_id: 'a2', code: '090', dr_minor: 0, cr_minor: 500, currency: 'AUD', fx_rate: 1 }];
    const write = async (columnThere, codes) => {
      const seen = [];
      Schema.hasColumn = async (table, column) => columnThere && table === 'journal_line' && column === 'tax_code';
      try { await Stamp.within(codes, () => Store.insertLines({ query: async (sql, args) => { seen.push({ sql, args }); return { rows: [] }; } }, SHOP, 'e1', lines())); } finally { Schema.hasColumn = original; }
      return seen[0];
    };
    try {
    const named = await write(true, [{ code: '400', dr_minor: 500, cr_minor: 0, tax_code: 'gst_free' }]);
    assert.ok(/, tax_code\) VALUES/.test(named.sql) && named.args.length === 26, named.sql.slice(-80) + ' ' + named.args.length);
    same([named.args[12], named.args[25]], ['gst_free', null]);
    const none = await write(true, []);
    same([none.args[12], none.args[25]], [null, null]);
    const before = await write(false, [{ code: '400', dr_minor: 500, cr_minor: 0, tax_code: 'gst_free' }]);
    assert.ok(!/tax_code/.test(before.sql) && before.args.length === 24, 'the api runs on a database without b945');
    } finally { require.cache[storeKey] = rigStore; }
  });
  await ta('T14 a reversal keeps the line\'s tax_code (the swapped lines carry it)', () => {
    const swapped = require('../lib/books-reversal-date').swappedLines({ lines: [{ account_id: 'a1', dr_minor: '500', cr_minor: '0', tax_code: 'gst_free', tax_rate: '0' }] }, { byId: new Map() });
    same([swapped[0].tax_code, swapped[0].cr_minor, swapped[0].tax_rate], ['gst_free', 500, '0']);
  });
  await ta('fail-closed stamp helper: a code that does not look like a code is dropped; each named line is used once, by ledger code and amounts', () => {
    const lines = [{ code: '400', dr_minor: 100, cr_minor: 0 }, { code: '400', dr_minor: 100, cr_minor: 0 }];
    Stamp.within([{ code: '400', dr_minor: 100, cr_minor: 0, tax_code: 'gst_free' }, { code: '400', dr_minor: 100, cr_minor: 0, tax_code: 'bad code!' }], () => Stamp.stamp(lines));
    assert.deepStrictEqual(Stamp.stamp([{ code: '400', dr_minor: 100, cr_minor: 0 }]).map((l) => l.tax_code || null), [null], 'outside within nothing is stamped');
    assert.deepStrictEqual(lines.map((l) => l.tax_code || null), ['gst_free', null]);
  });
  await ta('the module names no tax code word of any country (the pack table is the only one) and sums no tax', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'move-in-tax-code.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/GST|BAS|OUTPUT|EXEMPT|FRE\b|INP\b/.test(src.replace(/NOT_REPORTED|not_reported/g, '')), 'no pack literal');
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
