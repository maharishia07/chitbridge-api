// @guard
'use strict';
/**
 * tests/chart-additions-bank-fee.test.cjs — the ADDITIVE chart step (PR-A of the AU bank-account-fees split): a pack row with since_version is inserted into a posted shop's chart
 * when the shop is restamped to that version or later; rows only, never overwritten, once per shop. AU is the fixture (the new ledger 6095 "Bank account fees"); the pack row itself arrives with the engines PR.
 * HAND: shop holds 6090 (id 90) and the group row; restamp 1.0.0 → 1.0.2 adds ONE row 6095 (pack_version 1.0.2, parent = the operating-expenses group), 0 others; a second run adds 0 and reports 6095 partial;
 * a shop whose own ledger already uses code 6095, or holds the role on another code, gets nothing written; a restamp to 1.0.1 (below since_version 1.0.2) adds nothing.
 */
const assert = require('assert');
const Engines = require('../lib/books-engines'), Reg = require('../lib/regulation');
const S = require('../lib/books-store'), SP = require('../lib/books-store-pack'), Pin = require('../lib/books-pack-pin');
const AU = Reg.packFor('AU');
const NEW = { role: 'bank_account_fees', code: '6095', name: 'Bank account fees', group: 'operating_expenses', line: 'finance_costs', since_version: '1.0.2' };
/* the real AU pack now carries 6095 itself (since 1.0.4); the fixture starts from AU WITHOUT it so each case controls the row */
const AU_PLAIN = Object.assign({}, AU, { expense_classes: (AU.expense_classes || []).filter((row) => row.code !== '6095'), ledgers: (AU.ledgers || []).filter((row) => !row.since_version) }); /* no since_version rows at all: 6095 (expense class) and 2440 (AU 1.0.18, deductions payable) both carry one */
const withRow = (version) => Object.assign({}, AU_PLAIN, { version, expense_classes: AU_PLAIN.expense_classes.concat([NEW]) });
const groupRow = Engines.chartRows(withRow('1.0.2')).find((r) => r.key === 'operating_expenses');
let chart, inserted, logged;
S.accounts = async () => chart;
S.insertAccount = async (db, e, a) => { inserted.push(a); const id = 'id' + a.code; chart.push({ account_id: id, code: a.code, role: a.role }); return id; };
S.logChange = async (db, e, c) => { logged.push(c); };
const fresh = (extra) => { chart = [{ account_id: 'g', code: groupRow.code, role: null }, { account_id: 'id90', code: '6090', role: 'bank_charges' }].concat(extra || []); inserted = []; logged = []; };
let n = 0;
const ok = async (what, fn) => { try { await fn(); n++; console.log('  ok  ' + what); } catch (e) { console.log('  ✗ ' + what + '\n      ' + e.message); process.exitCode = 1; } };
(async () => {
  await ok('a posted shop restamped to 1.0.2 gains 6095 once: one row, stamped 1.0.2, under the group; 6090 untouched', async () => {
    fresh();
    const r = await SP.addChartAdditions({}, 'e1', withRow('1.0.2'), '1.0.2', 'owner1');
    assert.deepStrictEqual(r, { added: ['6095'], partial: [] });
    assert.strictEqual(inserted.length, 1);
    assert.deepStrictEqual([inserted[0].code, inserted[0].role, inserted[0].pack_version, inserted[0].parent_id], ['6095', 'bank_account_fees', '1.0.2', 'g']);
    assert.ok(chart.find((c) => c.code === '6090' && c.account_id === 'id90'), '6090 kept');
    assert.deepStrictEqual([inserted[0].nature, inserted[0].is_group], ['expense', false]);
    assert.ok(inserted[0].tally_group && inserted[0].sch3_line, 'the statement line columns are filled from the pack: ' + JSON.stringify(inserted[0]));
  });
  await ok('a re-run is a no-op: 0 added, 6095 reported as already there', async () => {
    const r = await SP.addChartAdditions({}, 'e1', withRow('1.0.2'), '1.0.2', 'owner1');
    assert.deepStrictEqual(r, { added: [], partial: ['6095'] });
    assert.strictEqual(inserted.length, 1);
  });
  await ok('a shop whose own ledger uses code 6095 keeps it: nothing written, reported partial', async () => {
    fresh([{ account_id: 'own', code: '6095', role: null }]);
    assert.deepStrictEqual(await SP.addChartAdditions({}, 'e1', withRow('1.0.2'), '1.0.2'), { added: [], partial: ['6095'] });
    assert.strictEqual(inserted.length, 0);
  });
  await ok('a shop holding the role on another code writes nothing (no 23505)', async () => {
    fresh([{ account_id: 'x', code: '6999', role: 'bank_account_fees' }]);
    assert.deepStrictEqual(await SP.addChartAdditions({}, 'e1', withRow('1.0.2'), '1.0.2'), { added: [], partial: ['6095'] });
    assert.strictEqual(inserted.length, 0);
  });
  await ok('a version below since_version adds nothing; a pack with no since_version rows adds nothing', async () => {
    fresh();
    assert.deepStrictEqual(await SP.addChartAdditions({}, 'e1', withRow('1.0.1'), '1.0.1'), { added: [], partial: [] });
    assert.deepStrictEqual(await SP.addChartAdditions({}, 'e1', AU_PLAIN, '9.9.9'), { added: [], partial: [] });
    assert.strictEqual(inserted.length, 0);
  });
  await ok('restamp is the door: moving a posted shop to 1.0.2 runs the step and writes one audit row for it', async () => {
    fresh();
    const real = Reg.packFor.bind(Reg);
    Reg.packFor = (c, v) => (String(c).toUpperCase() === 'AU' ? (v === '1.0.0' ? withRow('1.0.0') : withRow('1.0.2')) : real(c, v));
    SP.addPackHistory = async () => {};
    require('../lib/schema').hasColumn = async () => true;
    try {
      const shop = { enabled: true, country: 'AU', pack_version: '1.0.0' };
      await Pin.restamp({}, 'e1', shop, { to: '1.0.2', from: '2026-10-01', by: 'owner1', startsOfPeriods: ['2026-10-01'] });
    } finally { Reg.packFor = real; }
    assert.deepStrictEqual(inserted.map((a) => a.code), ['6095']);
    assert.deepStrictEqual(logged.filter((l) => l.table_name === 'ledger_account').map((l) => l.field), ['chart_additions']);
  });
  console.log(n + ' passed');
})();
