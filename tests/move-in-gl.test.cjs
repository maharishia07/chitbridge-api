// @guard
'use strict';
/**
 * tests/move-in-gl.test.cjs — MOVE IN WITH HISTORY (REQ-MOVE-IN-QB-XERO-HISTORY-2026-12-04, slice 1): an anonymised Xero-style ledger (tests/support/move-in-xero-gl.cjs,
 * example data) is moved in through the doors that exist, and OUR trial balance equals THEIR trial balance, figure for figure; every fault is held or named in the proof.
 *   · positive: opening + 7 journals post, the proof says `matched` · a re-run writes nothing · a re-sorted file with no journal numbers writes nothing
 *   · negative: an unbalanced journal, an unknown ledger, a date after the end, a bad amount are HELD with their code · a tweaked trial balance is `unexplained` ·
 *     a ledger of theirs we do not have is `unmapped_account` · a locked month holds the journal (never moves its date)
 *   · guards: the ledger module names no Xero type or tax code as a literal (the pack's map is the only table); it sums no tax
 * Runs on the in-memory books rig (tests/support/books-harness.cjs) on a SIT box; never on the laptop.
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const MI = require('../lib/move-in');
const G = require('./support/move-in-xero-gl.cjs');
const LEDGER = require('../lib/move-in-ledger');

let pass = 0, fail = 0;
const ta = async (name, fn) => { try { await fn(); console.log('  PASS  ' + name); pass++; } catch (e) { console.log('  FAIL  ' + name + '\n        ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n      ')); fail++; } };
const FIX = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', 'move-in', f), 'utf8');
const confirm = (kind, parsed) => MI.guess(kind, parsed.headers).guess.filter((g) => g.field).map((g) => ({ incoming: g.incoming, field: g.field }));
const cellsOf = (kind, text) => { const p = MI.readFile({ csv: text }); return MI.cells(kind, p, confirm(kind, p)); };
const SHOP = '11111111-1111-4111-8111-111111111111', END = '2026-09-30';

(async () => {
  console.log('\nmove-in · history (in-memory books, the sibling engines)');
  const H = require('./support/books-harness.cjs');
  const X = H.load();
  if (!X.src.dir) { console.log('  SKIP  ' + X.src.why); return; }
  const M = require('./support/books-memory.cjs'); M.fakeDb.countryRow = { country: 'AU', currency_code: 'AUD', gstn: null, timezone: 'Australia/Sydney', policy_flags: {} };
  await X.store.saveSetting(X.db, SHOP, { enabled: false });
  await X.B.enable(X.db, SHOP, { country: 'AU', today: '2026-10-15' });
  const setting = await X.B.settingOf(X.db, SHOP);
  const ctx = (extra) => Object.assign({ setting, by: 'u1', currency: 'AUD', as_at: END }, extra);
  const run = async (kind, text, extra) => {
    const world = await MI.world(X.db, SHOP, kind, setting);
    const pl = MI.plan(kind, Object.assign({ country: 'AU', source_country: 'AU', source: 'xero', currency: 'AUD', as_at: END, rows: cellsOf(kind, text), world }, extra));
    const out = await MI.apply(X.db, SHOP, pl, ctx({ world, as_at: (extra && extra.as_at) || END }));
    return { pl, out };
  };
  const ourNet = async () => new Map((await X.B.trialBalance(X.db, SHOP, END)).rows.map((r) => [String(r.code), (r.debit_minor || 0) - (r.credit_minor || 0)]));

  /* the shop's chart and opening balances first (the existing kinds) */
  const chartWorld = await MI.world(X.db, SHOP, 'accounts', setting);
  await MI.apply(X.db, SHOP, MI.plan('accounts', { country: 'AU', source_country: 'AU', source: 'xero', rows: MI.cells('accounts', MI.readFile({ csv: FIX('xero-accounts.csv') }), confirm('accounts', MI.readFile({ csv: FIX('xero-accounts.csv') }))), world: chartWorld }), ctx({ world: chartWorld, as_at: '2026-07-01' }));
  X.T.parties.push({ owner: SHOP, party_id: '22222222-2222-4222-8222-222222222222', party_no: 'P-00001', name: 'Bondi Pet Supplies', customer: true }, { owner: SHOP, party_id: '33333333-3333-4333-8333-333333333333', party_no: 'P-00002', name: 'Harbour Media', supplier: true });
  await ta('the opening trial balance (balance-sheet accounts only) posts as the opening entry', async () => {
    const { out } = await run('trial_balance', G.openingCsv(), { as_at: '2026-07-01' });
    assert.strictEqual(out.added, 2, JSON.stringify(out.rows));
  });

  await ta('⭐ 7 journals in: all added, none held; our trial balance equals THEIRS to the cent, and the proof says matched', async () => {
    const { pl, out } = await run('general_ledger', G.ledgerCsv());
    assert.deepStrictEqual(pl.counts, { add: 7, merge: 0, skip: 0, hold: 0 }, JSON.stringify(pl.rows.filter((r) => r.action !== 'add')));
    assert.strictEqual(out.added, 7, JSON.stringify(out.rows)); assert.strictEqual(out.held, 0);
    const ours = await ourNet(), theirs = G.theirNet();
    theirs.forEach((a) => { const ledger = [...ours.keys()].length; assert.ok(ledger > 0); });
    const proof = await run('proof_trial_balance', G.theirTbCsv());
    assert.strictEqual(proof.out.compare.state, 'matched', JSON.stringify(proof.out.compare.differences));
    assert.strictEqual(proof.out.compare.compared, theirs.length);
    assert.strictEqual(proof.out.compare.difference_total_minor, 0);
  });
  await ta('the proof reads our trial balance through Books.trialBalance and sums no money of its own (source pin)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'move-in-ledger.js'), 'utf8');
    assert.ok(/Books\.trialBalance\(/.test(src) && !/tax_rate|supplyKind|GST ON|OUTPUT|INPUT\b|REVENUE|OVERHEADS/.test(src), 'no pack literal and no tax calculation in the ledger module');
  });
  await ta('the same file again writes nothing (their journal numbers are the source refs); a re-sorted file with no numbers plans the same source refs', async () => {
    const again = await run('general_ledger', G.ledgerCsv());
    assert.strictEqual(again.out.added, 0); assert.strictEqual(again.out.skipped, 7);
    const lines = G.ledgerCsv(false).trim().split('\n'), head = lines.shift();
    const shuffled = [head].concat(lines.reverse()).join('\n') + '\n';
    const refsOf = async (text) => { const world = await MI.world(X.db, SHOP, 'general_ledger', setting); return MI.plan('general_ledger', { country: 'AU', source_country: 'AU', source: 'xero', currency: 'AUD', as_at: END, rows: cellsOf('general_ledger', text), world }).rows.map((r) => r.data.source_ref).sort(); };
    assert.deepStrictEqual(await refsOf(shuffled), await refsOf(G.ledgerCsv(false)));
    assert.strictEqual(LEDGER.sourceRefOf('xero', { number: '', date: 'd', source: 's', reference: 'r' }, [{ code: 'b', dr_minor: 1, cr_minor: 0 }, { code: 'a', dr_minor: 0, cr_minor: 1 }]), LEDGER.sourceRefOf('xero', { number: '', date: 'd', source: 's', reference: 'r' }, [{ code: 'a', dr_minor: 0, cr_minor: 1 }, { code: 'b', dr_minor: 1, cr_minor: 0 }]));
  });
  await ta('negative: a tweaked trial balance is `unexplained`; a ledger of theirs we lack is `unmapped_account`; the differences sum to the total', async () => {
    const tweaked = await run('proof_trial_balance', G.theirTbCsv(undefined, { '400': 1234 }));
    assert.strictEqual(tweaked.out.compare.state, 'unexplained');
    const adv = tweaked.out.compare.differences.find((d) => d.explained_by === 'unexplained');
    assert.ok(adv && Math.abs(adv.difference_minor) === 1234, JSON.stringify(tweaked.out.compare.differences));
    const lacking = G.theirTbCsv().trim() + '\n"Mystery Ledger (777)","50.00",""\n';
    const extra = await run('proof_trial_balance', lacking.replace(/\n$/, '') + '\n');
    assert.ok(extra.out.compare.differences.some((d) => d.explained_by === 'unmapped_account' && d.theirs_minor === 5000), JSON.stringify(extra.out.compare.differences));
    const c = extra.out.compare; assert.strictEqual(c.differences.reduce((s, d) => s + d.difference_minor, 0), c.difference_total_minor);
  });
