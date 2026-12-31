// @guard
'use strict';
/**
 * tests/pay-run-staff.test.cjs — PPL-52: a pay run with a line for each person (import door), the hand-computed 5-staff AU cafe week.
 * Offline: a fake handle answers the SQL, schema.hasTable is stubbed. The PAYG figures are the shop's payroll tool's (INPUTS, kept as given); the table below is the ATO weekly
 * scale 2 sample (Taxation Administration (Withholding Schedules) Instrument 2026, F2026L00716, https://www.legislation.gov.au/F2026L00716/asmade/2026-06-12/text/original/word;
 * rows read by cb-country 5 Dec 2026: docs/17-people-employees-hr-and-payroll/AU-PAYROLL-ROWS-VERIFIED.md row 1), y = ax - b, x = whole dollars + 0.99, to the nearest dollar:
 *   Ava 700.00  <721  0.1700 x 700.99 - 54.3473 = 64.82   -> 65     super 12% = 84.00   net 635
 *   Ben 950.00  <1282 0.3227 x 950.99 - 185.1935 = 121.69 -> 122    super 12% = 114.00  net 828
 *   Cara 1200   <1282 0.3227 x 1200.99 - 185.1935 = 202.37 -> 202   super 12% = 144.00  net 998
 *   Dev 500.00  <538  0.1500 x 500.99 - 54.3462 = 20.80   -> 21     super 12% = 60.00   net 479
 *   Eli 350.00  <362  nil -> 0                                      super 12% = 42.00   net 350
 *   totals: gross 3,700.00 · PAYG 410.00 · super 444.00 · net 3,290.00. Journal: Dr wages 3,700 · Dr superannuation 444 · Cr PAYG payable 410 · Cr super payable 444 · Cr wages payable 3,290 (4,144 = 4,144). BAS W1 3,700 · W2 410.
 * (12% super: SGAA 1992 s.17A(2), in force from 1 Jul 2025.)
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const schemaPath = require.resolve('../lib/schema');
require.cache[schemaPath] = { id: schemaPath, filename: schemaPath, loaded: true, exports: { hasTable: async () => true } };
const staff = require('../lib/pay-run-staff');
const payRun = require('../lib/posting-pay-run');
let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const PASTE = 'Name\tGross\tWithheld\tSuper\nAva\t700\t65\t84\nBen\t950\t122\t114\nCara\t1200\t202\t144\nDev\t500\t21\t60\nEli\t350\t0\t42';
const WEEK = { client_ref: 'wk1', period_from: '2026-11-30', period_to: '2026-12-06' };
const shop = { cur: 'AUD', s: {} };
const refusal = async (fn) => { try { await fn(); } catch (e) { return e.message; } return null; };
const host = { toMinor: (v) => Math.round(Number(v) * 100), refuse: (w) => new Error(w), makeLine: (role, dr, cr) => ({ role, dr, cr }), owner: () => {}, classOf: () => {} };
const CTX = { pack: {}, P: { accountOf: () => ({}) } };
const asEvent = (run) => Object.assign({ type: 'pay_run', class: 'wages', owner: true }, run);
const fake = (rows, seen) => ({ query: async (sql, args) => { seen.push({ sql, args }); return { rows: rows || [] }; } });
const weekRun = () => staff.staffRun(shop, Object.assign({ paste: PASTE }, WEEK));

(async () => {
  await it('the pasted week becomes 5 people, keyed by lower-cased name, in major units', async () => {
    const run = await weekRun();
    assert.deepStrictEqual(run.employees.map((p) => [p.id, p.gross, p.withheld, p.super]), [['ava', 700, 65, 84], ['ben', 950, 122, 114], ['cara', 1200, 202, 144], ['dev', 500, 21, 60], ['eli', 350, 0, 42]]);
  });
  await it('the engine totals of the run are gross 3700, withheld 410, super 444, net 3290 (minor units)', async () => {
    const run = await weekRun();
    const t = payRun.payrun.totals(host, { employees: run.employees }, 'AUD');
    assert.deepStrictEqual([t.gross, t.withheld, t.pension, t.net, t.count], [370000, 41000, 44400, 329000, 5]);
  });
  await it('the one summary journal: Dr wages 3700 and super 444 · Cr PAYG 410, super payable 444, wages payable 3290; balanced; W1 3700, W2 410', async () => {
    const run = await weekRun();
    const lines = payRun.rules(host).pay_run(asEvent({ employees: run.employees }), 'AUD', CTX);
    assert.deepStrictEqual(lines.map((l) => [l.role, l.dr, l.cr]), [['wages', 370000, 0], ['superannuation', 44400, 0], ['payg_withholding_payable', 0, 41000], ['super_payable', 0, 44400], ['wages_payable', 0, 329000]]);
    assert.strictEqual(lines.reduce((n, l) => n + l.dr, 0), lines.reduce((n, l) => n + l.cr, 0));
  });
  await it('the same totals keyed as ONE employee-less line give the same journal (no drift on 2-decimal AUD)', async () => {
    const run = await weekRun();
    const one = payRun.rules(host).pay_run(asEvent({ gross: 3700, withheld: 410, super: 444 }), 'AUD', CTX);
    assert.deepStrictEqual(payRun.rules(host).pay_run(asEvent({ employees: run.employees }), 'AUD', CTX), one);
  });
  await it('keyed totals that do not add up to the lines are refused, with no amount in the words', async () => {
    const said = await refusal(() => staff.staffRun(shop, Object.assign({ paste: PASTE, gross: 3600 }, WEEK)));
    assert.ok(/gross total you keyed is not the total of the lines/.test(said) && !/3600|3700/.test(said), said);
  });
  await it('keyed totals that add up are accepted', async () => {
    const run = await staff.staffRun(shop, Object.assign({ paste: PASTE, gross: 3700, withheld: 410, super: 444 }, WEEK));
    assert.strictEqual(run.employees.length, 5);
  });
  await it('refused in words: no people, a name twice (case ignored), no client_ref, no period, an inverted period, a header without gross, list and paste together', async () => {
    assert.ok(/at least one person/.test(await refusal(() => staff.staffRun(shop, Object.assign({ employees: [] }, WEEK)))));
    assert.ok(/twice/.test(await refusal(() => staff.staffRun(shop, Object.assign({ paste: 'name,gross\nAva,700\nAVA ,300' }, WEEK)))));
    assert.ok(/client_ref/.test(await refusal(() => staff.staffRun(shop, { paste: PASTE, period_from: '2026-11-30', period_to: '2026-12-06' }))));
    assert.ok(/pay period/.test(await refusal(() => staff.staffRun(shop, { paste: PASTE, client_ref: 'r' }))));
    assert.ok(/ends before/.test(await refusal(() => staff.staffRun(shop, { paste: PASTE, client_ref: 'r', period_from: '2026-12-06', period_to: '2026-11-30' }))));
    assert.ok(/name the columns/.test(await refusal(() => staff.staffRun(shop, Object.assign({ paste: 'who,pay\nAva,700' }, WEEK)))));
    assert.ok(/not both/.test(await refusal(() => staff.staffRun(shop, Object.assign({ paste: PASTE, employees: [{}] }, WEEK)))));
  });
  await it('a person with no super is refused 400 naming the row and the field, never a 500 and never quietly nil; a keyed 0 is accepted', async () => {
    const people = [{ name: 'Ava', gross: 700, withheld: 65, super: 84 }, { name: 'Ben', gross: 950, withheld: 122 }];
    let failure = null;
    try { staff.superGiven((await staff.staffRun(shop, Object.assign({ employees: people }, WEEK))).employees); } catch (e) { failure = e; }
    assert.ok(failure && failure.code === 'BOOKS_BAD_REQUEST' && /^Row 2 needs the super\./.test(failure.message) && !/Ben|950/.test(failure.message), failure ? failure.code + ' ' + failure.message : 'accepted');
    const run = await staff.staffRun(shop, Object.assign({ employees: [people[0], Object.assign({ super: 0 }, people[1])] }, WEEK));
    assert.strictEqual(run.employees[1].super, 0);
  });
  await it('a totals entry (no people) is not touched: staffRun answers null', async () => {
    assert.strictEqual(await staff.staffRun(shop, { gross: '3700', withheld: '410' }), null);
  });
  await it('before b935 runs (no table) a staff run is refused in words, not a 500', async () => {
    const stub = require.cache[schemaPath].exports;
    stub.hasTable = async () => false;
    const said = await refusal(weekRun);
    stub.hasTable = async () => true;
    assert.ok(/not switched on/.test(said) && /one total/.test(said), said);
  });
  await it('store: takes the shop lock, checks the overlap, then ONE insert of five people, in minor units', async () => {
    const run = await weekRun();
    const seen = [];
    await staff.store(fake([], seen), 'e1', 'en1', asEvent({ employees: run.employees, period_from: run.period_from, period_to: run.period_to }), 'AUD');
    assert.ok(seen.length === 3 && /pg_advisory_xact_lock/.test(seen[0].sql) && /reverses_entry_id/.test(seen[1].sql) && /INSERT INTO pay_run_line/.test(seen[2].sql));
    assert.deepStrictEqual(seen[2].args.slice(5), [['ava', 'ben', 'cara', 'dev', 'eli'], ['Ava', 'Ben', 'Cara', 'Dev', 'Eli'], [70000, 95000, 120000, 50000, 35000], [6500, 12200, 20200, 2100, 0], [8400, 11400, 14400, 6000, 4200], [63500, 82800, 99800, 47900, 35000], [null, null, null, null, null], 'AUD', [0, 0, 0, 0, 0], ['[]', '[]', '[]', '[]', '[]']]);
    assert.ok(/currency/.test(seen[2].sql) && seen[2].args[12] === 'AUD', 'the run currency is written with every row (CUR-1)');
    assert.ok(/retain_until/.test(seen[2].sql) && /interval '7 years'/.test(seen[2].sql));
  });
  await it('store: a person already on an overlapping, not reversed run refuses the whole run (409) and writes nothing', async () => {
    const seen = [];
    const handle = { query: async (sql) => { seen.push(sql); return { rows: /SELECT l.person_key/.test(sql) ? [{ person_key: 'ava' }] : [] }; } };
    const run = await staff.staffRun(shop, Object.assign({ paste: PASTE }, WEEK, { client_ref: 'wk2', period_from: '2026-12-01', period_to: '2026-12-07' }));
    let failure = null;
    try { await staff.store(handle, 'e1', 'en2', asEvent({ employees: run.employees, period_from: run.period_from, period_to: run.period_to }), 'AUD'); } catch (e) { failure = e; }
    assert.ok(failure && failure.status === 409 && failure.code === 'BOOKS_CONFLICT' && /^Row 1 /.test(failure.message) && !/Ava/.test(failure.message));
    assert.ok(!seen.some((sql) => /INSERT INTO pay_run_line/.test(sql)));
  });
  await it('store: a totals entry (no people) writes nothing', async () => {
    const seen = [];
    await staff.store(fake([], seen), 'e1', 'en3', asEvent({ gross: 3700, withheld: 410 }), 'AUD');
    assert.strictEqual(seen.length, 0);
  });
  await it('no echo: no refusal names an imported person or carries a pay figure (names Zed Zebra and Quinn Quill, gross 61234.56)', async () => {
    const base = Object.assign({ client_ref: 'r' }, { period_from: '2026-11-30', period_to: '2026-12-06' });
    const attempts = [
      () => staff.staffRun(shop, Object.assign({ paste: 'name,gross,withheld\nZed Zebra,61234.56,9\nzed zebra,100,0' }, base)),
      () => staff.staffRun(shop, Object.assign({ paste: 'name,gross,withheld\nZed Zebra,61234.56,99999.99' }, base)),
      () => staff.staffRun(shop, Object.assign({ paste: 'name,gross\nQuinn Quill,x1' }, base)),
      () => staff.staffRun(shop, Object.assign({ paste: 'name,gross,withheld\nZed Zebra,61234.56,9', gross: '1' }, base)),
      () => staff.staffRun(shop, Object.assign({ paste: 'name,gross,employee id\nQuinn Quill,5,not-a-uuid' }, base))
    ];
    for (const attempt of attempts) {
      const said = await refusal(attempt);
      assert.ok(said && !/Zed|Zebra|Quinn|Quill|61234|9999|zed/i.test(said), said);
    }
    const handle = { query: async (sql) => ({ rows: /SELECT l.person_key/.test(sql) ? [{ person_key: 'zed zebra' }] : [] }) };
    const run = await staff.staffRun(shop, Object.assign({ paste: 'name,gross\nZed Zebra,61234.56' }, base));
    let failure = null;
    try { await staff.store(handle, 'e1', 'en9', asEvent({ employees: run.employees, period_from: run.period_from, period_to: run.period_to }), 'AUD'); } catch (e) { failure = e; }
    assert.ok(failure && !/Zed|Zebra|61234/i.test(failure.message), failure && failure.message);
    const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'pay-run-staff.js'), 'utf8');
    assert.ok(!/log\.|console\./.test(source), 'pay-run-staff.js writes no log line');
  });
  await it('the employee id of an import is kept beside the name key', async () => {
    const id = '0a1b2c3d-1111-4222-8333-444455556666';
    const run = await staff.staffRun(shop, Object.assign({ paste: 'name,gross,employee id\nAva,700,' + id }, WEEK));
    assert.strictEqual(run.employees[0].employee_id, id);
    assert.strictEqual(run.employees[0].id, 'ava');
  });
  await it('PAY-DED-1: a 50.00 post-tax deduction: take-home 850.00 stored, the journal credits deductions payable 50.00 and wages payable 850.00, balanced', async () => {
    const pack = { ledgers: [] }, ctx = { pack, P: { accountOf: () => ({}) } };
    const run = await staff.staffRun(shop, Object.assign({ paste: 'Name\tGross\tWithheld\tSuper\tDeduction\nAva\t1000\t100\t120\t50' }, WEEK));
    assert.strictEqual(run.employees[0].deduction, 50);
    const lines = payRun.rules(host).pay_run(asEvent({ employees: run.employees }), 'AUD', ctx);
    assert.deepStrictEqual(lines.map((l) => [l.role, l.dr, l.cr]), [['wages', 100000, 0], ['superannuation', 12000, 0], ['payg_withholding_payable', 0, 10000], ['super_payable', 0, 12000], ['deductions_payable', 0, 5000], ['wages_payable', 0, 85000]]);
    assert.strictEqual(lines.reduce((n, l) => n + l.dr, 0), lines.reduce((n, l) => n + l.cr, 0));
    const seen = [];
    await staff.store(fake([], seen), 'e1', 'en5', asEvent({ employees: run.employees, period_from: run.period_from, period_to: run.period_to }), 'AUD');
    const args = seen[2].args;
    assert.deepStrictEqual([args[7], args[8], args[9], args[10], args[13], args[14]], [[100000], [10000], [12000], [85000], [5000], ['[{"label":"Deductions","amount_minor":5000}]']]);
    assert.ok(/deductions_minor, deduction_items/.test(seen[2].sql));
  });
  await it('PAY-DED-1: named items are kept with their names (minor units); a header "Post-tax deductions" is read; items beside no total add up or are refused', async () => {
    const run = await staff.staffRun(shop, Object.assign({ employees: [{ name: 'Ava', gross: 1000, withheld: 100, deduction: 50, deduction_items: [{ label: 'Union fee', amount: 20 }, { label: 'Loan repayment', amount: 30 }] }] }, WEEK));
    const seen = [];
    await staff.store(fake([], seen), 'e1', 'en6', asEvent({ employees: run.employees, period_from: run.period_from, period_to: run.period_to }), 'AUD');
    assert.deepStrictEqual(JSON.parse(seen[2].args[14][0]), [{ label: 'Union fee', amount_minor: 2000 }, { label: 'Loan repayment', amount_minor: 3000 }]);
    const pasted = await staff.staffRun(shop, Object.assign({ paste: 'name,gross,post-tax deductions\nAva,1000,50' }, WEEK));
    assert.strictEqual(pasted.employees[0].deduction, 50);
  });
  await it('PAY-DED-1: refused in words, naming Row N and no amount: a deduction over what is left, a negative one, items that do not add up, a malformed item; the net is never taken from the sender', async () => {
    const people = (row) => staff.staffRun(shop, Object.assign({ employees: [Object.assign({ name: 'Zed Zebra', gross: 1000, withheld: 100 }, row)] }, WEEK));
    for (const row of [{ deduction: 950 }, { deduction: -5 }, { deduction: 50, deduction_items: [{ label: 'Union fee', amount: 20 }] }, { deduction: 50, deduction_items: [null] }, { deduction: 50, deduction_items: 'x' }]) {
      const said = await refusal(() => people(row));
      assert.ok(said, 'refused: ' + JSON.stringify(row));
      assert.ok(!/Zed|Zebra|950/.test(said), said);
    }
    const run = await people({ deduction: 50, net: 900 });
    assert.ok(!('net' in run.employees[0]), 'a net sent with a row is ignored: the engine works the take-home out');
  });
  await it('PAY-DED-1 migration: the amounts CHECK is net = gross - withheld - deductions, the items-sum function validates, the file converges on a table of the first version, ROLL BACK drops the function', async () => {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'b935_pay_run_line.sql'), 'utf8');
    assert.ok(/net_minor = gross_minor - withheld_minor - deductions_minor/.test(sql) && !/net_minor = gross_minor - withheld_minor\)/.test(sql));
    assert.ok(/deductions_minor >= 0 AND withheld_minor \+ deductions_minor <= gross_minor/.test(sql));
    assert.ok(/ADD COLUMN IF NOT EXISTS deductions_minor/.test(sql) && /ADD COLUMN IF NOT EXISTS deduction_items/.test(sql) && /DROP CONSTRAINT IF EXISTS pay_run_line_amounts/.test(sql));
    assert.ok(/pay_run_line_items_sum\(items jsonb\)[\s\S]*IMMUTABLE/.test(sql) && /jsonb_typeof\(items\) <> 'array'/.test(sql) && /DROP FUNCTION IF EXISTS public.pay_run_line_items_sum\(jsonb\)/.test(sql));
    assert.ok(/COALESCE\(public\.pay_run_line_items_sum\(deduction_items\) = deductions_minor, false\)/.test(sql), 'a NULL sum must refuse, not pass');
    assert.ok(/money-group: currency covers [^\n]*deductions_minor/.test(sql));
  });
  await it('migration: unique per entry+person, a non-blank key, the period index, ONE purge exit past retain_until; an ordinary update or delete stays refused; the test-data purge skips the table', async () => {
    const root = path.join(__dirname, '..');
    const sql = fs.readFileSync(path.join(root, 'migrations', 'b935_pay_run_line.sql'), 'utf8');
    assert.ok(/UNIQUE \(entity_id, entry_id, person_key\)/.test(sql) && /length\(btrim\(person_key\)\) > 0/.test(sql) && /pay_run_line_period_idx ON pay_run_line \(entity_id, period_from, period_to\)/.test(sql));
    assert.ok(/retain_until\s+date\s+NOT NULL/.test(sql) && /employee_id\s+uuid,/.test(sql));
    const guard = sql.slice(sql.indexOf('FUNCTION public.pay_run_line_guard'), sql.indexOf('CREATE TRIGGER pay_run_line_insert_only'));
    assert.ok(/TG_OP = 'DELETE' AND current_setting\('cb.pay_run_line_purge', true\) = 'on' AND OLD.retain_until < current_date/.test(guard) && /RAISE EXCEPTION/.test(guard), 'only a flagged DELETE past retain_until passes, every other UPDATE or DELETE raises');
    assert.ok(/BEFORE DELETE OR UPDATE ON pay_run_line/.test(sql));
    assert.ok(/f_pay_run_line_purge\(\)[\s\S]*SECURITY DEFINER/.test(sql) && /REVOKE ALL ON FUNCTION ops.f_pay_run_line_purge\(\) FROM PUBLIC/.test(sql) && /GRANT EXECUTE ON FUNCTION ops.f_pay_run_line_purge\(\) TO cb_ops/.test(sql));
    assert.ok(!/GRANT[^;]*(UPDATE|DELETE)[^;]*pay_run_line TO cb_app/.test(sql));
    const purge = fs.readFileSync(path.join(root, 'migrations', 'purge_test_entities_ROUTINE.sql'), 'utf8');
    assert.ok(/c\.table_name <> 'pay_run_line'/.test(purge));
  });
  await it('wiring: the writer calls store, the preview never does; no other lib or route file touches pay_run_line (no reader but the two behind payDetailsGate with the access log: payroll-ytd.js, pay-last-run.js)', async () => {
    const root = path.join(__dirname, '..');
    /* lib/capabilities.js only LISTS the table's name in MANIFEST.tables (it neither reads nor writes it), so that one quoted name is excused; every other mention, in any file, fails */
    const touches = (text, name) => /pay_run_line/.test(name === 'lib/capabilities.js' ? text.replace("'pay_run_line'", '') : text);
    const books = fs.readFileSync(path.join(root, 'lib', 'books.js'), 'utf8');
    const preview = books.slice(books.indexOf('async function previewEntry'), books.indexOf('async function writeJournal'));
    assert.ok(/pay-run-staff'\)\.store\(/.test(books) && !/pay-run-staff/.test(preview));
    ['lib', 'routes'].forEach((dir) => fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.js') && f !== 'pay-run-staff.js' && f !== 'pay-run-line-facts.js' /* S06a: the widened insert of the same writer, chosen by store() */ && f !== 'payroll-calendar.js' /* payui-1224: a READER behind the same gate (the route), logged per person */ && f !== 'payroll-ytd.js' /* S06b: a READER behind payDetailsGate (the route), logged by field names per person */ && f !== 'pay-last-run.js' /* S04 variance: a READER behind the same gate (only the preview, which logs each person worked) */).forEach((f) => {
      assert.ok(!touches(fs.readFileSync(path.join(root, dir, f), 'utf8'), dir + '/' + f), dir + '/' + f + ' touches pay_run_line');
    }));
    assert.ok(touches("db.query('SELECT 1 FROM pay_run_line')", 'lib/capabilities.js') && touches("'pay_run_line'", 'lib/other.js'), 'only the quoted name in the capabilities manifest is excused');
  });
  console.log(pass + ' passed');
})();
