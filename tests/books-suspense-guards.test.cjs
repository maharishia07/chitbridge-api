// @guard
/**
 * books-suspense-guards.test.cjs — the ONE enforcer of who may touch Suspense (suspense lane, 29 Nov 2026), and the per-account caveat.
 * HAND CASES (AU, minor units): parks MJ/1 7500 from bank account u2 and MJ/2 3000 (money out) from bank account u5; a clear of MJ/1 for 2500.
 *  the sign-off of u2 lists MJ/1 only: 5000 left, count 1, with the shop-wide context (net 2000 over 2 items) and the REAL money words "A$50.00" / "A$20.00"; u5's lists MJ/2 only; an account with nothing parked: null.
 *  Only a contra (the park) may name 2900 through POST /events; each other kind (expense, income, capital, drawings, journal lines) is refused; a journal without clears_suspense naming 2900 is refused.
 *  A park with a live clear cannot be reversed (the reverse refusals read it); once the clear is reversed it can.
 * Run: node tests/books-suspense-guards.test.cjs
 */
'use strict';
const assert = require('assert'); let checks = 0; for (const key of ['ok', 'strictEqual', 'deepStrictEqual', 'match', 'notStrictEqual', 'throws', 'rejects']) { const real = assert[key]; if (typeof real === 'function') assert[key] = function () { checks++; return real.apply(this, arguments); }; } /* the guard runner needs a count of checks */
const S = require('../lib/books-suspense');
const itemsOf = (rows, day) => S.itemsOf(rows, day, 'AUD'); /* the money sums are in the shop's currency (MoneyOps) */
const money = (minor) => require('../lib/money-words').moneyWords(minor, 'AUD');
const row = (entry_no, posting_date, signed_minor, extra) => Object.assign({ entry_no, posting_date, signed_minor, source_ref: null, reverses_no: null, narration: null, other_accounts: [] }, extra);
const answer = itemsOf([
  row('MJ/1', '2026-10-02', 7500, { other_accounts: ['u2'] }),
  row('MJ/2', '2026-10-05', -3000, { other_accounts: ['u5'] }),
  row('MJ/3', '2026-11-10', -2500, { source_ref: 'manual:suspense-clear:MJ/1:x', other_accounts: ['u3'] })
], '2026-11-29');
const one = S.caveatOf(answer, money, 'u2');
assert.deepStrictEqual([one.count, one.total_minor, one.oldest, one.shop_total_minor, one.shop_count], [1, 5000, '2026-10-02', 2000, 2]);
assert.ok(one.words.startsWith('Includes A$50.00 of unreconciled items in suspense (2900): 1 item, oldest 2026-10-02.'), one.words);
assert.ok(one.words.endsWith('Suspense holds A$20.00 in all.'), one.words);
const two = S.caveatOf(answer, money, 'u5');
assert.deepStrictEqual([two.count, two.total_minor], [1, -3000]);
assert.strictEqual(S.caveatOf(answer, money, 'u9'), null, 'an account with nothing parked from it: no caveat');
assert.strictEqual(S.caveatOf(answer, money).count, 2, 'no account asked: the whole shop');

/* BROUGHT FORWARD (server's figure; the page never adds). HAND: parks Oct 2 cr 7500, Oct 20 dr 2000 (Oct net cr 5500), Nov 2 cr 1000; as at Nov 30 -> [Oct cr 5500], the Nov park is not carried */
const bf = (rows, day) => S.caveatOf(Object.assign(itemsOf(rows, day), { as_at: day }), money, 'u2').brought_forward;
const mine = (no, date, minor, extra) => row(no, date, minor, Object.assign({ other_accounts: ['u2'] }, extra));
assert.deepStrictEqual(bf([mine('MJ/1', '2026-10-02', 7500), mine('MJ/2', '2026-10-20', -2000), mine('MJ/3', '2026-11-02', 1000)], '2026-11-30'), [{ month: '2026-10', amount_minor: 5500, side: 'cr' }]);
/* 3 parks across 2 months: Sep cr 3000, Oct cr 7500, Nov cr 1000 -> Sep 3000 then Oct 7500 (oldest first) */
assert.deepStrictEqual(bf([mine('MJ/1', '2026-09-15', 3000), mine('MJ/2', '2026-10-02', 7500), mine('MJ/3', '2026-11-04', 1000)], '2026-11-30'), [{ month: '2026-09', amount_minor: 3000, side: 'cr' }, { month: '2026-10', amount_minor: 7500, side: 'cr' }]);
/* the park's own month carries nothing: null, never [] or 0 */
assert.strictEqual(bf([mine('MJ/1', '2026-10-02', 7500)], '2026-10-31'), null);
/* a part-cleared park carries what is left: Oct cr 7500, cleared 2000 in Nov -> Oct 5500 */
assert.deepStrictEqual(bf([mine('MJ/1', '2026-10-02', 7500), row('MJ/2', '2026-11-10', -2000, { source_ref: 'manual:suspense-clear:MJ/1:x' })], '2026-11-30'), [{ month: '2026-10', amount_minor: 5500, side: 'cr' }]);
/* a debit month beside a credit month: separate sides; a month that nets to nil is dropped */
assert.deepStrictEqual(bf([mine('MJ/1', '2026-09-03', -400), mine('MJ/2', '2026-10-02', 700), mine('MJ/3', '2026-10-09', -700), mine('MJ/4', '2026-11-04', 100)], '2026-11-30'), [{ month: '2026-09', amount_minor: 400, side: 'dr' }]);

