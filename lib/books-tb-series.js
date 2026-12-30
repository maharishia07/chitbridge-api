/**
 * CARD 14-accounting/trial-balance-compare
 * lib/books-tb-series.js — ACC-471: what the trial balance's Compare asks for, read on the server (one earlier day, or the 12-month series) and each line's rise_good.
 *
 * OWNER     cb-accounting
 * OWNS      changeRule (THE ONE answer to "may this line carry a change between these two days") · columnKeysOf (each column's change, side and colour) · periodsAsked · readPeriods (requirement 17: the last N months, quarters, half years or years as columns, asked as GET /pl and GET /bs are) · compareKindOf (the ONE list of compare kinds) · readCompare (the earlier read or the series, and the lines only an earlier day held) · seriesOf (one entry per day, one net per account per day) · riseGoodOf (the context colour of a line, by the chart's nature)
 * CALLED BY routes/books.js GET /trial-balance
 * FLOW      ?count&by&every ──▶ periodsAsked (books-pl-compare.lastAsk) ──▶ readPeriods ──▶ one trial balance at each period's end day
 *           ?compare ──▶ compareKindOf ──▶ readCompare ──▶ earlierRead (one day) or Books.trialBalanceSeries (ONE lines read for the 12 days) ──▶ seriesOf ──▶ rowKeysOf ──▶ the answer's keys
 * RISK      money
 */
'use strict';
const reportPeriod = require('./books-report-period');
const moneyOps = require('./books-money-ops');
const logger = require('./logger');
const { addDays } = require('./books-engines');

const COMPARE_KINDS = ['none', 'month_before', 'last_year', 'trend12', 'side12', 'quarters'];
/** the refusal sentence for a compare word not in the list (ERROR-CODES.md COMPARE_UNKNOWN) */
const COMPARE_UNKNOWN_SAY = 'Pick nothing, month before, same time last year, 12-month trend, 12 months side by side or 4 quarters side by side.';
const SERIES_MONTHS = 12;
const QUARTER_END_PERIODS = [3, 6, 9, 12]; /* the pack's month periods that close a quarter of its own financial year */
/** the context colour: +1 when a rise on the account's OWN normal side is good, -1 when bad, 0 neutral. By the chart's nature, never by the balance's sign (a contra account follows its nature). */
const RISE_GOOD_BY_NATURE = { asset: 1, income: 1, expense: -1, liability: -1, equity: 0 };

/** the asked compare kind: absent = last_year (today's answer, unchanged); a word not in the list = null (the route refuses in words) */
function compareKindOf(asked) {
  if (asked === undefined || asked === '') return 'last_year';
  return COMPARE_KINDS.includes(String(asked)) ? String(asked) : null;
}
/** the side a nature normally carries: net (Dr less Cr) above 0 for assets and costs, below 0 for income, liabilities and equity */
const NORMAL_NET_SIGN = { asset: 1, expense: 1, income: -1, liability: -1, equity: -1 };
/**
 * rise_good of an account: its nature's answer, but 0 (neutral) when its balance on the day sits on the OPPOSITE side of its nature (returns: a debit in income; accumulated depreciation: a credit in assets) — a contra
 * is never shown wrongly green; no name list. A nature the table does not hold is neutral (0), never guessed. A nil balance takes the nature's answer.
 */
function riseGoodOf(nature, netMinor) {
  if (!Object.prototype.hasOwnProperty.call(RISE_GOOD_BY_NATURE, nature)) return 0;
  const opposite = Number(netMinor) !== 0 && Math.sign(Number(netMinor)) !== NORMAL_NET_SIGN[nature];
  return opposite ? 0 : RISE_GOOD_BY_NATURE[nature];
}
const BALANCE_NATURES = ['asset', 'liability', 'equity'];
const FLOW_NATURES = ['income', 'expense'];
const NEW_YEAR = 'income and expenses start again each financial year';
const NO_CHANGE = { amount: false, percent: false };
/** do two days stand at the same point of their years (the same day, or both a month's last day)? */
function samePoint(earlier, later) {
  const monthEnd = (day) => addDays(day, 1).slice(8) === '01';
  return earlier.slice(5, 7) === later.slice(5, 7) && (earlier.slice(8) === later.slice(8) || (monthEnd(earlier) && monthEnd(later)));
}
/**
 * requirement 17 (cb-critic, 27 Dec) · may a line of this nature carry a change from the balance on `earlier` to the balance on `later`? The one-day compare and the period columns both ask here.
 * A balance (asset, liability, equity): yes. Income and expense are year to date: inside one year the amount only (it is the movement; a percent of a running total misleads); across years only like with like
 * (the same point of each year, the books holding the whole of the earlier one). → { amount, percent, why? }; an unknown nature gets neither.
 */
