// @guard
/**
 * books-suspense.test.cjs — the suspense items, the clear rules and the caveat (suspense lane, 29 Nov 2026).
 * HAND CASES (minor units, AU, as at 2026-11-29): park A 2 Oct money IN 7500 (Cr 2900 +7500); park B 5 Oct money OUT 3000 (Dr 2900, -3000); a clear of A for 2500 (Dr 2900, -2500).
 *  → A: 5000 left, partly cleared, 58 days open (2 Oct → 29 Nov); B: 3000 open, 55 days; total = 5000 - 3000 = +2000 = the 2900 balance (7500 - 3000 - 2500); count 2; oldest 2026-10-02.
 *  A second clear of the last 5000 → A cleared; reversing B (+3000 linked to B) → B cleared; nothing left, total 0, caveat null.
 * RULES: more than is left refused; a second clear of a cleared item refused; the wrong direction refused; a bank, cash, card, upi or suspense target refused; a target under a blocked group refused; a good clear passes.
 * Run: node tests/books-suspense.test.cjs
 */
'use strict';
const assert = require('assert'); let checks = 0; for (const key of ['ok', 'strictEqual', 'deepStrictEqual', 'match', 'notStrictEqual', 'throws', 'rejects']) { const real = assert[key]; if (typeof real === 'function') assert[key] = function () { checks++; return real.apply(this, arguments); }; } /* the guard runner needs a count of checks */
const S = require('../lib/books-suspense');
const itemsOf = (rows, day) => S.itemsOf(rows, day, 'AUD'); /* the money sums are in the shop's currency (MoneyOps) */
const row = (entry_no, posting_date, signed_minor, extra) => Object.assign({ entry_no, posting_date, signed_minor, source_ref: null, reverses_no: null, narration: null }, extra);
const A = row('MJ/1', '2026-10-02', 7500, { source_ref: 'ev:contra:bank:0123456789abcdef01234567-4' }), B = row('MJ/2', '2026-10-05', -3000, { source_ref: 'ev:contra:bank:0123456789abcdef01234567-9' });
const clearA = row('MJ/3', '2026-11-10', -2500, { source_ref: 'manual:' + S.clearRefOf('MJ/1', 'x') });
const out = itemsOf([A, B, clearA], '2026-11-29');
const a = out.items.find((item) => item.entry_no === 'MJ/1'), b = out.items.find((item) => item.entry_no === 'MJ/2');
assert.deepStrictEqual([a.open_minor, a.cleared_minor, a.state, a.days_open, a.side, a.line], [5000, 2500, 'partly_cleared', 58, 'cr', 'bank:0123456789abcdef01234567-4']);
assert.deepStrictEqual([b.open_minor, b.state, b.days_open, b.side], [3000, 'open', 55, 'dr']);
assert.deepStrictEqual([out.total_minor, out.count, out.oldest], [2000, 2, '2026-10-02']);
assert.strictEqual(out.items.length, 2, 'a clear is no item of its own');
const done = itemsOf([A, B, clearA, row('MJ/4', '2026-11-11', -5000, { source_ref: 'manual:' + S.clearRefOf('MJ/1', 'y') }), row('MJ/5', '2026-11-12', 3000, { reverses_no: 'MJ/2' })], '2026-11-29');
assert.deepStrictEqual([done.count, done.total_minor, done.oldest, done.items.map((item) => item.state)], [0, 0, null, ['cleared', 'cleared']]);
assert.strictEqual(S.caveatOf(done, String), null, 'nothing parked: no caveat');
const rev = itemsOf([A, B, clearA, row('MJ/6', '2026-11-13', 2500, { reverses_no: 'MJ/3' })], '2026-11-29');
assert.strictEqual(rev.items.find((item) => item.entry_no === 'MJ/1').open_minor, 7500, 'reversing a clear reopens its park');
assert.strictEqual(itemsOf([A, B, clearA], '2026-11-29').total_minor, 7500 - 3000 - 2500, 'the items add up to the ledger balance');
const cav = S.caveatOf(out, (minor) => 'A$' + (minor / 100).toFixed(2));
assert.deepStrictEqual([cav.count, cav.total_minor, cav.oldest, cav.items.length], [2, 2000, '2026-10-02', 2]);
assert.ok(cav.words.startsWith('Includes A$20.00 of unreconciled items in suspense (2900): 2 items, oldest 2026-10-02.'), cav.words);
assert.ok(/ Tax treatment not determined/.test(cav.words), 'no pack named: the plain word');
const named = (scheme, code) => S.caveatOf(out, String, undefined, { code, scheme }).words;
assert.ok(/GST\/tax treatment not determined/.test(named('GST', '2900')) && /suspense \(2900\)/.test(named('GST', '2900')), 'the pack names the tax');
assert.ok(/VAT\/tax treatment/.test(named('VAT', '2905')) && /suspense \(2905\)/.test(named('VAT', '2905')), 'AE: its own tax name and code');
const ok = [{ code: '4100', role: 'income', parent_code: '4000' }];
assert.strictEqual(S.clearCheck(out, 'MJ/1', -5000, ok, []), null, 'clearing exactly what is left passes');
assert.match(S.clearCheck(out, 'MJ/1', -5001, ok, []), /more than is left/);
assert.match(S.clearCheck(out, 'MJ/1', 100, ok, []), /other way/);
assert.match(S.clearCheck(out, 'MJ/9', -1, ok, []), /no item MJ\/9/);
assert.match(S.clearCheck(done, 'MJ/1', -1, ok, []), /already cleared/);
['bank', 'cash', 'card', 'upi', 'suspense'].forEach((role) => assert.match(S.clearCheck(out, 'MJ/1', -100, [{ code: '1500', role, parent_code: null }], []), /cannot be cleared into/, role));
assert.match(S.clearCheck(out, 'MJ/1', -100, [{ code: '1555', role: null, parent_code: '1500' }], ['1500']), /cannot be cleared into/, 'a ledger under the bank group');
assert.strictEqual(S.parkOf('manual:suspense-clear:MJ/1:x'), 'MJ/1');
assert.strictEqual(S.parkOf('manual:other'), null);
assert.ok(S.isBankLineRef('bank:0123456789abcdef01234567-7') && !S.isBankLineRef('bank:') && !S.isBankLineRef('abc'));
/* year close is lib/ledger.js's ONE block on the suspense NET (SUSPENSE_NOT_NIL, tests/books-year.test.cjs); with every clear linked to its park a nil net cannot hide an open item */
[out, done, rev].forEach((answer) => assert.strictEqual(answer.count === 0, answer.total_minor === 0, 'an item open exactly when the 2900 net is not nil'));
/* a park that already has a clear and is then reversed: the reversal links to the park, the net is what the ledger holds (-2500), still shown, never lost (a reversal is allowed only before any clear: P2 backlog to refuse it) */
const edge = itemsOf([A, clearA, row('MJ/7', '2026-11-14', -7500, { reverses_no: 'MJ/1' })], '2026-11-29');
assert.deepStrictEqual([edge.items.length, edge.total_minor, edge.count], [1, -2500, 1]);
(async () => {
  const chart = [{ account_id: 'u1', code: '2900', role: 'suspense' }, { account_id: 'u2', code: '1500', role: 'bank' }];
  const handle = { query: async (sql, params) => { assert.deepStrictEqual(params[1], ['u1']); return { rows: [{ entry_no: 'MJ/1', posting_date: '2026-10-02', source_ref: null, narration: 'n', reverses_no: null, signed_minor: '7500' }] }; } };
  const got = await S.itemsAsAt(handle, 'e', chart, '2026-11-29', 'AUD');
  assert.deepStrictEqual([got.total_minor, got.balance_minor, got.balanced], [7500, 7500, true]);
  assert.deepStrictEqual(await S.rowsOf({ query: async () => assert.fail('no suspense ledger: no read') }, 'e', [chart[1]], '2026-11-29'), []);
  /* the sign-off caveat through the real reader: a date that is a date reads the ledger; an absent one reads nothing */
  require('../lib/books').settingOf = async () => ({ country: 'AU', currency: 'AUD' });
  const real = { query: async (sql, params) => (/ledger_account/.test(sql) ? { rows: [{ account_id: 'u1', code: '2900', name: 'Suspense', parent_id: null, is_group: false, nature: 'liability', role: 'suspense', currency: 'AUD', active: true }] } : handle.query(sql, params)) };
  const words = await S.caveatAsAt(real, 'e', '2026-11-29', (minor) => 'A$' + (minor / 100).toFixed(2), undefined, 'AUD');
  assert.deepStrictEqual([words.count, words.total_minor, words.items[0].amount_minor], [1, 7500, 7500]);
  assert.ok(words.words.startsWith('Includes A$75.00 of unreconciled items in suspense (2900): 1 item, oldest 2026-10-02.'));
  assert.strictEqual(await S.caveatAsAt(real, 'e', undefined, String), null);
  console.log('books-suspense: ok · ' + checks + ' checks');
})();
