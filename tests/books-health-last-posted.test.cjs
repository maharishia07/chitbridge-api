// @guard
/**
 * books-health-last-posted.test.cjs — ACC-107: GET /api/books/health says the latest posting day of the shop's journal, and the closed answer shape keeps it.
 * UNIT      lib/books-store-start.js lastPostedDay · routes/books.js GET /health
 * CARD      14-accounting/README
 * HAND CASE (AU shop): nothing posted → null · an expense of 5 Oct, then one of 3 Oct typed later → 2026-10-05 (the latest POSTING day, not the last typed).
 * It goes red when: the key is missing · the output allow-list drops it · it answers the last typed entry's day · the read forgets the shop.
 */
'use strict';
process.env.OUTPUT_ALLOWLIST = 'enforce';
require('../lib/country-setup-missing').requireAnswers = async () => null; /* this in-memory shop is not about the switch-on rule */
const { rig, counter, SHOP } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();
const { lastPostedDay } = require('../lib/books-store-start');
const AU = { country: 'AU', currency_code: 'AUD', gstn: '12345679016', timezone: 'Australia/Sydney', policy_flags: { gst_registration: 'regular' } };

(async () => {
  console.log('\n══ ACC-107 · the last posted day on the books health answer ══\n');
  const asked = [];
  const answering = (day) => ({ query: async (sql, values) => { asked.push({ sql, values }); return { rows: [{ day }] }; } });
  eq('the read: a Postgres date (a Date at local midnight) comes back as its own day', await lastPostedDay(answering(new Date(2026, 9, 5)), SHOP), '2026-10-05');
  eq('the read: nothing posted is null', await lastPostedDay(answering(null), SHOP), null);
  ok('the read names the shop and takes the latest posting_date', /max\(posting_date\)/.test(asked[0].sql) && /entity_id = \$1/.test(asked[0].sql) && asked[0].values[0] === SHOP, JSON.stringify(asked[0]));

  const R = await rig(AU);
  if (!R) { process.exitCode = 1; return; }
  const health = async () => (await R.q('GET', '/health')).body;
  const empty = await health();
  ok('nothing posted: the key is there and null', 'last_posted_day' in empty && empty.last_posted_day === null, JSON.stringify(empty));
  for (const [date, ref] of [['2026-10-05', 'h-1'], ['2026-10-03', 'h-2']]) {
    const posted = await R.q('POST', '/events', { kind: 'expense', class: '6030', amount: 10, paid_from: 'bank', date, client_ref: ref });
    ok('an expense of ' + date + ' posts', posted.status === 200 && !!posted.body.entry_id, JSON.stringify(posted.body));
  }
  eq('5 Oct, then 3 Oct typed after it: the latest posting day is 5 Oct', (await health()).last_posted_day, '2026-10-05');
  R.close();
  done();
})().catch((e) => { console.error(e); process.exitCode = 1; });