function changeRule(nature, earlier, later, { pack, booksStart, partial }) {
  if (BALANCE_NATURES.includes(nature)) return { amount: true, percent: true };
  if (!FLOW_NATURES.includes(nature)) return NO_CHANGE;
  const packs = require('./books-engines').packs(), earlierYear = packs.fiscalYearOf(earlier, pack);
  if (earlierYear === packs.fiscalYearOf(later, pack)) return { amount: true, percent: false };
  const words = require('./books-pl-compare');
  if (!samePoint(earlier, later)) return Object.assign({ why: partial ? words.STILL_RUNNING : NEW_YEAR }, NO_CHANGE);
  const beganInside = !!booksStart && booksStart > require('./books-engines').ymd(packs.fyRange(earlierYear, pack).start);
  return beganInside ? Object.assign({ why: words.BOOKS_BEGAN }, NO_CHANGE) : { amount: true, percent: true };
}
/** one change under the rule: the books' own movedOf, less what the rule does not allow */
function ruledChange(rule, now, was, currency) {
  if (!rule.amount || now === null || was === null) return { change_minor: null, change_bp: null, change_over: false };
  const { movedOf } = require('./books-bs-shape'), moved = movedOf(now, was, currency);
  return rule.percent ? moved : { change_minor: moved.change_minor, change_bp: null, change_over: false };
}
/**
 * each column of one line: the change from the column before, the side the line stands on in that column (1 debit, -1 credit; nil keeps the side before) and whether a rise there is good.
 * The page turns a sign by this side and never works out its own.
 */
function columnKeysOf(out, code, nets) {
  const { series, pack, booksStart, currency } = out.months, nature = out.natures.get(String(code));
  let side = 0;
  const columns = nets.map((net, at) => {
    side = Math.sign(Number(net || 0)) || side;
    const rule = at ? changeRule(nature, series[at - 1].as_at, series[at].as_at, { pack, booksStart, partial: series[at].partial }) : NO_CHANGE;
    return Object.assign({ side, rise_good: riseGoodOf(nature, side) }, ruledChange(rule, net, at ? nets[at - 1] : null, currency));
  });
  const column = (key) => columns.map((item) => item[key]);
  return { columns_change_minor: column('change_minor'), columns_change_bp: column('change_bp'), columns_change_over: column('change_over'), columns_side: column('side'), columns_rise_good: column('rise_good') };
}
/** each column after the first also says whether a new financial year began since the one before (retained earnings moved) and why its income and expenses carry no change */
function yearsSaid(series, pack, booksStart) {
  const packs = require('./books-engines').packs();
  return series.map((entry, at) => {
    if (!at || entry.before_books || series[at - 1].before_books) return entry;
    const earlier = series[at - 1].as_at, why = changeRule('income', earlier, entry.as_at, { pack, booksStart, partial: entry.partial }).why;
    return Object.assign({}, entry, packs.fiscalYearOf(earlier, pack) === packs.fiscalYearOf(entry.as_at, pack) ? {} : { new_year: true }, why ? { change_why: why } : {});
  });
}
/** the earlier day a one-day compare reads: month_before = one month back (an end of month stays an end), last_year = the same day a year earlier, none = no read */
function earlierDayOf(kind, asOf) {
  if (kind === 'month_before') return reportPeriod.monthsBefore(asOf, 1);
  return kind === 'last_year' ? reportPeriod.yearBefore(asOf) : null;
}
/** the earlier day's trial balance, or null: a day before the books began (or one that cannot be read) is no comparison, said — the page then draws no earlier column */
async function earlierRead(Books, handle, entity, kind, asOf, shared) {
  const day = earlierDayOf(kind, asOf);
  if (!day) return null;
  const read = await Books.trialBalance(handle, entity, day, shared).catch(logger.orElse('Trial balance: the earlier day could not be read — the page shows no comparison', null));
  if (!read) return null;
  read.rows = reportPeriod.withGroupLabels(read.rows, shared.pack);
  return Number(read.total_dr_minor) || Number(read.total_cr_minor) ? read : null;
}
/**
 * the 12-month answer from one trial balance per day (oldest first): series = [{ as_at, total_dr_minor, total_cr_minor, balanced }] (a day with no entries at all = { as_at, before_books: true }) and
 * months = Map code → [net_minor per day] (a before-books day = null; an account a day does not hold = 0). Every net is the books' own helper, never added here.
 */
