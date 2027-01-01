'use strict';
// CALLED BY lib/books-period-end-route.js · tests/period-end-read.test.cjs
// @stage-note [BOOKS · PERIOD] the Period end page's months, states and steps, put into words from facts already read
// CARD  14-accounting/README
/**
 * lib/books-period-end.js - one month per line: entries, bank, to clear up, the return, the lock and the open steps in order. PURE: facts in, the answer out.
 * OWNS      view (the answer) · bankOf · taxOf · closedWithout (was a statement there when the month was locked) · stepsOf
 * FLOW      lib/books-period-end-route reads each fact from its owner ──▶ view ──▶ GET /period-end
 * ⭐ RULE. This file decides no accounting fact: the lock and may-lock words are periodAdvice's, "late" is return-overdue's isOverdue, "closed" is the return's own closed test.
 *   A fact that could not be read is null and the month says so; it is never counted as done (the owner, 26 Dec 2026). A month without a bank statement may be locked; the line keeps saying so.
 * OWNER     cb-accounting
 * RISK      money (a read)
 */
const { isLockedStatus } = require('./books-month-advice');
const Overdue = require('./return-overdue');
const Files = require('./bank-statement-file');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const labelOf = (iso) => MONTHS[Number(iso.slice(5, 7)) - 1] + ' ' + iso.slice(2, 4);
/** '2027-01-02' → '02 Jan 27' */
const sayDay = (iso) => iso.slice(8, 10) + ' ' + labelOf(iso);
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

/** the statement accounts in use in this month, each with the one answer of bank-statement-file.monthState (an account with entries is in use, whatever else is known of it) */
function accountsIn(banks, month, today) {
  const entered = banks.entries.get(month.key) || new Set(),
    known = new Map((banks.accounts || []).map((item) => [item.account_id, item]));
  const ids = new Set([...known.keys(), ...entered]);
  return Array.from(ids, (id) => {
    const account = Object.assign({}, known.get(id), {
      entries: entered.has(id),
      spans: banks.files.filter((file) => file.account_id === id).map((file) => [file.from, file.to]),
      signed_to: banks.signedTo.get(id) || null,
      signed_spans: (banks.signedSpans && banks.signedSpans.get(id)) || []
    });
    const state = Files.monthState(account, month.key, today || month.to);
    const { covered } = require('./books-todo-bank-lines'); /* a statement kept after the sign-off of its days leaves the month not signed */
    if (state.signed && banks.files.some((file) => file.account_id === id && Files.touches(file.from, file.to, month.key) && covered(account.signed_spans, file.from, file.to) && !covered(account.signed_spans, file.from, file.to, file.added_at))) state.signed = false;
    return Object.assign({ id, entries: account.entries }, state);
  }).filter((item) => item.in_use);
}
const accountsOf = (banks, month) => accountsIn(banks, month).map((item) => item.id);
const covers = (file, from, to) => file.from <= to && file.to >= from;
const signed = (banks, account, to) => !!banks.signedTo.get(account) && banks.signedTo.get(account) >= to;

/** signed to a day inside the month: that day, the earliest over the accounts short of the month end; '' where one of them has no sign-off reaching into the month */
function signedShort(banks, month, used) {
  const days = used.filter((item) => !item.signed).map((item) => banks.signedTo.get(item.id) || '');
  return days.every((day) => day >= month.from) ? days.sort()[0] : '';
}

/** every account's month is signed: checked, unless a month before it is not (the run is broken), which the thing to do then names */
function signedCell(banks, used) {
  const first = used.filter((item) => item.earlier).sort((a, b) => a.earlier.localeCompare(b.earlier))[0];
  if (!first) return { state: 'checked', words: 'signed off' };
  const filed = banks.files.some((file) => file.account_id === first.id && Files.touches(file.from, file.to, first.earlier));
  return { state: 'unchecked', words: 'signed off, an earlier month is not', earlier: { month: first.earlier, filed } };
}

