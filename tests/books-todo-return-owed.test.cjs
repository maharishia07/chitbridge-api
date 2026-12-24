// @guard
/**
 * books-todo-return-owed.test.cjs — CW3-02 (walk 4 Dec): the To do row "tax for <month> is still to pay" runs for every registered country, not India only.
 * Stand-ins replace the three readers (what is owed, the registration answer, the pack's return calendar) so the test pins the ROW: the pack's tax word, the due day the
 * calendar gives, and both ways (registered AE gets it; unregistered gets none; a BAS pack keeps its own rows).
 * CARD      14-accounting/books-health-to-do-outbox
 */
'use strict';
const fs = require('fs');
const path = require('path');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const periods = require('../lib/books-still-owed'),  state = require('../lib/books-period-state'), cash = require('../lib/books-cashflow-return');
const owedLine = require('../lib/books-todo-return-owed');
let STILL = 12500, REG = 'regular', DUE = '2026-12-28';
periods.gstStillToPay = async () => STILL; /* the ONE still-to-pay number (FIG-GST-STILL-OWED); its own arithmetic is tested through it, this row only shows it */
state.registrationHeld = async () => REG;
cash.heldQuery = async () => ({});
cash.returnDueFor = () => ({ due_date: DUE, why: null });
const last = { fy: '2026', period: 11, start: '2026-11-01', end: '2026-11-30' };
const rowOf = (country, pack) => owedLine.returnOwedLine({}, 'e1', { country }, pack, last, '2026-12-04').then((owed) => { const rows = []; owedLine.addReturnOwed((kind, count, words, action, items) => rows.push({ kind, count, words, action, items }), owed); return rows[0] || null; });

(async () => {
  console.log('\n== To do · tax still to pay, every registered country ==\n');
  const ae = await rowOf('AE', { id: 'AE', returns: { id: 'VAT201', short: 'VAT return' } });
  ok('a registered AE shop is told "VAT for November 2026 is still to pay, due by 28 Dec" (the pack tax word, the calendar day)', ae && ae.kind === 'gst_due' && /^VAT for November 2026 is still to pay, due by 28 Dec\./.test(ae.words), JSON.stringify(ae));
  ok('its button says Close VAT and its item carries the due day and the amount', ae && ae.action.label === 'Close VAT' && ae.items[0].due === '2026-12-28' && ae.items[0].owed_minor === 12500, JSON.stringify(ae));
  const inShop = await rowOf('IN', { id: 'IN' });
  ok('an India shop still gets its row, in GST words', inShop && /^GST for November 2026 is still to pay/.test(inShop.words), JSON.stringify(inShop));
  REG = 'unregistered';
  ok('an AE shop that said it is unregistered gets NO row', (await rowOf('AE', { id: 'AE', returns: { id: 'VAT201' } })) === null);
  REG = 'regular'; STILL = 0;
  ok('nothing owed gives no row', (await rowOf('AE', { id: 'AE', returns: { id: 'VAT201' } })) === null);
  STILL = 12500;
  periods.closedUnpaidToday = async () => []; /* basowed-1224: a BAS pack asks the ONE list of closed, unpaid periods (its own test: basowed-1224-closed-unpaid); nothing on it = no row */
  ok('a BAS pack with no closed, unpaid period keeps its own overdue and due-next rows: no second row here', (await rowOf('AU', { id: 'AU', returns: { id: 'BAS' } })) === null);
  periods.closedUnpaidToday = async () => [{ period: '2026-Q1', label: 'FY27 Q1', due_date: '2026-10-28', overdue: true, closed: true, payable_minor: 83000 }];
  const closedRow = await rowOf('AU', { id: 'AU', currency: 'AUD', returns: { id: 'BAS', short: 'BAS' } });
  ok('the other way: a BAS period closed but not paid IS a row, with the amount the list carries (a close is not a payment)', closedRow && closedRow.kind === 'gst_due' && closedRow.items[0].owed_minor === 83000 && closedRow.action.label === 'Record payment', JSON.stringify(closedRow));
  DUE = null;
  const noDay = await rowOf('AE', { id: 'AE', returns: { id: 'VAT201' } });
  ok('no due day known (AE with no stagger held): the row is still there, never a guessed day', noDay && !/due by/.test(noDay.words) && noDay.items[0].due === null, JSON.stringify(noDay));
  const realStill = periods.gstStillToPay;
  periods.gstStillToPay = async () => { throw new Error('database unavailable'); };
  let failed = null;
  try { await rowOf('AE', { id: 'AE', returns: { id: 'VAT201' } }); } catch (err) { failed = err; }
  periods.gstStillToPay = realStill;
  ok('fail closed: when the still-to-pay number cannot be read the row throws, it never shows a made-up zero or half-made row', !!failed && /unavailable/.test(failed.message));
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-todo-return-owed.js'), 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\*|\/\/)/.test(l)).join('\n');
  ok('guard: the row names no country and takes its due day from the pack calendar (returnDueFor), never a typed one', !/['"](IN|AE|AU)['"]/.test(src) && /returnDueFor/.test(src));
  ok('guard (FIG-GST-STILL-OWED fold): the row does no tax arithmetic of its own - no sum, difference or gstPayableAt here, it asks books-period gstStillToPay', !/sumMinor|diffMinor|gstPayableAt|gst_payment/.test(src) && /gstStillToPay/.test(src));
  /* the dated tax basis (#1720): the still-to-pay of a month reads the basis through the SAME door as the close and the cash position (books-return-tax-basis pendingFor), never a tax reader of its own */
  const periodText = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-period.js'), 'utf8'), stillText = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-still-owed.js'), 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\*|\/\/)/.test(l)).join('\n');
  const readsBasis = (name) => { const at = periodText.indexOf('async function ' + name); return at >= 0 && periodText.slice(at, periodText.indexOf('\nasync function ', at + 20)).includes('pendingFor('); };
  ok('basis: the fallback of gstStillToPay asks gstPayableAt and the close (closeFigures) asks pendingFor too, so cash and accrual shops agree on both paths; no gstBalances or netOf in the still-owed file', readsBasis('gstPayableAt') && readsBasis('closeFigures') && /gstPayableAt/.test(stillText) && !/gstBalances|netOf|pendingFor/.test(stillText));
  /* ACC-515: the fallback reads the balance ONLY through gstPayableAt (the cash basis's unattributed GST comes off via pendingFor, as in the close), never a Store ledger read, and names a refusal in the log */
  ok('ACC-515: the fallback asks gstPayableAt, reads no ledger balance of its own, and logs the refusal words (at.why)', /periods\.gstPayableAt\(/.test(stillText) && !/Store\.(balances|balancesAt|ledger)/.test(stillText) && /at\.why/.test(stillText));
  console.log('\n' + (fail ? '  FAILED ' + fail : '  passed ' + pass) + ' · ' + (pass + fail) + ' checks\n');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