function seriesOf(days, trials, currency, nowRows, marks = []) {
  const series = days.map((day, at) => (marks[at] && marks[at].future ? { as_at: day, future: true } : trialHolds(trials[at]) || (marks[at] && marks[at].in_books) ? { as_at: day, total_dr_minor: trials[at].total_dr_minor, total_cr_minor: trials[at].total_cr_minor, balanced: trials[at].balanced } : { as_at: day, before_books: true })).map((entry, at) => (marks[at] && marks[at].to_date ? Object.assign({}, entry, { to_date: true }) : entry));
  const codes = [...new Set(trials.flatMap((read, at) => (isBlank(series[at]) ? [] : read.rows.map((row) => String(row.code)))))];
  const months = new Map(codes.map((code) => [code, trials.map((read, at) => (isBlank(series[at]) ? null : netOfCode(read.rows, code, currency)))]));
  return { series, months, onlyEarlier: onlyEarlierRows(trials, series, nowRows) };
}
/** an account an earlier day holds and asOf does not (closed to nil since) is still a line of the trend: listed with nothing now, like compareTrialRows does for last year */
function onlyEarlierRows(trials, series, nowRows) {
  const seen = new Set(nowRows.map((row) => String(row.code))),
    extra = new Map();
  trials.forEach((read, at) => (isBlank(series[at]) ? [] : read.rows).forEach((row) => !seen.has(String(row.code)) && !extra.has(String(row.code)) && extra.set(String(row.code), Object.assign({}, row, { debit_minor: 0, credit_minor: 0 }))));
  return [...extra.values()].sort((left, right) => String(left.code).localeCompare(String(right.code)));
}
/** a day with no figures: before the books began, or a future quarter */
const isBlank = (entry) => !!(entry.before_books || entry.future);
const trialHolds = (read) => !!read && (!moneyOps.isZeroMinor(read.total_dr_minor, { blank: 'zero' }) || !moneyOps.isZeroMinor(read.total_cr_minor, { blank: 'zero' })); /* blank zero: a side with no total holds nothing */
function netOfCode(rows, code, currency) {
  const row = rows.find((item) => String(item.code) === code);
  return row ? moneyOps.diffMinor(Number(row.debit_minor || 0), Number(row.credit_minor || 0), currency) : 0;
}

/**
 * ACC-471 · THE month-end series: the days a 12-month trend reads — the end of each of the `count - 1` months before asOf's month, then asOf itself (the running month is read as at asOf, never at a month end that has not come), oldest first.
 * Each month comes from the pack's own periods (Books.monthStart → periodRange), never a calendar assumption, so a shop whose year starts in any month reads its own months.
 */
function seriesDays(Books, pack, asOf, count) {
  const days = [asOf];
  let end = addDays(Books.monthStart(pack, asOf), -1);
  for (let step = 1; step < count; step++) {
    days.unshift(end);
    end = addDays(Books.monthStart(pack, end), -1);
  }
  return days;
}
/**
 * W6-26 · the quarters a quarters compare reads, oldest first: the 4 quarters of the financial year that holds asOf (the pack's own periods 1-3 · 4-6 · 7-9 · 10-12, never a calendar assumption). A quarter that ended is read at its end day;
 * the quarter holding asOf is read at asOf (to_date: true); a quarter that has not begun is future: true (its end day, no figures, never a repeated asOf — Athi's chart rule W6-09: future blank).
 */