/** where part of a month is signed: the first kept statement of it that is not ('02 to 04 Sep 26'), '' when nothing of the month is signed or no kept statement is left */
function unsignedStatement(banks, month, used) {
  const { covered } = require('./books-todo-bank-lines');
  for (const item of used.filter((one) => !one.signed)) {
    const spans = (banks.signedSpans && banks.signedSpans.get(item.id)) || [];
    if (!spans.some((span) => covers(span, month.from, month.to))) continue;
    const file = banks.files.filter((one) => one.account_id === item.id && covers(one, month.from, month.to) && !covered(spans, one.from, one.to, one.added_at)).sort((a, b) => a.from.localeCompare(b.from))[0];
    if (file) return (file.from.slice(0, 7) === file.to.slice(0, 7) ? file.from.slice(8, 10) : sayDay(file.from)) + ' to ' + sayDay(file.to);
  }
  return '';
}

/** the bank cell: none · no_statement · unchecked · checked; null when the bank could not be read. A month still running is short of a statement only where it has entries */
function bankOf(banks, month, today) {
  if (!banks) return null;
  const used = accountsIn(banks, month, today);
  const short = used.filter((item) => item.missing || (!item.over && item.entries && !item.statement && !item.signed));
  if (short.length) return { state: 'no_statement', words: used.some((item) => item.entries) ? 'no statement' : 'no statement, no entries in the books' };
  if (!used.some((item) => item.entries || item.statement || item.signed)) return { state: 'none', words: 'no bank entries' };
  if (used.every((item) => item.signed)) return signedCell(banks, used);
  const upTo = signedShort(banks, month, used);
  const named = upTo ? '' : unsignedStatement(banks, month, used);
  if (named) return { state: 'unchecked', words: named + ' not signed off', named: true };
  return { state: 'unchecked', words: upTo ? 'signed off to ' + sayDay(upTo) : 'not signed off' }; /* never green for days nobody has seen */
}

/** for a locked month: was it locked with no statement, and was one added since. Both are read from when each file was added, so the note stays for good */
function closedWithout(banks, month, lockedAt) {
  const none = { closed_without_statement: null, statement_added_after: null };
  if (!banks || !lockedAt) return none;
  const over = (account) => banks.files.filter((file) => file.account_id === account && covers(file, month.from, month.to));
  const used = accountsOf(banks, month);
  const without = used.filter((account) => !over(account).some((file) => file.added_at <= lockedAt));
  const missed = without.filter((account) => !signed(banks, account, month.to));
  const late = [].concat(...used.map((account) => over(account).filter((file) => file.added_at > lockedAt)));
  const first = late.filter((file) => without.includes(file.account_id)).sort((a, b) => (a.added_at < b.added_at ? -1 : 1))[0];
  return { closed_without_statement: missed.length || first ? { at: lockedAt } : null, statement_added_after: first ? first.added_day : null };
}

/** closed · late (return-overdue's own test) · not_due while its period runs · open */
function returnState(item, today, start) {
  if (item.closed) return 'closed';
  if (Overdue.isOverdue(item, false, today, start)) return 'late';
  return item.end >= today ? 'not_due' : 'open';
}
function returnWords(state, dueDay) {
  if (state === 'closed') return 'closed';
  if (state === 'late') return 'late, was due ' + sayDay(dueDay);
  return dueDay ? 'due ' + sayDay(dueDay) : 'open';
}

/** the return cell of one month: returns = null (not read for this pack) | { owes: false } | { owes: true, short, periods, start } */
function taxOf(returns, month, today) {
  if (!returns) return null;
  const item = returns.owes ? returns.periods.find((period) => period.start <= month.from && period.end >= month.to) : null;
  if (!item || Overdue.beforeBooks(item, returns.start)) return { state: 'none', due: null, words: 'no return', submitted: null };
  const state = returnState(item, today, returns.start),
    dueDay = item.due || null;
  const out = { state, due: dueDay, words: returnWords(state, dueDay), submitted: null };
  if (item.start.slice(0, 7) !== item.end.slice(0, 7)) out.span = { from: item.start, to: item.end, label: labelOf(item.start) + ' to ' + labelOf(item.end) };
  return out;
}

const step = (key, done, title, detail, label, view, month) => ({ key, done, title, detail, action: done ? null : { label, view, params: { month } }, blocked_why: null });

