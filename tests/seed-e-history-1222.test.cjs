// @guard
'use strict';
/**
 * tests/seed-e-history-1222.test.cjs — T1: three seed tools that no passing run ever executed, now REQUIRED or run and CALLED (22 Dec 2026, cov-api-circle-1222)
 * OWNS      tools/seed/seed-e.cjs (plan, expected, TROUBLE, the stamp statement, firmPhase against a stub of the api door), tools/seed/seed-e-trouble.cjs (the journals of each trouble kind) and
 *           tools/seed/make-history-84.cjs (run with the file system stood in by a stub, so nothing on disk is written).
 * CALLED BY scripts/guards.cjs (the // @guard marker above) · the api CI run; the coverage recorder credits the tested column for a module a passing run executed.
 * RULE      no database, no network, no clock, no real shop: every expected value is worked by hand from the rule printed in the file header (i mod 3 · i even · i mod 5 · i mod 4 · i mod 6 / 12), never what the code printed.
 * MUTANT    (proved on a booked box) the mod-3 test flipped · the lodged rule dropped · the loss amounts swapped · the growth 1.08 changed: each turns one case red.
 * CARD      26-reporting-mis-and-bi/mis
 */
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const ROOT = path.join(__dirname, '..');
const seedE = require(path.join(ROOT, 'tools', 'seed', 'seed-e.cjs'));
const trouble = require(path.join(ROOT, 'tools', 'seed', 'seed-e-trouble.cjs'));
let pass = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log('   ok   ' + name); };