function quarterPlan(pack, asOf, shopDay) {
  const packs = require('./books-engines').packs(), year = packs.fiscalYearOf(asOf, pack);
  return QUARTER_END_PERIODS.map((period) => {
    const end = packs.periodRange(year, period, pack).end, start = packs.periodRange(year, period - 2, pack).start;
    if (start > asOf) return { day: end, future: true };
    return end > asOf || (end === asOf && reportPeriod.stillRunning(end, shopDay)) ? { day: asOf, to_date: true } : { day: end };
  });
}
/**
 * ACC-471 · the trial balance at each of `days` (oldest first): the shared context reads the stored rows once, ONE ledgerLines read covers the whole span, and each day goes through the SAME Books.trialBalance with ONLY the lines of
 * [its month's first day, the day] — exactly what a single-day read takes, so every entry equals trialBalance(day) (the engine takes a month from its lines when given any; a wider window would count twice).
 */
async function trialBalanceSeries(Books, handle, entity, days, shared) {
  return seriesRead(Books, handle, entity, days, shared, (day, lines) => Books.trialBalance(handle, entity, day, shared, lines));
}
/** the ONE month-end read: one lines read for the whole span, then each day's own month of lines handed to `read` (the trial balance above, the balance sheet by month) */
async function seriesRead(Books, handle, entity, days, shared, read) {
  const all = await Books.lineRows(handle, entity, Books.monthStart(shared.pack, days[0]), days[days.length - 1], undefined, shared);
  const out = [];
  for (const day of days) {
    const first = Books.monthStart(shared.pack, day);
    out.push(await read(day, all.filter((line) => line.date >= first && line.date <= day)));
  }
  return out;
}
/** the series' trial balances: a future quarter is never read (null), every other day goes through trialBalanceSeries in ONE lines read */
async function readSeries(Books, handle, entity, days, shared, plan) {
  const real = plan ? days.filter((day, at) => !isBlank(plan[at])) : days;
  const reads = real.length ? await trialBalanceSeries(Books, handle, entity, real, shared) : [];
  let next = 0;
  return days.map((day, at) => (plan && isBlank(plan[at]) ? null : reads[next++]));
}
/**
 * requirement 17 · ?count= on the trial balance: the last N periods ending with the one that holds asOf, asked and refused exactly as the P&L and the balance sheet ask (books-pl-compare.lastAsk).
 * → [{ from, to, partial? }] oldest first, or null when not asked. ask = the request ({ query, books }). The day after asOf stands for "today", so a day picked in the future is not cut.
 */
function periodsAsked(Books, ask, asOf) {
  if (!ask || !ask.query.count) return null;
  const asked = require('./books-pl-compare').lastAsk(Books, { query: Object.assign({}, ask.query, { last: asOf }), books: ask.books }, addDays(asOf, 1), require('./shop-clock').today(ask.books));
  if (asked && asked.refuse) throw require('./books-pl-compare').thrown(asked.refuse);
  return asked ? asked.spans : null;
}
/** the trial balance at each period's end day, in the series' own shape; each entry also says its period (from, partial). A period that ends before the books start is not read and has no figures, never 0 */
async function readPeriods(Books, handle, entity, { spans, booksStart, shared, currency, nowRows }) {
  const startLib = require('./books-start');
  /* a day the books hold is a figure even with nothing posted yet: its lines read 0, never "before your books" */
  const marks = spans.map((span) => ({ before_books: startLib.isBefore(span.to, booksStart), in_books: !!booksStart && !startLib.isBefore(span.to, booksStart), to_date: !!span.partial }));
  const days = spans.map((span) => span.to);
  const out = seriesOf(days, await readSeries(Books, handle, entity, days, shared, marks), currency, nowRows, marks);
  const series = out.series.map((entry, at) => Object.assign({}, entry, { from: spans[at].from, partial: !!spans[at].partial }));
  out.series = yearsSaid(series, shared.pack, booksStart);
  return Object.assign(out, { periods: true, pack: shared.pack, booksStart, currency });
}
/**
 * what the route reads for a compare kind, put on the trial balance `out`: out.was (the one earlier day, or null) · out.months (the series, trend12 / side12 / quarters) · out.natures (code → nature, from the chart) — and the lines only an earlier day held
 * are appended to out.rows by the caller AFTER the bank agreement has read the as-at rows (appendEarlierOnly).
 */
