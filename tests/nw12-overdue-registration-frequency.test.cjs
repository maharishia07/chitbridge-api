/**
 * nw12-overdue-registration-frequency.test.cjs — NW-12 (night walk 3 Dec 2026, NIGHT-02 AU): the To do warned "BAS FY27 Q1 (Jul–Sept 2026) was due 28 Oct 2026 and is not closed in the books"
 * for a shop that said it is NOT registered for GST and lodges MONTHLY; its "Open BAS" opened "This shop is not registered for GST, so there is no BAS to lodge."
 * FIXTURE   an AU shop, books from 1 Jul 2026 (opening balances), today 4 Dec 2026, every month open.
 * HAND      not registered → no overdue return at all (the BAS page's own rule, country-setup.registrationOf, read by books-period-state.registrationHeld).
 *           registered, monthly → Jul, Aug, Sep, Oct 2026 are overdue (each ended and past its due day), never a quarter; registered, quarterly (or nothing held) → Q1 only.
 * GUARD     drop the registration gate or the held frequency from books-start.overdueAndStart / return-overdue and this goes red.
 */
'use strict';
const assert = require('assert');
const path = require('path');
const lib = (name) => require(path.join(__dirname, '..', 'lib', name));
const R = lib('return-overdue.js');
const B = lib('books.js');
const BS = lib('books-start.js');
let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log('   ok   ' + name); };

const ends = ['07-31', '08-31', '09-30', '10-31', '11-30', '12-31', '01-31', '02-28', '03-31', '04-30', '05-31', '06-30'];
const FY27 = ends.map((e, i) => { const yr = i < 6 ? 2026 : 2027; return { fiscal_year: '2026-27', period: i + 1, start_date: yr + '-' + e.slice(0, 2) + '-01', end_date: yr + '-' + e, status: 'open', entries: i === 0 ? 1 : 0 }; });
const SHOP = { country: 'AU', timezone: 'Australia/Sydney', fy_start_month: 7, functional_currency: 'AUD', enabled: true, enabled_at: '2026-07-01T00:00:00.000Z' };
const today = '2026-12-04';
const pack = B.packOf(SHOP);
const nothingClosed = () => false;
const labels = (list) => list.map((item) => item.label).join(',');

/* the readers overdueAndStart asks, answered from the fixture (each is read through require(...).fn at call time) */
const store = lib('books-store.js'), period = lib('books-period.js'), state = lib('books-period-state.js');
store.periods = async () => FY27;
store.periodFigures = async () => [{ fiscal_year: '2026-27', period: 1, entries: 1 }]; /* the opening balances in July: the books start 1 Jul */
period.returnStatesFor = async () => new Map();
let registration = 'registered', frequency;
const realRegistrationHeld = state.registrationHeld;
state.registrationHeld = async () => registration;
state.heldAnswersInto = async (_h, _e, _p, query) => Object.assign({}, query, frequency ? { frequency } : {});
const handle = { query: async () => ({ rows: [] }) };

(async () => {
  await ok('the rule: monthly reads months, never a quarter; quarterly (or nothing said) reads Q1', () => {
    const monthly = R.overdueReturns(pack, today, ['2026-27'], nothingClosed, '2026-07-01', 'monthly');
    assert.ok(monthly.length === 4 && !/Q\d/.test(labels(monthly)), labels(monthly));
    assert.deepStrictEqual(monthly.map((item) => item.end), ['2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31']);
    const quarterly = R.overdueReturns(pack, today, ['2026-27'], nothingClosed, '2026-07-01');
    assert.ok(quarterly.length === 1 && /Q1/.test(quarterly[0].label), labels(quarterly));
  });
  await ok('the To do\'s read (overdueAndStart): registered + monthly held → the four months', async () => {
    registration = 'registered'; frequency = 'monthly';
    const { overdue } = await BS.overdueAndStart(handle, 'e1', SHOP, pack, today);
    assert.strictEqual(overdue.length, 4, labels(overdue));
  });
  await ok('registered, nothing held → the quarter (the other direction: the gate does not hide a real overdue BAS)', async () => {
    registration = 'registered'; frequency = undefined;
    const { overdue } = await BS.overdueAndStart(handle, 'e1', SHOP, pack, today);
    assert.ok(overdue.length === 1 && /Q1/.test(overdue[0].label), labels(overdue));
  });
  await ok('NW-12: said NOT registered → nothing overdue (the BAS page says there is no BAS to lodge)', async () => {
    registration = 'unregistered'; frequency = 'monthly';
    const { overdue, start, closedOf } = await BS.overdueAndStart(handle, 'e1', SHOP, pack, today);
    assert.deepStrictEqual(overdue, []);
    assert.strictEqual(closedOf({ period: 'Q2' }), true, 'every period reads closed: nothing is due next either');
    assert.strictEqual(start, '2026-07-01');
  });
  await ok('unknown (never said) is not "not registered": the overdue BAS stays', async () => {
    registration = 'unknown'; frequency = undefined;
    const { overdue } = await BS.overdueAndStart(handle, 'e1', SHOP, pack, today);
    assert.strictEqual(overdue.length, 1);
  });
  await ok("registrationHeld reads THE rule in the caller's handle: registered false → unregistered; nothing said → unknown; registered true → regular", async () => {
    const handleWith = (said) => ({ query: async (sql) => ({ rows: /entity_governance/.test(sql) ? [{ tax_registration: said }] : [{ gstn: null, country: 'AU', reg_type: null }] }) });
    assert.strictEqual(await realRegistrationHeld(handleWith({ registered: false }), 'e1'), 'unregistered');
    assert.strictEqual(await realRegistrationHeld(handleWith(null), 'e1'), 'unknown');
    assert.strictEqual(await realRegistrationHeld(handleWith({ registered: true }), 'e1'), 'regular');
  });
  console.log(n + ' passed');
})().catch((err) => { console.error(err); process.exitCode = 1; });
