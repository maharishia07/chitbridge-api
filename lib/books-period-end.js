'use strict';
// CALLED BY lib/books-period-end-route.js · tests/period-end-read.test.cjs
// @stage-note [BOOKS · PERIOD] the Period end page's months, states and steps, put into words from facts already read
// CARD  14-accounting/README
/**
 * lib/books-period-end.js - one month per line: entries, bank, to clear up, the return, the lock and the open steps in order. PURE: facts in, the answer out.
 * OWNS      view (the answer) · bankOf · taxOf · closedWithout (was a statement there when the month was locked) · stepsOf
 * FLOW      lib/books-period-end-route reads each fact from its owner ──▶ view ──▶ GET /period-end
 * ⭐ RULE. This file decides no accounting fact: the lock and may-lock words are periodAdvice's, "late" is return-overdue's isOverdue, "closed" is the return's own closed test.
 *   A fact that could not be read is null and the month says so; it is never counted as done (Athi, 26 Dec 2026). A month without a bank statement may be locked; the line keeps saying so.
 * OWNER     cb-accounting
 * RISK      money (a read)
 */
const { isLockedStatus } = require('./books-month-advice');
const Overdue = require('./return-overdue');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const labelOf = (iso) => MONTHS[Number(iso.slice(5, 7)) - 1] + ' ' + iso.slice(2, 4);
/** '2027-01-02' → '02 Jan 27' */
const sayDay = (iso) => iso.slice(8, 10) + ' ' + labelOf(iso);
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

/** the accounts with entries in this month whose statement is not there: no kept file over the month and not within the signed run */
function accountsOf(banks, key) {
  return Array.from(banks.entries.get(key) || []);
}
const covers = (file, from, to) => file.from <= to && file.to >= from;
const signed = (banks, account, to) => !!banks.signedTo.get(account) && banks.signedTo.get(account) >= to;

/** the bank cell: none (no bank entry that month) · no_statement · unchecked · checked; null when the bank could not be read */
function bankOf(banks, month) {
  if (!banks) return null;
  const used = accountsOf(banks, month.key);
  if (!used.length) return { state: 'none', words: 'no entries' };
  const missing = used.filter((account) => !signed(banks, account, month.to) && !banks.files.some((file) => file.account_id === account && covers(file, month.from, month.to)));
  if (missing.length) return { state: 'no_statement', words: 'no statement' };
  return used.every((account) => signed(banks, account, month.to)) ? { state: 'checked', words: 'signed off' } : { state: 'unchecked', words: 'not signed off' };
}

/** for a locked month: was it locked with no statement, and was one added since. Both are read from when each file was added, so the note stays for good */
function closedWithout(banks, month, lockedAt) {
  const none = { closed_without_statement: null, statement_added_after: null };
  if (!banks || !lockedAt) return none;
  const over = (account) => banks.files.filter((file) => file.account_id === account && covers(file, month.from, month.to));
  const missed = accountsOf(banks, month.key).filter((account) => !signed(banks, account, month.to) && !over(account).some((file) => file.added_at <= lockedAt));
  const late = [].concat(...accountsOf(banks, month.key).map((account) => over(account).filter((file) => file.added_at > lockedAt)));
  const without = accountsOf(banks, month.key).filter((account) => !over(account).some((file) => file.added_at <= lockedAt));
  const first = late.filter((file) => without.includes(file.account_id)).sort((a, b) => (a.added_at < b.added_at ? -1 : 1))[0];
  return { closed_without_statement: missed.length || first ? { at: lockedAt } : null, statement_added_after: first ? first.added_day : null };
}

/** the return cell of one month: tax = null (not read for this pack) | { owes: false } | { owes: true, short, periods, start } */
function taxOf(tax, month, today) {
  if (!tax) return null;
  const item = tax.owes ? tax.periods.find((period) => period.start <= month.from && period.end >= month.to) : null;
  if (!item || Overdue.beforeBooks(item, tax.start)) return { state: 'none', due: null, words: 'no return', submitted: null };
  const late = Overdue.isOverdue(item, item.closed, today, tax.start);
  const state = item.closed ? 'closed' : late ? 'late' : item.end >= today ? 'not_due' : 'open';
  const due = item.due || null;
  const words = state === 'closed' ? 'closed' : state === 'late' ? 'late, was due ' + sayDay(due) : due ? 'due ' + sayDay(due) : 'open';
  const out = { state, due, words, submitted: null };
  if (item.start.slice(0, 7) !== item.end.slice(0, 7)) out.span = { from: item.start, to: item.end, label: labelOf(item.start) + ' to ' + labelOf(item.end) };
  return out;
}