async function readCompare(Books, handle, entity, { kind, asOf, shared, out, currency }) {
  out.was = await earlierRead(Books, handle, entity, kind, asOf, shared);
  if (kind === 'trend12' || kind === 'side12' || kind === 'quarters') {
    const plan = kind === 'quarters' ? quarterPlan(shared.pack, asOf, require('./shop-clock').today(shared.s)) : null,
      days = plan ? plan.map((quarter) => quarter.day) : seriesDays(Books, shared.pack, asOf, SERIES_MONTHS);
    out.months = seriesOf(days, await readSeries(Books, handle, entity, days, shared, plan), currency, out.rows, plan || []);
  }
  out.natures = new Map(shared.chart.map((account) => [String(account.code), account.nature]));
  if (out.was) out.days = { earlier: earlierDayOf(kind, asOf), later: asOf, pack: shared.pack };
}
/** the lines only an earlier day of the series held, listed with nothing now (labelled like the rest) — after the bank agreement has read the as-at rows */
function appendEarlierOnly(out, pack) {
  if (out.months) out.rows = out.rows.concat(reportPeriod.withGroupLabels(out.months.onlyEarlier, pack));
}
/**
 * sideKeysOf(item) → { direction, moved } — the line's own side and whether it moved, said by the server so no screen works them out (STEERING §3 r14; the web's tb-change.js sideOf was the first reader).
 * direction: +1 = the balance sits on the debit side, -1 = the credit side, 0 = nothing; a nil balance now takes the side it sat on at the earlier day (prior_net_minor).
 * moved: the change against the earlier day is not nil (false when no earlier day was read).
 */
function sideKeysOf(item) {
  const debit = Number(item.debit_minor || 0), credit = Number(item.credit_minor || 0), was = Number(item.prior_net_minor || 0);
  const direction = debit > credit ? 1 : credit > debit ? -1 : was < 0 ? -1 : was > 0 ? 1 : 0;
  return { direction, moved: !moneyOps.isZeroMinor(item.change_minor, { blank: 'zero' }) }; /* blank = no earlier day was read, so nothing moved */
}
/** the keys this slice adds to one trial-balance line: rise_good always, months_minor when the series was read */
function rowKeysOf(out, code, netMinor) {
  const months = out.months && out.months.months.get(String(code));
  const columns = months && out.months.periods ? columnKeysOf(out, code, months) : {};
  return { rise_good: riseGoodOf(out.natures.get(String(code)), netMinor), ...(months ? { months_minor: months } : {}), ...columns };
}
/** the answer's compare block: the one earlier day (year or month), the 12 months or 4 quarters, or null when no earlier figures exist */
function compareBlockOf(out, kind, earlier) {
  if (out.was) {
    const why = out.days && changeRule('income', out.days.earlier, out.days.later, { pack: out.days.pack }).why;
    return Object.assign({ how: kind === 'month_before' ? 'month' : 'year', as_at: earlier }, why ? { change_why: why } : {});
  }
  if (!out.months) return null;
  const how = out.months.periods ? 'periods' : kind === 'quarters' ? 'quarters' : 'months';
  return { how, as_at: out.months.series[0].as_at };
}
/**
 * ACC-new-1 · THE OPENING INPUT of a range that starts on `from` (lib/books.ledgerOf and the trial balance's opening columns read the same one): the books as at the day before.
 * On the first day of a year the opening is the CARRIED period 0 (an income ledger opens at nil), not last year's close; period 0 only, because the engine refuses a mid-month date whose own month row is given without its lines.
 */
async function openingInput(Books, handle, entity, from, ledgerContext) {
  const packs = require('./books-engines').packs();
  const prev = addDays(from, -1),
    fiscalYear = packs.fiscalYearOf(from, ledgerContext.pack);
  if (packs.fiscalYearOf(prev, ledgerContext.pack) === fiscalYear) return Books.asAtInput(handle, entity, prev, ledgerContext);
  const balances = (await Books.yearBalances(handle, entity, fiscalYear, ledgerContext)).filter((item) => Number(item.period) === 0);
  return { pack: ledgerContext.pack, balances, lines: [], asOf: from };
}
/** REP-96 · is `from` a day of the year asOf is in, and not after it? → the refusal's words, or null */
function fromWrong(req_from, asOf, pack) {
  const packs = require('./books-engines').packs();
  if (req_from > asOf) return 'The first day is after the day the trial balance is read at.';
  return packs.fiscalYearOf(req_from, pack) === packs.fiscalYearOf(asOf, pack) ? null : 'Pick a first day in the same financial year as the day the trial balance is read at.';
}
const NIL_SIX = { opening_dr_minor: 0, opening_cr_minor: 0, period_dr_minor: 0, period_cr_minor: 0 };
/**
 * REP-96 · opening and movement of every account from `from` to asOf, from two reads of the ONE balance engine: opening = the books before `from`, movement = closing less opening on EACH side (debits and credits apart,
 * nothing added up again), so opening + debits - credits = closing by construction. A mid-year move-in's opening entry is in both reads' period 0, so it is opening, never movement.
 */
