/**
 * acc-588-one-late-return.test.cjs — ACC-588: which BAS is late and which is next had two pieces of code. The owner read the held monthly or quarterly answer and the registration
 * (books-start.overdueAndStart); the firm's client list read neither (books-practice.basOf), so it always counted quarters.
 * FIXTURE   an AU shop, books from 1 Jul 2026 (opening balances), nothing closed, today 25 Dec 2026.
 * HAND      monthly: Jul..Nov have ended, due 21 Aug · 21 Sep · 21 Oct · 21 Nov · 21 Dec, so 5 late; the oldest (Jul, due 21 Aug) is 126 days late (10 + 30 + 31 + 30 + 25).
 *           quarterly: Jul-Sep, due 28 Oct, so 1 late, 58 days (3 + 30 + 25); the next is Oct-Dec, due 28 Feb 2027.
 *           not registered: nothing is late and nothing is due.
 *           NZ two-monthly and AE quarterly (stagger held): the firm's next due date is the pack's own period table with the held answer, the same the shop's own return page reads.
 * GUARD     only lib/return-overdue.js may call overdueReturns / closedByMonths / nextReturnDue for the late-and-next answer: a second place turns this red.
 */
// @guard
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const lib = (name) => require(path.join(__dirname, '..', 'lib', name));
const B = lib('books.js');
const BS = lib('books-start.js');
const practice = lib('books-practice.js');
let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log('   ok   ' + name); };

const ends = ['07-31', '08-31', '09-30', '10-31', '11-30', '12-31', '01-31', '02-28', '03-31', '04-30', '05-31', '06-30'];
const FY27 = ends.map((e, i) => { const yr = i < 6 ? 2026 : 2027; return { fiscal_year: '2026-27', period: i + 1, start_date: yr + '-' + e.slice(0, 2) + '-01', end_date: yr + '-' + e, status: 'open', reason: null, entries: i === 0 ? 1 : 0 }; });
const SHOP = { country: 'AU', timezone: 'Australia/Sydney', fy_start_month: 7, functional_currency: 'AUD', enabled: true, enabled_at: '2026-07-01T00:00:00.000Z' };
const today = '2026-12-25';

/* the owner's readers, answered from the fixture (each is read through require(...).fn at call time) */
const store = lib('books-store.js'), period = lib('books-period.js'), state = lib('books-period-state.js');
store.periods = async () => FY27;
store.periodFigures = async () => [{ fiscal_year: '2026-27', period: 1, entries: 1 }];
period.returnStatesFor = async () => new Map();
let held = {};
state.registrationHeld = async () => held.registration;
state.heldAnswersInto = async (_h, _e, _p, query) => Object.assign({}, query, held.frequency ? { frequency: held.frequency } : {});
const handle = { query: async () => ({ rows: [] }) };

/** the same shop as the firm's one statement answers it */
const firmRow = ({ registration, frequency }) => ({
  entity_id: 'e1', setting: SHOP, identity: { country: 'AU', currency_code: 'AUD', timezone: 'Australia/Sydney', gstn: null, reg_type: null },
  gov: { fy_start_month: 7, registered_on: null, created: '2026-07-01', tax_registration: registration === 'unregistered' ? { registered: false } : { registered: true, asked: frequency ? { period: frequency } : {} } },
  books_start: { fiscal_year: '2026-27', period: 1, start_date: '2026-07-01' }, month_rows: FY27, close_refs: [],
  currencies: 1, items: [], quarter_start: '2026-10-01'
});
const GRANT = { grantor_name: 'Client', preset: 'accountant', grant_id: 'g1', granted_at: '2026-07-01', expires_at: '2027-07-01', can_see_costs: true };
const firmOf = (answers) => practice.shape(firmRow(answers), GRANT, null, today, null).bas;
const ownerOf = async (answers) => {
  held = answers;
  return (await BS.overdueAndStart(handle, 'e1', SHOP, B.packOf(SHOP), today)).overdue;
};