(async () => {
  await ok('seed-e plan: client 4 is Complete, Checked, no query, Ready and Lodged (4 is even, mod 3 is 1, mod 5 is 4, mod 4 is 0)', async () => {
    const p = seedE.plan(4);
    assert.deepStrictEqual([p.complete, p.checked, p.query, p.ready, p.lodged, p.blocker, p.locks, p.bank], [true, true, false, true, true, null, true, 'ok']);
  });

  await ok('seed-e plan: client 10 has an open query, so it is Checked but not Ready', async () => {
    const p = seedE.plan(10);
    assert.deepStrictEqual([p.complete, p.checked, p.query, p.ready, p.lodged], [true, true, true, false, false]);
  });

  await ok('seed-e plan: the not-Complete third alternates its blocker (3 and 9 months, 6 bank difference, 12 no statement)', async () => {
    const pick = (i) => { const p = seedE.plan(i); return [p.complete, p.blocker, p.locks, p.bank]; };
    assert.deepStrictEqual(pick(3), [false, 'months', false, 'ok']);
    assert.deepStrictEqual(pick(9), [false, 'months', false, 'ok']);
    assert.deepStrictEqual(pick(6), [false, 'bank_diff', true, 'diff']);
    assert.deepStrictEqual(pick(12), [false, 'bank_none', true, 'none']);
  });

  await ok('seed-e plan: an odd Complete client (7) is not Checked, and carries its planned trouble', async () => {
    const p = seedE.plan(7);
    assert.deepStrictEqual([p.complete, p.checked, p.ready, p.lodged], [true, false, false, false]);
    assert.deepStrictEqual(p.trouble, { kind: 'sales_down', extra: 7000 });
    assert.strictEqual(seedE.plan(1).trouble, null);
  });

  await ok('seed-e expected: the counts for clients 1 to 12 are worked by hand', async () => {
    /* complete 1 2 4 5 7 8 10 11 = 8 · checked 2 4 8 10 = 4 · queries 5 10 = 2 · ready 2 4 8 = 3 · lodged 4 8 = 2 */
    assert.deepStrictEqual(seedE.expected(12), { books_in: 12, complete: 8, checked: 4, ready: 3, lodged_if_route: 2, queries: 2 });
    assert.deepStrictEqual(seedE.expected(0), { books_in: 0, complete: 0, checked: 0, ready: 0, lodged_if_route: 0, queries: 0 });
  });

  await ok('seed-e: the troubled clients are the six named, and none is a multiple of 5', async () => {
    assert.deepStrictEqual(Object.keys(seedE.TROUBLE).map(Number).sort((a, b) => a - b), [7, 8, 13, 17, 22, 26]);
    Object.keys(seedE.TROUBLE).forEach((i) => assert.notStrictEqual(Number(i) % 5, 0));
    assert.deepStrictEqual([seedE.FY_FROM, seedE.FY_TO], ['2025-07-01', '2026-06-30']);
  });

  await ok('seed-e stamp: the financial year and the time zone are filled in; the demo-client list is left for the caller', async () => {
    assert.ok(!seedE.STAMP_SQL.includes('%FY_FROM%') && !seedE.STAMP_SQL.includes('%FY_TO%') && !seedE.STAMP_SQL.includes('%TZ%'));
    assert.ok(seedE.STAMP_SQL.includes('2025-07-01') && seedE.STAMP_SQL.includes('2026-06-30') && seedE.STAMP_SQL.includes('Australia/Sydney'));
    assert.ok(seedE.STAMP_SQL.includes('%IDS%'));
    assert.ok(seedE.SEED_IDS_SQL.includes("'Seed E Client % - demo'"));
  });

  /* firmPhase against a stub of the api door */
  const stubDoor = (log, answers) => async (url, opts) => {
    opts = opts || {};
    log.push({ url, method: opts.method || 'GET', body: opts.body, headers: opts.headers, token: opts.token });
    if (answers[url]) return answers[url];
    if (url === '/api/entities/verify') return { status: 200, b: { token: 'T-firm', entity: { identity_id: 55 } } };
    if (url === '/api/governance/country-setup') return { status: 200, b: { done: true } };
    if (url === '/api/marks') return { status: 201, b: {} };
    return { status: 200, b: {} };
  };

  await ok('seed-e firmPhase: client 1 on a top-up run signs the firm in and posts no mark and no grant', async () => {
    const log = [], said = [];
    const h = { callApi: stubDoor(log, {}), sql: async () => { throw new Error('no query expected'); }, token: 'T-shop', shopId: 'S1', code: '123456', firm: 'firmx', firmName: 'Firm X', say: (x) => said.push(x), topup: true };
    const p = await seedE.firmPhase(h, 1);
    assert.strictEqual(p.i, 1);
    assert.deepStrictEqual(log.map((x) => x.method + ' ' + x.url), ['POST /api/entities/register', 'POST /api/entities/verify', 'GET /api/governance/country-setup']);
    assert.strictEqual(log[1].body.otp, '123456');
    assert.ok(said.includes('marks: 0 checked, 0 refused'));
  });

  await ok('seed-e firmPhase: client 1 first run connects the firm and gives BOTH grants, the adviser one owner-approves', async () => {
    const log = [], said = [];
    const answers = { '/api/entities/me': { status: 200, b: { bridge_id: 'B9' } }, '/api/network/connections': { status: 201, b: { id: 'E1' } } };
    const h = { callApi: stubDoor(log, answers), sql: async () => ({ rows: [] }), token: 'T-shop', shopId: 'S1', code: () => '654321', firm: 'firmx', firmName: 'Firm X', say: (x) => said.push(x) };
    await seedE.firmPhase(h, 1);
    const edge = log.find((x) => x.url === '/api/network/connections');
    assert.deepStrictEqual(edge.body, { childBridgeId: 'B9', type: 'agency' });
    assert.ok(log.some((x) => x.url === '/api/network/connections/E1/approve' && x.token === 'T-shop'));
    const grants = log.filter((x) => x.url === '/api/books-grants');
    assert.deepStrictEqual(grants.map((g) => g.body.preset), ['auditor', 'adviser']);
    assert.ok(grants.every((g) => g.body.grantee === '55' && g.body.expires_at === '2027-12-31' && g.body.consent === true));
    assert.strictEqual(grants[1].body.posting, 'owner_approves');
    assert.strictEqual(grants[0].body.posting, undefined);
    assert.strictEqual(log[1].body.otp, '654321', 'a code given as a function is called');
  });

  await ok('seed-e firmPhase: client 2 (Checked) marks every entry of the year it is shown, as the firm, for the shop', async () => {
    const log = [], said = [];
    const h = { callApi: stubDoor(log, {}), sql: async () => ({ rows: [{ entry_id: 11 }, { entry_id: 12 }] }), token: 'T-shop', shopId: 'S1', code: '1', firm: 'f', firmName: 'F', say: (x) => said.push(x), topup: true };
    await seedE.firmPhase(h, 2);
    const marks = log.filter((x) => x.url === '/api/marks');
    assert.deepStrictEqual(marks.map((m) => m.body), [
      { adopter: 'acc.audit', subject_id: '11', kind: 'checked' },
      { adopter: 'acc.audit', subject_id: '12', kind: 'checked' }
    ]);
    assert.ok(marks.every((m) => m.token === 'T-firm' && m.headers['X-Books-For'] === 'S1'));
    assert.ok(said.includes('marks: 2 checked, 0 refused'));
  });

  await ok('seed-e firmPhase: client 5 (open query, not Checked) leaves one query mark with its note on the first entry after the year', async () => {
    const log = [], said = [];
    const h = { callApi: stubDoor(log, {}), sql: async () => ({ rows: [{ entry_id: 900 }] }), token: 'T-shop', shopId: 'S1', code: '1', firm: 'f', firmName: 'F', say: (x) => said.push(x) };
    await seedE.firmPhase(h, 5);
    const marks = log.filter((x) => x.url === '/api/marks');
    assert.strictEqual(marks.length, 1);
    assert.deepStrictEqual(marks[0].body, { adopter: 'acc.audit', subject_id: '900', kind: 'query', note: 'Please send the invoice for this entry (demo query).' });
    assert.ok(said.includes('query mark 201'));
  });

  await ok('seed-e firmPhase: a refused sign-in stops the phase with the answer in the message', async () => {
    const log = [];
    const h = { callApi: stubDoor(log, { '/api/entities/verify': { status: 401, b: { error: 'bad code' } } }), sql: async () => ({ rows: [] }), token: 't', shopId: 'S', code: '1', firm: 'f', firmName: 'F', say: () => {}, topup: true };
    await assert.rejects(() => seedE.firmPhase(h, 1), /firm sign-in refused: .*bad code/);
  });

  /* seed-e-trouble: the journals of each kind (cents; codes 1400 cash · 1500 bank · 1300 debtors · 3100 drawings · 4000 sales · 6010 rent) */
  await ok('seed-e-trouble: sales_down is one extra cash takings journal in each of Jul, Aug, Sep (7000 dollars = 700000 cents), balanced', async () => {
    const js = trouble.journalsOf({ kind: 'sales_down', extra: 7000 });
    assert.deepStrictEqual(js.map((j) => j.date), ['2026-07-20', '2026-08-20', '2026-09-20']);
    js.forEach((j) => assert.deepStrictEqual(j.lines, [{ code: '1400', dr_minor: 700000 }, { code: '4000', cr_minor: 700000 }]));
    assert.ok(js.every((j) => j.narration === 'demo: extra takings'));
  });

  await ok('seed-e-trouble: loss is a one-off repair in Sep (6000) and Oct (6500) paid from cash', async () => {
    const js = trouble.journalsOf({ kind: 'loss', sep: 6000, oct: 6500 });
    assert.deepStrictEqual(js.map((j) => j.date), ['2026-09-28', '2026-10-28']);
    assert.deepStrictEqual(js[0].lines, [{ code: '6010', dr_minor: 600000 }, { code: '1400', cr_minor: 600000 }]);
    assert.deepStrictEqual(js[1].lines, [{ code: '6010', dr_minor: 650000 }, { code: '1400', cr_minor: 650000 }]);
  });

  await ok('seed-e-trouble: late_debtors is one credit sale of 5000 dollars on 10 July owed by the named customer', async () => {
    const js = trouble.journalsOf({ kind: 'late_debtors', credit_sale: 5000 }, 'cust-1');
    assert.strictEqual(js.length, 1);
    assert.strictEqual(js[0].date, '2026-07-10');
    assert.deepStrictEqual(js[0].lines, [{ code: '1300', dr_minor: 500000, party: 'cust-1' }, { code: '4000', cr_minor: 500000 }]);
  });

  await ok('seed-e-trouble: cash_low is drawings of 101000 dollars, 90000 from cash and 11000 from bank, so debits equal credits', async () => {
    const js = trouble.journalsOf({ kind: 'cash_low' });
    assert.strictEqual(js.length, 1);
    assert.deepStrictEqual(js[0].lines, [{ code: '3100', dr_minor: 10100000 }, { code: '1400', cr_minor: 9000000 }, { code: '1500', cr_minor: 1100000 }]);
    assert.strictEqual(9000000 + 1100000, 10100000);
  });

  await ok('seed-e-trouble: a kind with no journal gives none', async () => {
    assert.deepStrictEqual(trouble.journalsOf({ kind: 'nothing' }), []);
  });

  /* make-history-84: run with the file system stood in */
  const historySource = path.join(ROOT, 'tools', 'seed', 'make-history-84.cjs');
  const runHistory = (base) => {
    const written = {};
    const fakeFs = { readFileSync: () => JSON.stringify(base), writeFileSync: (file, data) => { written[path.basename(file)] = data; } };
    const fakeRequire = (name) => (name === 'fs' ? fakeFs : require(name));
    const said = [];
    const source = fs.readFileSync(historySource, 'utf8').replace(/^#!.*\n/, '\n');
    vm.compileFunction(source, ['require', '__dirname', 'console'], { filename: historySource })(fakeRequire, path.dirname(historySource), { log: (x) => said.push(x) });
    return { written, said };
  };
  /* the 26 base months 2024-09 to 2026-10 all hold 10000 except 2024-09 (10800), 2024-11 (21600) and 2025-04 (10800) */
  const base = { start: '2024-09-01', daily_ex_gst: {} };
  for (let y = 2024, m = 9; y * 100 + m <= 202610; m === 12 ? (y++, (m = 1)) : m++) base.daily_ex_gst[y + '-' + String(m).padStart(2, '0')] = 10000;
  Object.assign(base.daily_ex_gst, { '2024-09': 10800, '2024-11': 21600, '2025-04': 10800 });

  await ok('make-history-84: 84 months from 2019-11 to 2026-10, written once to mis-history-84.json, the last 26 months unchanged', async () => {
    const { written, said } = runHistory(base);
    assert.deepStrictEqual(Object.keys(written), ['mis-history-84.json']);
    const out = JSON.parse(written['mis-history-84.json']);
    const keys = Object.keys(out.daily_ex_gst);
    assert.strictEqual(keys.length, 84);
    assert.strictEqual(keys[0], '2019-11');
    assert.strictEqual(keys[83], '2026-10');
    assert.strictEqual(out.start, '2019-11-01');
    assert.strictEqual(out.daily_ex_gst['2024-09'], 10800);
    assert.strictEqual(out.daily_ex_gst['2026-10'], 10000);
    assert.deepStrictEqual(said, ['84 months written']);
    assert.ok(written['mis-history-84.json'].endsWith('}\n'));
  });

  await ok('make-history-84: an earlier month is the same calendar month a year later taken back at 8 percent, whole dollars', async () => {
    const out = JSON.parse(runHistory(base).written['mis-history-84.json']).daily_ex_gst;
    assert.strictEqual(out['2023-09'], 10000, '10800 / 1.08');
    assert.strictEqual(out['2022-09'], 9259, '10800 / 1.08 squared = 9259.26');
    assert.strictEqual(out['2019-11'], 14701, '21600 / 1.08 to the 5th = 14700.9');
    assert.strictEqual(out['2020-02'], 6806, '10000 / 1.08 to the 5th = 6805.8');
    assert.strictEqual(out['2021-02'], 7350, '10000 / 1.08 to the 4th = 7350.3');
  });

  await ok('make-history-84: the lockdown months are cut by their own factor (Mar 0.9, Apr 0.62)', async () => {
    const out = JSON.parse(runHistory(base).written['mis-history-84.json']).daily_ex_gst;
    assert.strictEqual(out['2020-03'], 6125, '10000 / 1.08 to the 5th = 6805.8, times 0.9');
    assert.strictEqual(out['2020-04'], 4557, '10800 / 1.08 to the 5th = 7350.3, times 0.62');
  });

  console.log('seed-e-history-1222: ' + pass + ' cases passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
