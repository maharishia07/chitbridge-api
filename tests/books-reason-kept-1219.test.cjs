// @guard
/**
 * books-reason-kept-1219.test.cjs — ACC-210b: a reason typed on a reversal or a ledger move is never cut at 300 characters; over the one length (500) the door refuses in words, before anything is written.
 * UNIT      lib/books.js (originalToReverse, reversalHead via reverseEntry) · lib/books-reclass.js (reclass) · both through lib/books-reason.js keep
 * CARD      14-accounting/README
 * HAND CASE (AU shop, made-up figures): two manual journals, each Dr 1,000.00 against the bank ledger.
 *           A reversal with a 500-character reason: accepted, the mirror entry's narration holds all 500 (before the fix it held 300).
 *           A reversal with a 501-character reason: refused in words that name 501 and 500; no mirror entry written.
 *           A ledger move with a 501-character reason: refused in the same words; with 500: accepted.
 * It goes red when: either door cuts a reason again · either accepts 501 · a refusal leaves the entry written.
 */
'use strict';
process.env.NODE_ENV = 'test';
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = 'bbbbbbbb-2101-4111-8111-191219121912';
(async () => {
  if (!H.enginesSrc().dir) { console.log('SKIP: ' + H.enginesSrc().why); process.exitCode = 1; return; }
  const X = H.load();
  const CLOCK = require('../lib/shop-clock');
  const R = require('../lib/books-reclass');
  X.T.identities.push({ identity_id: SHOP, gstn: '12345679016', display_name: 'Reason Grocer', country: 'AU', policy_flags: { gst_registration: 'regular' } });
  CLOCK.set('2026-11-06T02:00:00Z');
  await X.store.saveSetting(X.db, SHOP, { enabled: false, country: 'AU', fy_start_month: 7, functional_currency: 'AUD' });
  await X.B.enable(null, SHOP, { by: SHOP });
  await X.store.lowerStart(X.db, SHOP, '2026-07-02T00:00:00Z');
  const chart = () => X.T.accounts.filter((a) => a.entity_id === SHOP);
  const assets = chart().find((a) => a.is_group && /non-current assets/i.test(a.name)), expenses = chart().find((a) => a.is_group && a.nature === 'expense');
  const bank = chart().find((a) => a.role === 'bank') || chart().find((a) => a.role === 'cash');
  const mystery = await X.B.addAccount(null, SHOP, { name: 'Imported Mystery', parent_id: assets.account_id, by: SHOP });
  const journal = (n) => X.B.postEntry(X.db, SHOP, { type: 'manual', owner: true, date: '2026-11-05', currency: 'AUD', narration: 'mystery ' + n, source_ref: 'k:' + n, lines: [{ account_id: mystery.account_id, dr_minor: 100000 }, { account_id: bank.account_id, cr_minor: 100000 }], by: SHOP });
  const first = await journal(1), second = await journal(2);
  const reason = (n) => 'r'.repeat(n);
  const attempt = async (fn) => { try { return { done: await fn() }; } catch (e) { return { error: e }; } };
  const reverse = (entry, text) => attempt(() => X.B.reverseEntry(X.db, SHOP, entry.entry_id, { reason: text, by: SHOP, owner: true }));
  const bad = await reverse(first, reason(501));
  ok('a 501-character reason on a reversal is refused', !!bad.error, JSON.stringify(bad.done));
  ok('the words name both numbers (501 and 500)', !!bad.error && /501/.test(bad.error.message) && /500/.test(bad.error.message), bad.error && bad.error.message);
  ok('nothing was written: no mirror entry exists after the refusal', !X.T.entries.some((e) => e.entity_id === SHOP && e.reverses_entry_id));
  const good = await reverse(first, reason(500));
  ok('a 500-character reason is accepted', !!good.done && good.done.ok === true, good.error && good.error.message);
  const mirror = X.T.entries.find((e) => e.entity_id === SHOP && e.reverses_entry_id);
  ok('the mirror entry keeps all 500 characters (not 300)', !!mirror && (mirror.narration.match(/r/g) || []).length >= 500, mirror && String(mirror.narration.length));
  const blank = await reverse(second, '   ');
  ok('a blank reason is still refused', !!blank.error && /needs a reason/.test(blank.error.message));
  process.env.CB_RECLASS = 'on';
  const move = (why) => attempt(() => R.reclass(X.db, SHOP, { account_id: mystery.account_id, to_group_id: expenses.account_id, why, statement_change: true, by: SHOP }));
  const longMove = await move(reason(501));
  ok('a 501-character reason on a ledger move is refused with both numbers', !!longMove.error && /501/.test(longMove.error.message) && /500/.test(longMove.error.message), longMove.error && longMove.error.message);
  const blankMove = await move(' ');
  ok('a blank reason on a ledger move is still refused', !!blankMove.error && /why/i.test(blankMove.error.message));
  const okMove = await move(reason(500));
  ok('a 500-character reason on a ledger move is accepted', !!okMove.done && okMove.done.ok === true, okMove.error && okMove.error.message);
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