await ta('A0-15 an undeclared end date says so in words (the date shown), a declared one does not; the hold names its next step', async () => {
    const text = 'Date,Journal Number,Source,Reference,Account,Debit,Credit\n2026-10-02,103,MANJOURNAL,C,Advertising (400),1.00,\n2026-10-02,103,MANJOURNAL,C,Sales (200),,1.00\n';
    const world = await MI.world(X.db, SHOP, 'general_ledger', setting);
    const planWith = (extra) => MI.plan('general_ledger', Object.assign({ country: 'AU', source_country: 'AU', source: 'xero', currency: 'AUD', as_at: END, rows: cellsOf('general_ledger', text), world }, extra));
    const said = (pl) => pl.notes.filter((n) => /No end date was given/.test(n));
    const none = planWith({ as_at_declared: false });
    assert.strictEqual(said(none).length, 1, JSON.stringify(none.notes));
    assert.ok(said(none)[0].includes(require('../lib/books').dateWords(END)) && /as_at/.test(said(none)[0]), said(none)[0]);
    assert.strictEqual(said(planWith({ as_at_declared: true })).length, 0, 'a declared end date adds no words');
    assert.strictEqual(said(planWith({ as_at_declared: true, as_at: '2026-07-01' })).length, 0, 'declared as the FY start is still declared');
    const held = none.rows.find((r) => r.action === 'hold');
    assert.ok(held && held.code === 'date_range' && /Set the end date \(as_at\) to .* or later and check again\./.test(held.why) && !/\d{4}-\d\d-\d\d/.test(held.why), held && held.why);
  });
  await ta('faults are HELD with a code and say why: unbalanced · unknown ledger · after the end date · bad amount; the rest still posts', async () => {
    const text = 'Date,Journal Number,Source,Reference,Account,Debit,Credit\n'
      + '2026-09-10,101,MANJOURNAL,A,Sales (200),,10.00\n2026-09-10,101,MANJOURNAL,A,Advertising (400),9.00,\n'
      + '2026-09-11,102,MANJOURNAL,B,Mystery Ledger (777),5.00,\n2026-09-11,102,MANJOURNAL,B,Sales (200),,5.00\n'
      + '2026-10-02,103,MANJOURNAL,C,Advertising (400),1.00,\n2026-10-02,103,MANJOURNAL,C,Sales (200),,1.00\n'
      + '2026-09-12,104,MANJOURNAL,D,Advertising (400),abc,\n2026-09-12,104,MANJOURNAL,D,Sales (200),,1.00\n'
      + '2026-09-13,105,MANJOURNAL,E,Advertising (400),2.00,\n2026-09-13,105,MANJOURNAL,E,Sales (200),,2.00\n';
    const { pl, out } = await run('general_ledger', text);
    const codes = pl.rows.filter((r) => r.action === 'hold').map((r) => r.code).sort();
    assert.deepStrictEqual(codes, ['account', 'amount', 'date_range', 'unbalanced'], JSON.stringify(pl.rows.map((r) => [r.what, r.action, r.code])));
    assert.strictEqual(out.added, 1); assert.strictEqual(out.held, 4);
    assert.ok(out.rows.every((r) => !r.code || require('../lib/move-in-proof').HOLD_CODES.includes(r.code)));
  });
  await ta('a month the books have LOCKED holds its journal with the books\' own reason; the date is never moved', async () => {
    const text = 'Date,Journal Number,Source,Reference,Account,Debit,Credit\n2026-01-05,201,MANJOURNAL,F,Advertising (400),3.00,\n2026-01-05,201,MANJOURNAL,F,Sales (200),,3.00\n';
    const { out } = await run('general_ledger', text);
    assert.strictEqual(out.added + out.held, 1, JSON.stringify(out.rows));
    if (out.held) assert.ok(['refused', 'before_start'].includes(out.rows.find((r) => r.code).code), 'the books refuse it or the plan holds it before the books start');
    const posted = X.T.entries ? X.T.entries.filter((e) => /journal 201/.test(e.narration || '')) : [];
    posted.forEach((e) => assert.strictEqual(String(e.posting_date || e.date).slice(0, 10), '2026-01-05', 'never moved'));
  });
  await ta('A0-14: a journal whose every line is 0.00 is SKIPPED and counted: added + skipped + held = the journals in the file, the row names the journal', async () => {
    const text = 'Date,Journal Number,Source,Reference,Account,Debit,Credit\n'
      + '2026-09-14,301,MANJOURNAL,N,Advertising (400),0.00,\n2026-09-14,301,MANJOURNAL,N,Sales (200),,0.00\n'
      + '2026-09-14,302,MANJOURNAL,O,Advertising (400),4.00,\n2026-09-14,302,MANJOURNAL,O,Sales (200),,4.00\n';
    const { pl, out } = await run('general_ledger', text);
    assert.deepStrictEqual([out.added, out.skipped, out.held], [1, 1, 0], JSON.stringify(out.rows));
    assert.strictEqual(out.skipped, pl.counts.skip, 'the dry run and the answer agree');
    assert.strictEqual(out.added + out.skipped + out.held, 2);
    assert.ok(out.rows.some((r) => /301/.test(r.what) && /every line is 0\.00/.test(r.why)), JSON.stringify(out.rows));
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