async function periodOf(Books, handle, entity, { from, asOf, shared, currency }) {
  const ledger = require('./books-engines').ledger();
  const closing = ledger.balanceAsAt(await Books.asAtInput(handle, entity, asOf, shared)).accounts;
  const opening = ledger.balanceAsAt(await openingInput(Books, handle, entity, from, shared)).accounts;
  const figures = new Map(),
    rows = [];
  [...new Set(Object.keys(closing).concat(Object.keys(opening)))].sort().forEach((code) => {
    const now = closing[code] || { dr_minor: 0, cr_minor: 0 },
      before = opening[code] || { dr_minor: 0, cr_minor: 0 };
    const openingNet = moneyOps.diffMinor(before.dr_minor, before.cr_minor, currency),
      openingSide = moneyOps.signMinor(openingNet);
    const line = {
      opening_dr_minor: openingSide === 1 ? openingNet : 0,
      opening_cr_minor: openingSide === -1 ? moneyOps.diffMinor(before.cr_minor, before.dr_minor, currency) : 0,
      period_dr_minor: moneyOps.diffMinor(now.dr_minor, before.dr_minor, currency),
      period_cr_minor: moneyOps.diffMinor(now.cr_minor, before.cr_minor, currency)
    };
    const moved = [...Object.values(line), moneyOps.diffMinor(now.dr_minor, now.cr_minor, currency)].some((figure) => !moneyOps.isZeroMinor(figure));
    if (!moved) return;
    figures.set(String(code), line);
    const account = closing[code] || opening[code];
    rows.push({ code: account.code, role: account.role, name: account.name, group: account.group, debit_minor: 0, credit_minor: 0, net_minor: 0 });
  });
  const total = (key) => {
    const [bucket] = moneyOps.totalsByCurrency([...figures.values()], (line) => line[key], () => currency).by_currency;
    return bucket ? bucket.minor : 0; /* no row moved: the total is nothing */
  };
  const totals = { total_opening_dr_minor: total('opening_dr_minor'), total_opening_cr_minor: total('opening_cr_minor'), total_period_dr_minor: total('period_dr_minor'), total_period_cr_minor: total('period_cr_minor') };
  return { figures, rows, totals, carried: await Books.carriedLine(handle, entity, asOf, shared) };
}
/** REP-96 · an account that moved in the range and stands at nil now keeps its line (rows the closing trial balance left out) */
function appendMoved(out, pack) {
  const held = new Set(out.rows.map((row) => String(row.code)));
  out.rows = out.rows.concat(reportPeriod.withGroupLabels(out.period.rows.filter((row) => !held.has(String(row.code))), pack));
}
/** REP-96 · the four figures of one line, and the carried line on retained earnings; nothing at all without `from` */
function periodKeysOf(item, out) {
  if (!out.period) return {};
  const carried = item.role === 'retained' && out.period.carried ? { carried: out.period.carried } : {};
  return { ...(out.period.figures.get(String(item.code)) || NIL_SIX), ...carried };
}
/**
 * the trial balance read once for the route: the as-at day with its group labels, the compare (ONE earlier day, or the 12 days in ONE lines read), the bank agreement (RANK 9: the Bank page's own rule, null before b864)
 * and the clearing accounts in credit (W-23: the ONE read; the rows copy it). One shared context: the chart, settings and carried years are read once.
 */