const step = (key, done, title, detail, label, view, month) => ({ key, done, title, detail, action: done ? null : { label, view, params: { month } }, blocked_why: null });

function clearStep(month) {
  const clear = month.clear_up;
  if (!clear) return step('clear_up', false, 'Check what is to be cleared up in ' + month.label, 'Not known just now', 'Open', 'daybook', month.key);
  return step('clear_up', clear.count === 0, clear.count ? 'Clear up ' + clear.words : 'Nothing to clear up', clear.count ? 'Say which tax applies, or post what is waiting' : 'Every sale names its tax and nothing is waiting', 'Answer', 'daybook', month.key);
}
function bankStep(month) {
  const state = month.bank ? month.bank.state : null;
  if (state === 'checked') return step('bank', true, 'Bank statement signed off', 'The bank balance in the books is checked', 'Open', 'bank', month.key);
  if (state === 'none') return step('bank', true, 'No bank entry in ' + month.label, 'No statement is needed', 'Open', 'bank', month.key);
  if (state === 'unchecked') return step('bank', false, 'Sign off the bank statement for ' + month.label, 'The statement is there', 'Sign off', 'bank', month.key);
  const detail = state ? 'So that the bank balance in the books is checked' : 'Not known just now';
  return step('bank', false, 'Add the bank statement for ' + month.label, detail, 'Add', 'bank', month.key);
}
function taxStep(month, short) {
  const tax = month.tax;
  if (!tax || tax.state === 'none' || (tax.span && tax.span.to.slice(0, 7) !== month.key)) return null; /* a quarter's return is a step of its last month only */
  const span = tax.span ? tax.span.label : month.label;
  const detail = tax.state === 'closed' ? 'Closed' : tax.state === 'late' ? 'It was due ' + sayDay(tax.due) : tax.due ? 'It is due ' + sayDay(tax.due) : 'No due day is known';
  return step('tax', tax.state === 'closed', 'Check and close the ' + short + ' for ' + span, detail, 'Open ' + short, 'gstclose', month.key);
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

/** the steps of one month, in order; `done` stays on each until the states are set */
function stepsOf(month, ctx) {
  const steps = [clearStep(month), bankStep(month), taxStep(month, ctx.short), lockStep(month)].filter(Boolean);
  const lock = steps[steps.length - 1];
  if (!lock.done) lock.blocked_why = lockWaits(month, steps.slice(0, -1));
  if (month.yearEnd) for (const [key, title, view] of YEAR_STEPS) steps.push(step(key, ctx.yearClosed === true, title, ctx.yearClosed === null ? 'Whether the year is closed is not known just now' : 'At the end of the year', 'Open', view, month.key));
  return steps;
}
/** done · now (the first one open) · later */
function staged(steps) {
  const first = steps.findIndex((item) => !item.done);
  return steps.map(({ done, ...rest }, at) => Object.assign({ state: done ? 'done' : at === first ? 'now' : 'later' }, rest));
}

/** the lock record of a month row: who and when from the lock trail (lockTrailOf), else the row */
function lockOf(row) {
  const locked = isLockedStatus(row.status);
  const last = locked ? (row.lock_trail || []).filter((item) => item.action === 'locked').pop() : null;
  const at = locked ? (last && last.at) || row.locked_at || null : null;
  return { state: locked ? 'locked' : 'open', at: at ? new Date(at).toISOString() : null, by: locked && last ? last.by_name || null : null, may: !!(row.lock && row.lock.may), why: (row.lock && row.lock.why) || '' };
}

/** one month's facts put together, before its state is known */
function monthOf(row, facts) {
  const key = row.start_date.slice(0, 7);
  const month = { key, from: row.start_date, to: row.end_date, label: labelOf(row.start_date), yearEnd: Number(row.period) === 12 };
  month.entries = Number(row.entries) || 0;
  month.bank = bankOf(facts.banks, month);
  const known = !!facts.kindless && !!facts.waiting;
  const kindless = known ? facts.kindless.get(key) || 0 : 0,
    waiting = known ? facts.waiting.get(key) || 0 : 0;
  const words = [kindless ? plural(kindless, 'sale', 'sales') + ' without tax kind' : '', waiting ? plural(waiting, 'waiting entry', 'waiting entries') : ''].filter(Boolean).join(', ');
  month.clear_up = known ? { count: kindless + waiting, words } : null;
  month.tax = taxOf(facts.tax, month, facts.today);
  month.lock = lockOf(row);
  Object.assign(month.lock, month.lock.state === 'locked' ? closedWithout(facts.banks, month, month.lock.at) : { closed_without_statement: null, statement_added_after: null });
  if (month.lock.closed_without_statement) month.lock.closed_without_statement.by = month.lock.by;
  return month;
}

/** a month is done when it is locked, its own return is not left open, and (the last month of a year) the year is closed */
function isDone(month, yearClosed) {
  const taxOpen = !!month.tax && (month.tax.state === 'late' || month.tax.state === 'open') && (!month.tax.span || month.tax.span.to.slice(0, 7) === month.key);
  return month.lock.state === 'locked' && !taxOpen && (!month.yearEnd || yearClosed === true);
}

/** the state, next words, note and steps of each month in date order */
function lines(months, facts) {
  const ctx = { short: facts.tax && facts.tax.short ? facts.tax.short : 'return', yearClosed: facts.yearClosed };
  let waitingFor = null;
  return months.map((month) => {
    const done = isDone(month, facts.yearClosed),
      running = !done && month.to >= facts.today;
    const state = done ? 'done' : running ? 'running' : waitingFor ? 'later' : 'waiting';
    const steps = state === 'done' || state === 'running' ? [] : staged(stepsOf(month, ctx));
    const next = state === 'done' ? 'Done' : state === 'running' ? 'still runs' : state === 'later' ? 'after ' + waitingFor : plural(steps.filter((item) => item.state !== 'done').length, 'step', 'steps');
    if (state === 'waiting') waitingFor = month.label;
    const without = month.lock.closed_without_statement;
    const note = without ? { words: 'Closed without a bank statement, ' + sayDay(without.at.slice(0, 10)), by: without.by, at: without.at } : null;
    return { month: month.key, label: month.label, from: month.from, to: month.to, state, entries: month.entries, bank: month.bank, clear_up: month.clear_up, tax: month.tax, lock: month.lock, next, steps, note };
  });
}

/** "3 months done, 2 are waiting, Dec 26 still runs" */
function summaryOf(months) {
  const count = (state) => months.filter((month) => month.state === state).length;
  const done = count('done'),
    open = count('waiting') + count('later'),
    running = months.find((month) => month.state === 'running');
  return [done ? plural(done, 'month', 'months') + ' done' : '', open ? open + (open === 1 ? ' is waiting' : ' are waiting') : '', running ? running.label + ' still runs' : ''].filter(Boolean).join(', ');
}

/** the months of the year asked that have begun and belong to the books */
const monthsOfYear = (rows, fy, today) => rows.filter((row) => row.fiscal_year === fy && Number(row.period) >= 1 && !row.before_books && row.start_date <= today);

/** view(facts) → the answer. facts = { today, currency, fy, years: [fy], rows (advised month rows), banks, kindless, waiting, tax, yearClosed } */
function view(facts) {
  const months = lines(monthsOfYear(facts.rows, facts.fy, facts.today).map((row) => monthOf(row, facts)), facts);
  return { currency: facts.currency, fiscal_year: facts.fy, years: facts.years.map((fy) => ({ key: fy, label: 'Year ' + fy })), summary: summaryOf(months), months };
}

module.exports = { view, bankOf, taxOf, closedWithout, sayDay, monthsOfYear };
