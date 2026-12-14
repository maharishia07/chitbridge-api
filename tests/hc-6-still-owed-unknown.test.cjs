// @guard
/**
 * tests/hc-6-still-owed-unknown.test.cjs — HC-6: a month whose tax cannot be worked out is shown as UNKNOWN on the To do list, never as 0 (the row used to vanish).
 * OWNER     cb-accounting
 * RISK      money (a month owing tax read as "nothing owed")
 * OWNS      the two ends: books-still-owed.gstStillToPay answers null when the tax rules refuse (gstStillOwed and gstPayableAt stubbed), and the To do row then says it could not be worked out
 * CALLED BY CI (offline guard list)
 * CARD      14-accounting/books-health-to-do-outbox
 * FLOW      gstStillOwed throws and gstPayableAt answers { payable_minor: 0, why } → gstStillToPay → null → returnOwedLine → a row with owed_minor null → words say "could not be worked out";
 * FAILS WHEN  an unreadable month answers 0, gives no row, or says "is still to pay" with no figure behind it
 */
'use strict';
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const periods = require('../lib/books-period'), still = require('../lib/books-still-owed'), state = require('../lib/books-period-state'), cash = require('../lib/books-cashflow-return');
const owedLine = require('../lib/books-todo-return-owed');
const shop = { country: 'AE', currency: 'AED' }, pack = { id: 'AE', returns: { id: 'VAT201' } };
const month = { fy: '2026', period: 11, start: '2026-11-01', end: '2026-11-30' };
periods.gstStillOwed = async () => { throw new Error('the close cannot be read'); };
let AT = { payable_minor: 0, heads: null, rcm_minor: null, why: 'The tax set-off could not be worked out.' };
periods.gstPayableAt = async () => AT;
state.registrationHeld = async () => 'regular';
cash.heldQuery = async () => ({});
cash.returnDueFor = () => ({ due_date: '2026-12-28', why: null });
require('../lib/books').curOf = () => 'AED';

(async () => {
  console.log('\n== HC-6 · unknown is unknown, never 0 ==\n');
  const unknown = await still.gstStillToPay({}, 'e1', shop, pack, month, '2026-12-04');
  ok('the tax rules refuse: the still-to-pay is null (unknown), not 0', unknown === null, 'got ' + JSON.stringify(unknown));
  const rows = [];
  const owed = await owedLine.returnOwedLine({}, 'e1', shop, pack, month, '2026-12-04');
  owedLine.addReturnOwed((kind, count, words, action, items) => rows.push({ kind, count, words, action, items }), owed);
  ok('the To do list still has the row (it does not vanish)', rows.length === 1 && rows[0].kind === 'gst_due', JSON.stringify(rows));
  ok('it says it could not be worked out, in the pack tax word, and does not say "is still to pay"', rows[0] && /^VAT for November 2026 could not be worked out/.test(rows[0].words) && !/is still to pay/.test(rows[0].words), JSON.stringify(rows[0]));
  ok('its item carries owed_minor null (unknown), never 0, and the month', rows[0] && rows[0].items[0].owed_minor === null && rows[0].items[0].month === '2026-11', JSON.stringify(rows[0] && rows[0].items));
  ok('it offers no "Close" button over a figure nobody could read', rows[0] && !rows[0].action, JSON.stringify(rows[0] && rows[0].action));
  console.log('\n' + (fail ? '  FAILED ' + fail : '  passed ' + pass) + ' · ' + (pass + fail) + ' checks\n');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
