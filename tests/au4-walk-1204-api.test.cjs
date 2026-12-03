// @guard
/**
 * au4-walk-1204-api.test.cjs - AU walk 4 Dec 2026, AU4-05 and AU4-07.
 *   AU4-05: a class key ('sundry_income') never reaches a narration as a word: the builders say the pack's name (else the key's words), and the Day book reader says legacy rows in words (books-input.noKeys).
 *   AU4-07: unlocking a month that is already open answers a refusal in words ("Nothing was changed"), not 200; unlocking a LOCKED month still works (both directions).
 * Fails when: the builders go back to 'Income received: ' + klass, the reader drops noKeys, or setPeriod drops refuseUnlockOfOpen.
 * Run (CI / SIT only): node tests/au4-walk-1204-api.test.cjs
 */
'use strict';
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = '';
const path = require('path'), fs = require('fs'), assert = require('assert');
const lib = (n) => require(path.join(__dirname, '..', 'lib', n + '.js'));
const src = (n) => fs.readFileSync(path.join(__dirname, '..', 'lib', n + '.js'), 'utf8');
const input = lib('books-input'), B = lib('books'), S = lib('books-store');
let fails = 0;
const t = (name, fn) => Promise.resolve().then(fn).then(() => console.log('  ok  ' + name), (e) => { fails++; console.log('  FAIL ' + name + ' - ' + (e && e.message)); });

(async () => {
  console.log('\n== AU4 walk 1204 (api) ==\n');
  await t('AU4-05 noKeys: a legacy class key reads in words, both prefixes', () => {
    assert.strictEqual(input.noKeys('Income received: sundry_income'), 'Income received: sundry income');
    assert.strictEqual(input.noKeys('Income received: interest_received'), 'Income received: interest received');
    assert.strictEqual(input.noKeys('Paid motor_vehicle_costs'), 'Paid motor vehicle costs');
  });
  await t('AU4-05 noKeys: typed words, plain one-word classes and non-string values come back as they were', () => {
    assert.strictEqual(input.noKeys('Paid rent'), 'Paid rent');
    assert.strictEqual(input.noKeys('Paid by gpay_ref_12 to the landlord'), 'Paid by gpay_ref_12 to the landlord');
    assert.strictEqual(input.noKeys('Sale invoice_no_7'), 'Sale invoice_no_7');
    assert.strictEqual(input.noKeys(null), null);
  });
  await t('AU4-05 the Day book reader and both builders go through the one label reader', () => {
    assert.ok(/noKeys\(require\('\.\/books-input'\)\.noIds\(line\.narration\)\)/.test(src('books-daybook')), 'books-daybook entryOf must call noKeys');
    const manual = src('books-manual');
    assert.ok(!/'Paid ' \+ klass|'Income received: ' \+ klass/.test(manual), 'a builder says the raw class key');
    assert.ok(/classWords\(books\.packOf\(x\.s\), 'expense_classes', klass\)/.test(manual) && /classWords\(books\.packOf\(x\.s\), 'income_classes', klass\)/.test(manual));
    const pack = { income_classes: [{ role: 'sundry_income', name: 'Sundry income' }] };
    assert.strictEqual(input.classWords(pack, 'income_classes', 'sundry_income'), 'Sundry income');
    assert.strictEqual(input.classWords(pack, 'income_classes', 'other_thing'), 'other thing');
    assert.strictEqual(input.classWords(null, 'income_classes', 'sundry_income'), 'sundry income');
  });
  const row = (status) => ({ fiscal_year: '2026', period: 3, status, reason: status === 'open' ? null : 'March signed off', locked_by: 'u1', locked_at: '2026-04-02T00:00:00Z' });
  let current = row('open');
  const writes = [];
  B.settingOf = async () => ({ entity_id: 'e1', enabled: true, country: 'AE', fy_start_month: 1, functional_currency: 'AED', pack_version: '1', timezone: 'Asia/Dubai' });
  S.periods = async () => [current];
  S.setPeriodStatus = async (db, e, fy, p, status, by, reason) => { writes.push([status, reason]); current = Object.assign({}, current, { status, reason }); };
  S.logChange = async () => {};
  const handle = { query: async () => ({ rows: [] }) };
  const press = (status, reason) => B.setPeriod(handle, 'e1', '2026', 3, status, 'u1', reason).then((r) => r, (err) => err);
  await t('AU4-07 an unlock of an OPEN month is refused in words, nothing is written', async () => {
    const err = await press('open', 'AU4 walk done');
    assert.ok(err && err.refused && /already open\. Nothing was changed/.test(err.message), String(err && err.message));
    assert.strictEqual(writes.length, 0);
  });
  /* the other direction (a locked month still unlocks, 200) is proven end to end in tax-lock-f4.test.cjs: October locks, unlocks, and a second unlock is refused 422 */
  console.log(fails ? '\n  ' + fails + ' failed' : '\n  all passed');
  process.exitCode = fails ? 1 : 0;
})();