/** the BAS page is where a 0% sale is given its tax kind (ACC-430); a shop with no return here keeps the Day book */
const clearView = (month) => (month.tax && month.tax.state !== 'none' ? 'gstclose' : 'daybook');
function clearStep(month) {
  const clear = month.clear_up;
  if (!clear) return step('clear_up', false, 'Check what is to be cleared up in ' + month.label, 'Not known just now', 'Open', clearView(month), month.key);
  return step('clear_up', clear.count === 0, clear.count ? 'Clear up ' + clear.words : 'Nothing to clear up', clear.count ? 'Say which tax applies, or post what is waiting' : 'Every sale names its tax and nothing is waiting', 'Answer', clearView(month), month.key);
}
function bankStep(month) {
  const state = month.bank ? month.bank.state : null;
  if (state === 'checked') return step('bank', true, 'Bank statement signed off', 'The bank balance in the books is checked', 'Open', 'bank', month.key);
  if (state === 'none') return step('bank', true, 'No bank entry in ' + month.label, 'No statement is needed', 'Open', 'bank', month.key);
  return openBankStep(month, state);
}
/** the bank step still to be done: an earlier month first, then the sign-off, then the statement itself */
function openBankStep(month, state) {
  const earlier = month.bank && month.bank.earlier;
  if (earlier) return step('bank', false, (earlier.filed ? 'Sign off' : 'Add') + ' the bank statement for ' + labelOf(earlier.month), month.label + ' is signed off, an earlier month is not', earlier.filed ? 'Sign off' : 'Add', 'bank', earlier.month);
  if (state === 'unchecked') return step('bank', false, 'Sign off the bank statement for ' + month.label, month.bank.named ? month.bank.words : 'The statement is there', 'Sign off', 'bank', month.key);
  const detail = state ? 'The bank balance is then checked' : 'Not known just now';
  return step('bank', false, 'Add the bank statement for ' + month.label, detail, 'Add', 'bank', month.key);
}
/** a quarter's return is a step of its last month only */
const endsReturn = (cell, key) => !cell.span || cell.span.to.slice(0, 7) === key;
function returnDetail(cell) {
  if (cell.state === 'closed') return 'Closed';
  if (cell.state === 'late') return 'It was due ' + sayDay(cell.due);
  return cell.due ? 'It is due ' + sayDay(cell.due) : 'No due day is known';
}
function taxStep(month, short) {
  const cell = month.tax;
  if (!cell || cell.state === 'none' || !endsReturn(cell, month.key)) return null;
  const span = cell.span ? cell.span.label : month.label;
  return step('tax', cell.state === 'closed', 'Check and close the ' + short + ' for ' + span, returnDetail(cell), 'Open ' + short, 'gstclose', month.key);
}
function lockStep(month) {
  const locked = month.lock.state === 'locked';
  const detail = month.bank && month.bank.state === 'no_statement' ? 'No bank statement was added for this month' : locked ? 'Locked' : 'Nothing more can be posted into a locked month';
  return step('lock', locked, locked ? month.label + ' is locked' : 'Lock ' + month.label, detail, 'Lock', 'lock', month.key);
}
const YEAR_STEPS = [['closing_stock', 'Count the closing stock', 'closingstock'], ['assets', 'Check the assets and their wear', 'assets'], ['accruals', 'Enter what is owed for the year', 'accruals'], ['year_end', 'Close the year', 'yearclose']];