const AU = { country: 'AU', currency: 'AUD' };
const line = (account) => ({ account, dr: 1, cr: 0 });
assert.strictEqual(S.refuseEventInto(AU, 'contra', { from: 'bank', to: '2900' }), undefined, 'the park is judged by guardPark, not here');
const naming = { expense: { paid_from: '2900' }, other_income: { into: '2900' }, capital: { into: 'suspense' }, drawings: { paid_from: '2900' }, bill: { ledger: '2900' }, journal: { lines: [line('2900')] }, expense_class: { class: '2900' } };
Object.keys(naming).forEach((kind) => assert.throws(() => S.refuseEventInto(AU, kind, naming[kind]), /Suspense is not keyed by hand/, kind));
['expense', 'other_income', 'capital'].forEach((kind) => assert.strictEqual(S.refuseEventInto(AU, kind, { paid_from: 'bank', into: 'bank', class: 'office' }), undefined, kind + ' with ordinary ledgers passes'));
assert.throws(() => S.refuseFreehand(AU, [line('2900')]), /not keyed by hand/);
/* the adviser's journal door (books-action) is the same rule */
const action = require('../lib/books-action');
assert.throws(() => action.journalEvent(AU, { date: '2026-10-02', lines: [{ account: '2900', dr: 1 }, { account: '1500', cr: 1 }] }, {}), /not keyed by hand/);

(async () => {
  require('../lib/books').settingOf = async () => ({ country: 'AU', currency: 'AUD' });
  const live = new Set(['11111111-1111-4111-8111-111111111111']);
  const db = { query: async (sql, params) => ({ rows: params[1].filter((id) => live.has(id)).map((entry_id) => ({ entry_id })) }) };
  const id = '11111111-1111-4111-8111-111111111111', other = '22222222-2222-4222-8222-222222222222';
  assert.deepStrictEqual([...(await S.parksWithClears(db, 'e', [id, other, 'not-a-uuid']))], [id], 'a park with a live clear is held; others are not');
  assert.deepStrictEqual([...(await S.parksWithClears(db, 'e', []))], []);
  live.clear();
  assert.deepStrictEqual([...(await S.parksWithClears(db, 'e', [id]))], [], 'clear reversed: the park may be reversed');
  assert.match(S.PARK_HAS_CLEARS_WORDS, /Clear or reverse the clearing first/);
  /* the trial balance's bank lines carry the SAME caveat, per account (one read for all the lines) */
  const lines = [{ account_id: 'u2', code: '1500' }, { account_id: 'u5', code: '1510' }, { account_id: 'u9', code: '1520' }];
  const tbDb = { query: async () => ({ rows: [{ entry_no: 'MJ/1', posting_date: '2026-10-02', source_ref: null, narration: null, reverses_no: null, signed_minor: '7500', other_accounts: ['u2'] }] }) };
  const chart = [{ account_id: 'u1', code: '2900', role: 'suspense', is_group: false }];
  const out = await S.withCaveats(tbDb, 'e', '2026-11-30', chart, lines, 'AUD');
  assert.deepStrictEqual([out[0].suspense_caveat.count, out[0].suspense_caveat.items[0].date, out[0].suspense_caveat.items[0].amount_minor, out[1].suspense_caveat, out[2].suspense_caveat], [1, '2026-10-02', 7500, null, null]);
  assert.ok(out[0].suspense_caveat.words.startsWith('Includes A$75.00 of unreconciled items'), out[0].suspense_caveat.words);
  assert.deepStrictEqual(await S.withCaveats(tbDb, 'e', '2026-11-30', chart, [], 'AUD'), []);
  /* the clear rule speaks in money words, not minor units */
  const items = itemsOf([row('MJ/1', '2026-10-02', 7500)], '2026-11-29');
  assert.match(S.clearCheck(items, 'MJ/1', -9000, [{ code: '4100', role: 'income' }], [], money), /more than is left in suspense for item MJ\/1 \(A\$75\.00 left\)/);
  /* a copied client_ref with no suspense line is no clear: the SQL asks for a suspense line on the park AND on the clear */
  let sqlSeen = '';
  await S.parksWithClears({ query: async (sql) => { sqlSeen = sql; return { rows: [] }; } }, 'e', ['11111111-1111-4111-8111-111111111111']);
  assert.ok((sqlSeen.match(/sa\.role = 'suspense'/g) || []).length === 1 && /ca\.role = 'suspense'/.test(sqlSeen), sqlSeen);
  /* the reversal's own guard: lock the park, then ask again inside the transaction */
  const trail = [];
  const guardDb = { query: async (sql, params) => { trail.push(sql.slice(0, 30)); return /SELECT entry_no/.test(sql) ? { rows: [{ entry_no: 'MJ/1' }] } : /pg_advisory/.test(sql) ? { rows: [] } : { rows: [{ entry_id: params[1][0] }] }; } };
  await assert.rejects(S.reverseGuard('e', '11111111-1111-4111-8111-111111111111')(guardDb), (err) => err.code === 'SUSPENSE_HAS_CLEARS' && /Clear or reverse the clearing first/.test(err.message));
  assert.ok(trail.some((sql) => /pg_advisory/.test(sql)) && trail.findIndex((sql) => /pg_advisory/.test(sql)) < trail.findIndex((sql) => /SELECT x.entry_id/.test(sql)), 'the lock is taken before the question: ' + trail.join(' | '));
  /* no custom suspense ledger can exist: the group takes no other ledger (so the one enforcer names every ledger it guards) */
  const plan = [{ account_id: 'g1', code: '2900', is_group: true, role: null }, { account_id: 'u1', code: '2900', is_group: false, role: 'suspense', parent_id: 'g1' }];
  await assert.rejects(require('../lib/books').addAccount({ query: async () => ({ rows: [] }) }, 'e', { name: 'Mystery', parent_id: 'g1' }, { chart: plan }), /Suspense keeps its one ledger/);
  console.log('books-suspense-guards: ok · ' + checks + ' checks');
})();
