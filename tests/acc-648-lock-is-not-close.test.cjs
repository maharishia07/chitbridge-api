/**
 * acc-648-lock-is-not-close.test.cjs — ACC-648: a month locked by hand is not a closed return. The late return must stay on To do, Home and the firm's list until the tax period or the year is closed.
 * HAND      Australia, monthly BAS, books from 1 Jul 2026, today 10 Sep 2026. July ends 31 Jul and is due 21 Aug: 20 days late. August is due 21 Sep: not late yet.
 *           July locked by hand (soft or hard), not closed: "July late, 20 days", for the owner and for the firm. Closed by its tax close: gone. Closed with the year: gone.
 *           India and the Emirates record no lodgement and are not asked (lib/return-overdue asksReturns): nothing late before and after.
 * CARD      14-accounting/gst-returns
 * UNIT      lib/return-overdue.js
 * MIN unit-per-rule
 */
// @guard
'use strict';
const assert = require('assert');
const R = require('../lib/return-overdue');
const P = require('../lib/books-practice');
const B = require('../lib/books');

const AU = { country: 'AU', fy_start_month: 7, functional_currency: 'AUD', enabled: true };
const pack = B.packOf(AU);
const TODAY = '2026-09-10';
const ends = ['2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31', '2026-11-30', '2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31', '2027-06-30'];
const months = (july) => ends.map((end, at) => Object.assign({ fiscal_year: '2026-27', period: at + 1, end_date: end, status: 'open', reason: null }, at === 0 ? july : {}));
const facts = { start: '2026-07-01', registration: 'regular', held: { frequency: 'monthly' } };
const late = (list) => list.map((item) => item.period + ':' + item.days_late).join(',');
const owner = (rows) => late(R.returnsOwed(pack, TODAY, Object.assign({ rows }, facts)).overdue);
const firm = (rows) => { const one = P.oldestOverdueOf(pack, TODAY, rows, facts); return one ? late([one]) : ''; };

let checks = 0;
const both = (rows, expected, why) => { checks++; assert.deepStrictEqual({ owner: owner(rows), firm: firm(rows) }, { owner: expected, firm: expected }, why); };

both(months({}), '2026-07:20', 'open: July is late');
both(months({ status: 'soft_locked', reason: 'Locked by hand' }), '2026-07:20', 'soft locked by hand, not closed: still late');
both(months({ status: 'soft_locked' }), '2026-07:20', 'locked with no reason said: still late');
both(months({ status: 'hard_locked', reason: 'Audit done' }), '2026-07:20', 'hard locked by hand, not closed: still late');
both(months({ status: 'soft_locked', reason: 'Tax period closed — July 2026' }), '', 'closed by its tax close: gone');
both(months({ status: 'hard_locked', reason: 'Year close 2026-27' }), '', 'closed with the year: gone');

/* a quarter (Jul-Sep, due 28 Oct; today 10 Nov 2026 = 13 days late): one month locked by the tax close and two by hand is not closed; all three by the tax close is */
const quarter = (reasons) => ends.map((end, at) => ({ fiscal_year: '2026-27', period: at + 1, end_date: end, status: at < 3 ? 'soft_locked' : 'open', reason: at < 3 ? reasons[at] : null }));
const quarterLate = (rows) => R.returnsOwed(pack, '2026-11-10', Object.assign({ rows }, facts, { held: {} })).overdue.map((item) => item.period + ':' + item.days_late).join(',');
const TAX = 'Tax period closed — FY27 Q1';
checks += 2;
assert.strictEqual(quarterLate(quarter([TAX, 'Locked by hand', 'Locked by hand'])), '2026-Q1:13', 'a mixed quarter stays late');
assert.strictEqual(quarterLate(quarter([TAX, TAX, TAX])), '', 'the whole quarter closed by its tax close: gone');

for (const [country, currency] of [['IN', 'INR'], ['AE', 'AED']]) {
  const other = B.packOf({ country, functional_currency: currency, fy_start_month: 4, enabled: true });
  for (const july of [{}, { status: 'soft_locked', reason: 'Locked by hand' }]) {
    checks++;
    assert.deepStrictEqual(R.returnsOwed(other, TODAY, Object.assign({ rows: months(july) }, facts)).overdue, [], country + ': no return is asked, locked or not');
  }
}
console.log('acc-648: ' + checks + ' checks passed');