/** why the Lock button waits: the lock door's own words first, else the steps before it that are still open (the bank step never holds it) */
function lockWaits(month, steps) {
  if (month.lock.may === false && month.lock.why) return month.lock.why;
  const open = steps.map((item, at) => ({ item, at: at + 1 })).filter(({ item }) => !item.done && (item.key === 'clear_up' || item.key === 'tax')).map(({ at }) => at);
  return open.length ? 'After step' + (open.length > 1 ? 's ' : ' ') + open.join(' and ') : null;
}
/** a return cannot be lodged once its month is locked, so the lock says so before the press */
function lockWords(month, steps, short) {
  const waits = lockWaits(month, steps);
  const unlodged = steps.some((item) => item.key === 'tax' && !item.done);
  return unlodged && !(month.lock.may === false) ? 'Lodge the ' + short + ' first; a locked month cannot be lodged' : waits;
}
/** the periods locked before their return was lodged, oldest first: an earlier year's, then this year's */
const stuckOf = (returns) => ((returns && returns.earlier) || []).concat(((returns && returns.periods) || []).filter((period) => period.locked_unlodged));
/** '2026-07' → 'July 2026' */
const longMonth = (iso) => require('./books-lock-note').monthName(iso) + ' ' + iso.slice(0, 4);
/** an earlier period locked before its return was lodged: the close door refuses every later one, so this step opens that month again instead.
 * Months open again newest first, so while later ones are locked the newest is the one to open */
function reopenFirst(tax, month, { stuck, short, lastLocked }) {
  const first = stuck.find((period) => period.end < month.from);
  if (!tax || tax.done || !first) return;
  const name = longMonth(first.end),
    held = first.end.slice(0, 7),
    open = lastLocked > held ? lastLocked : held,
    way = open === held ? 'Open it again to lodge it.' : 'Open ' + longMonth(open + '-01') + ' first, then each month back to ' + name + ', to lodge it.';
  tax.blocked_why = name + ' was locked before its ' + short + ' was lodged. ' + way;
  tax.action = { label: 'Open ' + longMonth(open + '-01') + ' again', view: 'lock', params: { month: open } };
}

/** the steps of one month, in order; `done` stays on each until the states are set */
function stepsOf(month, ctx) {
  const steps = [clearStep(month), bankStep(month), taxStep(month, ctx.short), lockStep(month)].filter(Boolean);
  const lock = steps[steps.length - 1];
  if (!lock.done) lock.blocked_why = lockWords(month, steps.slice(0, -1), ctx.short);
  const tax = steps.find((item) => item.key === 'tax');
  reopenFirst(tax, month, ctx);
  if (month.yearEnd) for (const [key, title, view] of YEAR_STEPS) steps.push(step(key, ctx.yearClosed === true, title, ctx.yearClosed === null ? 'Whether the year is closed is not known just now' : 'At the end of the year', 'Open', view, month.key));
  return steps;
}
/** done · now (the first one open) · later */
function staged(steps) {
  const first = steps.findIndex((item) => !item.done);
  return steps.map(({ done, ...rest }, at) => Object.assign({ state: done ? 'done' : at === first ? 'now' : 'later' }, rest));
}

/** the last time the trail says this month was locked */
const lastLock = (row) => (row.lock_trail || []).filter((item) => item.action === 'locked').pop() || {};
const mayOf = (row) => row.lock || {};

/** the lock record of a month row: who and when from the lock trail (lockTrailOf), else the row */
function lockOf(row) {
  const answer = { state: 'open', at: null, by: null, may: !!mayOf(row).may, why: mayOf(row).why || '' };
  if (!isLockedStatus(row.status)) return answer;
  const last = lastLock(row),
    lockedAt = last.at || row.locked_at;
  return Object.assign(answer, { state: 'locked', at: lockedAt ? new Date(lockedAt).toISOString() : null, by: last.by_name || null });
}

/** what is still to clear up in a month; null when either read failed */
function clearUpOf(facts, key) {
  if (!facts.kindless || !facts.waiting) return null;
  const kindless = facts.kindless.get(key) || 0,
    waiting = facts.waiting.get(key) || 0;
  const words = [kindless ? plural(kindless, 'sale', 'sales') + ' without tax kind' : '', waiting ? plural(waiting, 'waiting entry', 'waiting entries') : ''].filter(Boolean).join(', ');
  return { count: kindless + waiting, words };
}