async function readAll(Books, store, handle, entity, { kind, asOf, currency, from, ask: asked }) {
  const spans = periodsAsked(Books, asked, asOf); /* refused before anything is read */
  const shared = await Books.ledgerCtx(handle, entity);
  const wrong = from ? fromWrong(from, asOf, shared.pack) : null;
  if (wrong) throw Object.assign(new Error(wrong), { code: 'BOOKS_BAD_REQUEST', refused: true }); /* 400 in these words (lib/books-contract) */
  const out = await Books.trialBalance(handle, entity, asOf, shared);
  out.rows = reportPeriod.withGroupLabels(out.rows, shared.pack); /* RW3-22: the statements' own line per account */
  await readCompare(Books, handle, entity, { kind: spans ? 'none' : kind, asOf, shared, out, currency }); /* periods take the place of a one-day compare */
  const booksStart = spans ? await require('./books-start').startOf(handle, entity, asked.books) : null;
  if (spans) out.months = await readPeriods(Books, handle, entity, { spans, booksStart, shared, currency, nowRows: out.rows });
  if (spans && asked.query.moves === 'bank') out.bankMoves = await require('./books-bank-moves').columnsOf(Books, handle, entity, { spans, booksStart, currency }); /* requirement 17: money in and out by period */
  const bank = await require('./bank-rec-log').onTrialBalance(handle, entity, asOf, out.rows, await store.accounts(handle, entity), currency);
  const unmatched = await require('./books-card-clearing').unmatchedOf(handle, entity, asOf, currency);
  appendEarlierOnly(out, shared.pack); /* after the bank agreement has read the as-at rows */
  if (from) out.period = await periodOf(Books, handle, entity, { from, asOf, shared, currency });
  if (from) appendMoved(out, shared.pack);
  return Object.assign(out, { bank, unmatched: new Set(unmatched.map((item) => item.code)) });
}
/** the earlier day's figure and the change the rule allows on this line (`moved` stays the books' own: a line that moved is listed as moved even where no change is shown) */
function earlierKeysOf(item, out) {
  const held = { change_minor: item.change_minor, change_bp: item.change_bp, change_over: item.change_over };
  const rule = out.days ? changeRule(out.natures.get(String(item.code)), out.days.earlier, out.days.later, { pack: out.days.pack }) : null;
  if (rule && !rule.amount) Object.assign(held, { change_minor: null, change_bp: null, change_over: false });
  if (rule && rule.amount && !rule.percent) Object.assign(held, { change_bp: null, change_over: false });
  return Object.assign({ prior_net_minor: item.prior_net_minor }, held);
}
/** one line of the answer: the books' own figures, the earlier day's change when one was read, and this slice's keys (rise_good · months_minor) */
function lineOf(item, out) {
  const earlierKeys = out.was ? earlierKeysOf(item, out) : {};
  const clearing = out.unmatched.has(String(item.code)) ? { clearing_unmatched: true } : {};
  return { code: item.code, name: item.name, group: item.group, group_label: item.group_label, dr_minor: item.debit_minor, cr_minor: item.credit_minor, net_minor: item.net_minor, ...sideKeysOf(item), ...rowKeysOf(out, item.code, item.net_minor), ...clearing, ...earlierKeys, ...periodKeysOf(item, out) };
}
/** REP-96 · can_open_from on every reply (this server takes ?from, so the page may offer Opening to closing); the four total keys only when `from` was asked */
const periodTotalsOf = (out) => ({ can_open_from: true, ...(out.period ? out.period.totals : {}) });
/** the answer's top-level series key, only when the 12 days were read */
const seriesKeysOf = (out) => (out.months ? { series: out.months.series } : {});
/** the answer's bank key, only when the bank agreement was read (null before b864) */
const bankKeysOf = (out) => (out.bank ? { bank: out.bank } : {});
module.exports = { changeRule, columnKeysOf, periodsAsked, readPeriods, seriesRead, openingInput, periodTotalsOf, bankKeysOf, trialBalanceSeries, seriesDays, quarterPlan, readAll, lineOf, seriesKeysOf, earlierDayOf, COMPARE_KINDS, COMPARE_UNKNOWN_SAY, SERIES_MONTHS, periodOf, RISE_GOOD_BY_NATURE, compareKindOf, riseGoodOf, earlierRead, readCompare, appendEarlierOnly, rowKeysOf, sideKeysOf, compareBlockOf, seriesOf };
