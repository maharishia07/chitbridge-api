// @guard
/**
 * books-actions-totals-1213.test.cjs — 13 Dec 2026 (STEERING §3 r14): the maker-checker queue answers the total of its WHOLE queue per currency (`totals`), so the web's reachWords
 * (books-actions-view.js) only formats it. Offline: a recording handle stands in for Postgres, so the SQL's own arithmetic is NOT run here (said in the PR; the SIT hand run reads it).
 * Pinned: the queue's own reader asks for totals and the To-do / Home readers do not; the totals come from the SAME filter as the count and the page (one `base`), grouped by currency,
 * never summed across currencies; an action with no total is left out in SQL; Numbers in minor units; an empty queue is [].
 * Hand check: a queue of 3: A$1,500.00 + A$250.50 and one INR 99,900.00 -> [{ AUD 175050 }, { INR 9990000 }] (the screen summed the same rows by currency: 150000 + 25050 = 175050).
 * CI or a SIT box runs it; never the laptop.
 */
'use strict';
const path = require('path');
const Queue = require(path.join(__dirname, '..', 'lib', 'books-action-queue'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const STORE = '11111111-1111-4111-8111-111111111111';
const seen = [];
const handle = { query: async (text, params) => {
  seen.push({ text, params });
  if (/count\(\*\)/.test(text)) return { rows: [{ n: 3 }] };
  if (/GROUP BY p\.currency/.test(text)) return { rows: [{ currency: 'AUD', total_minor: '175050' }, { currency: 'INR', total_minor: '9990000' }] };
  return { rows: [] };
} };
(async () => {
  const asked = Queue.queueAsked({ state: 'all' }, { owner: true, identity_id: STORE });
  const withTotals = await Queue.queuePage(handle, STORE, asked, { totals: true });
  ok('hand: one total per currency, minor-unit Numbers: AUD 175050 (150000 + 25050) and INR 9990000', JSON.stringify(withTotals.totals) === JSON.stringify([{ currency: 'AUD', total_minor: 175050 }, { currency: 'INR', total_minor: 9990000 }]), JSON.stringify(withTotals.totals));
  const countSql = seen.find((q) => /count\(\*\)/.test(q.text)), totalSql = seen.find((q) => /GROUP BY p\.currency/.test(q.text));
  const baseOf = (text) => text.slice(text.indexOf('FROM books_action_step p'));
  ok('the totals read has the count read\'s own filter (one base) and the same parameters', !!totalSql && baseOf(totalSql.text).startsWith(baseOf(countSql.text)) && JSON.stringify(totalSql.params) === JSON.stringify(countSql.params), totalSql && totalSql.text);
  ok('grouped by currency, an action with no total or currency left out, ordered', /SUM\(p\.total_minor\)/.test(totalSql.text) && /p\.total_minor IS NOT NULL/.test(totalSql.text) && /ORDER BY p\.currency/.test(totalSql.text));
  ok('count and page unchanged beside the totals', withTotals.total === 3 && withTotals.page === 1 && Array.isArray(withTotals.actions));
  seen.length = 0;
  const without = await Queue.queuePage(handle, STORE, asked);
  ok('To-do and Home readers (no totals asked) pay no extra read and carry no totals key', !('totals' in without) && !seen.some((q) => /GROUP BY/.test(q.text)));
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'lib', 'books-action.js'), 'utf8');
  ok('listActions (the queue\'s own reader) is the one that asks for totals', /queuePage\(handle, store, asked, \{ totals: true \}\)/.test(src));
  const empty = { query: async (text) => (/count\(\*\)/.test(text) ? { rows: [{ n: 0 }] } : { rows: [] }) };
  const none = (await Queue.queuePage(empty, STORE, asked, { totals: true })).totals;
  ok('an empty queue answers totals [] (not missing, not a zero)', Array.isArray(none) && none.length === 0, JSON.stringify(none));
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exitCode = 1; });