/** one month's facts put together, before its state is known */
function monthOf(row, facts) {
  const key = row.start_date.slice(0, 7);
  const month = { key, from: row.start_date, to: row.end_date, label: labelOf(row.start_date), yearEnd: Number(row.period) === 12 };
  month.entries = Number(row.entries) || 0;
  month.bank = bankOf(facts.banks, month, facts.today);
  month.clear_up = clearUpOf(facts, key);
  month.tax = taxOf(facts.tax, month, facts.today);
  month.lock = lockOf(row);
  Object.assign(month.lock, month.lock.state === 'locked' ? closedWithout(facts.banks, month, month.lock.at) : { closed_without_statement: null, statement_added_after: null });
  if (month.lock.closed_without_statement) month.lock.closed_without_statement.by = month.lock.by;
  return month;
}

/** a month is done when it is locked, its own return is not left open, and (the last month of a year) the year is closed */
function isDone(month, yearClosed) {
  const cell = month.tax || {};
  const returnOpen = (cell.state === 'late' || cell.state === 'open') && endsReturn(cell, month.key);
  return month.lock.state === 'locked' && !returnOpen && (!month.yearEnd || yearClosed === true);
}
/** done · running (not over yet) · waiting (the first one over) · later */
function stateOf(month, facts, waitingFor) {
  if (isDone(month, facts.yearClosed)) return 'done';
  if (month.to >= facts.today) return 'running';
  return waitingFor ? 'later' : 'waiting';
}
function nextWords(state, steps, waitingFor) {
  if (state === 'done') return 'Done';
  if (state === 'running') return 'still runs';
  return state === 'later' ? 'after ' + waitingFor : plural(steps.filter((item) => item.state !== 'done').length, 'step', 'steps');
}
/** the note a month keeps for good when it was locked without a bank statement */
function noteOf(lock) {
  const without = lock.closed_without_statement;
  return without ? { words: 'Closed without a bank statement, ' + sayDay(without.at.slice(0, 10)), by: without.by, at: without.at } : null;
}

/** the state, next words, note and steps of each month in date order */
function lines(months, facts) {
  const ctx = { short: (facts.tax && facts.tax.short) || 'return', yearClosed: facts.yearClosed, lastLocked: (facts.tax && facts.tax.lastLocked) || months.filter((month) => month.lock.state === 'locked').map((month) => month.key).sort().pop() || '', stuck: stuckOf(facts.tax) };
  let waitingFor = null;
  return months.map((month) => {
    const state = stateOf(month, facts, waitingFor);
    const steps = state === 'done' || state === 'running' ? [] : staged(stepsOf(month, ctx));
    const next = nextWords(state, steps, waitingFor);
    if (state === 'waiting') waitingFor = month.label;
    return { month: month.key, label: month.label, from: month.from, to: month.to, state, entries: month.entries, bank: month.bank && { state: month.bank.state, words: month.bank.words }, clear_up: month.clear_up, tax: month.tax, lock: month.lock, next, steps, note: noteOf(month.lock) };
  });
}

/** "3 months done · 2 months are waiting · December 2026 still runs" */
function summaryOf(months) {
  const count = (state) => months.filter((month) => month.state === state).length;
  const done = count('done'),
    open = count('waiting') + count('later'),
    running = months.find((month) => month.state === 'running');
  const waiting = open ? plural(open, 'month is', 'months are') + ' waiting' : '';
  const stillRuns = running ? require('./books-lock-note').monthName(running.from) + ' ' + running.from.slice(0, 4) + ' still runs' : '';
  return [done ? plural(done, 'month', 'months') + ' done' : '', waiting, stillRuns].filter(Boolean).join(' · ');
}

/** the months of the year asked that have begun and belong to the books */
const monthsOfYear = (rows, fy, today) => rows.filter((row) => row.fiscal_year === fy && Number(row.period) >= 1 && !row.before_books && row.start_date <= today);

/** view(facts) → the answer. facts = { today, currency, fy, years: [fy], rows (advised month rows), banks, kindless, waiting, tax, yearClosed } */
function view(facts) {
  const months = lines(monthsOfYear(facts.rows, facts.fy, facts.today).map((row) => monthOf(row, facts)), facts);
  return { currency: facts.currency, fiscal_year: facts.fy, years: facts.years.map((fy) => ({ key: fy, label: 'Year ' + fy })), summary: summaryOf(months), months };
}

module.exports = { view, bankOf, taxOf, closedWithout, sayDay, monthsOfYear };