(async () => {
  await ok('monthly: both say 5 late, the oldest July, 126 days', async () => {
    const answers = { registration: 'regular', frequency: 'monthly' };
    const owner = await ownerOf(answers), firm = firmOf(answers);
    assert.strictEqual(owner.length, 5);
    assert.strictEqual(firm.overdue && firm.overdue.n, 5, JSON.stringify(firm.overdue));
    assert.strictEqual(firm.overdue.label, owner[0].label);
    assert.strictEqual(firm.overdue.days_late, 126);
    assert.strictEqual(firm.last_due_date_passed, '2026-12-21', 'November was due 21 Dec');
  });
  await ok('not registered: neither says late, the firm shows no next date and says why', async () => {
    const answers = { registration: 'unregistered' };
    assert.strictEqual((await ownerOf(answers)).length, 0);
    const firm = firmOf(answers);
    assert.strictEqual(firm.overdue, null, JSON.stringify(firm.overdue));
    assert.strictEqual(firm.due_date, null);
    assert.ok(/not registered/i.test(firm.why), firm.why);
  });
  await ok('quarterly stays as it was: 1 late (Q1, 58 days), next due 28 Feb 2027', async () => {
    const answers = { registration: 'regular' };
    const owner = await ownerOf(answers), firm = firmOf(answers);
    assert.strictEqual(owner.length, 1);
    assert.strictEqual(firm.overdue.n, 1);
    assert.strictEqual(firm.overdue.days_late, 58);
    assert.strictEqual(firm.due_date, '2027-02-28');
  });
  await ok('a tax close the books hold closes that month for the firm; another return\'s close and a row with no country close nothing', async () => {
    const answers = { registration: 'regular', frequency: 'monthly' };
    const july = (await ownerOf(answers))[0].period;
    const shaped = (refs) => practice.shape(Object.assign(firmRow(answers), { close_refs: refs }), GRANT, null, today, null).bas.overdue;
    assert.strictEqual(shaped(['gstclose:BAS:' + july]).n, 4);
    assert.strictEqual(shaped(['gstclose:GSTR3B:' + july]).n, 5);
    assert.strictEqual(practice.returnFactsOf({ setting: null }), null);
    assert.strictEqual(practice.returnFactsOf(null), null);
  });
  await ok('ACC-657: a nil-close marker counts for the firm only while nothing was opened since', async () => {
    const answers = { registration: 'regular', frequency: 'monthly' };
    const july = (await ownerOf(answers))[0].period;
    const firmLate = (rows) => practice.shape(Object.assign(firmRow(answers), { close_refs: ['nil:gstclose:BAS:' + july], month_rows: rows }), GRANT, null, today, null).bas.overdue.n;
    const julyAs = (change) => FY27.map((row) => (Number(row.period) === 1 ? Object.assign({}, row, change) : row));
    assert.strictEqual(firmLate(julyAs({ status: 'open', reason: null })), 5, 'opened again: late');
    assert.strictEqual(firmLate(julyAs({ status: 'soft_locked', reason: 'Tax period closed — July' })), 4, 'as the close left it');
    assert.strictEqual(firmLate(julyAs({ status: 'hard_locked', reason: 'Checked by hand' })), 5, 'hard locked by hand, the close words gone: reads open');
    assert.strictEqual(firmLate(FY27.filter((row) => Number(row.period) !== 1)), 4, 'no month row for July: nothing was opened');
  });
  await ok('NZ and AE: the firm\'s next date is the pack\'s period table with the held answer, never the answer for no period', async () => {
    const R = lib('return-overdue.js');
    for (const [country, period] of [['NZ', '2-monthly-A'], ['NZ', '6-monthly'], ['AE', 'quarterly-B']]) {
      const setting = { country, fy_start_month: 4, enabled: true };
      const pack = B.packOf(setting);
      const facts = practice.returnFactsOf({ setting, identity: { country }, gov: { tax_registration: { registered: true, asked: { period } } }, books_start: null, close_refs: [] });
      const bas = practice.basOf(setting, today, [], facts);
      const own = R.nextOpen(pack, today, facts.held, () => false, facts.start).next;
      assert.strictEqual(bas.due_date, own.due_date, country + ' ' + period);
      console.log('        ' + country + ' ' + period + ' held=' + JSON.stringify(facts.held) + ' next=' + bas.due_date + ' (no held answer: ' + practice.basOf(setting, today, []).due_date + ')');
    }
  });
  await ok('a quarter the books hold no month row for is owed (a nil return): late after its day, as it was next before it', async () => {
    const R = lib('return-overdue.js'), pack = B.packOf(SHOP);
    const onlyQ2 = FY27.slice(3, 6); /* Oct, Nov, Dec: no row for Jul-Sep */
    const owed = R.returnsOwed(pack, today, { rows: onlyQ2, start: '2026-07-01', registration: 'regular' });
    assert.deepStrictEqual(owed.overdue.map((item) => item.end), ['2026-09-30']);
    assert.strictEqual(R.nextOpen(pack, '2026-10-20', {}, R.returnsOwed(pack, '2026-10-20', { rows: onlyQ2, start: '2026-07-01' }).closedOf, '2026-07-01').next.due_date, '2026-10-28');
    const before = R.returnsOwed(pack, today, { rows: FY27, start: '2026-10-01', registration: 'regular' });
    assert.deepStrictEqual(before.overdue, [], 'months all before the books: not owed');
  });
  await ok('no month rows: late only when the books start is known; the next return is offered either way', async () => {
    const R = lib('return-overdue.js'), pack = B.packOf(SHOP);
    const owedFor = (rows, start) => R.returnsOwed(pack, today, { rows, start, registration: 'regular' });
    const unknown = owedFor([], undefined);
    assert.deepStrictEqual(unknown.overdue, [], 'no rows, no start: nothing says a period was owed');
    assert.strictEqual(R.nextOpen(pack, today, {}, unknown.closedOf).next.due_date, '2027-02-28');
    const known = owedFor([], '2026-07-01').overdue;
    assert.deepStrictEqual([known.length, known[0].start, known[0].end, known[0].days_late], [1, '2026-07-01', '2026-09-30', 58]);
    assert.deepStrictEqual(owedFor(FY27.slice(3, 6), undefined).overdue, [], 'rows, no start: a quarter without a row is not late');
  });
  await ok('the guard: one place works out late and next', async () => {
    const dir = path.join(__dirname, '..', 'lib');
    const allowed = new Set(['return-overdue.js', 'books-cashflow-return.js']);
    const second = fs.readdirSync(dir).filter((file) => file.endsWith('.js') && !allowed.has(file))
      .filter((file) => /\b(overdueReturns|closedByMonths|nextReturnDue)\s*\(/.test(fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')));
    assert.deepStrictEqual(second, []);
  });
  console.log(n + ' passed');
})().catch((err) => { console.error(err.message || err); process.exitCode = 1; });
