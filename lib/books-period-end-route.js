'use strict';
// CALLED BY routes/books.js (mounted on the books router, so the books-grant front, auth and the gates are the router's own)
// @stage-note [BOOKS · PERIOD] GET /api/books/period-end
// CARD  14-accounting/README
/**
 * lib/books-period-end-route.js - the door of the Period end page (lib/books-period-end puts the words). Its own file because routes/books.js may not grow (filesize ratchet).
 * OWNS      GET /api/books/period-end · the wiring of each fact to the read that owns it
 * FLOW      every signed-in seat (as GET /periods) ──▶ books on ──▶ months and lock (books-periods-read) · return (books-start, return-overdue) · bank files and sign-offs · 0% sales · waiting posts · year state ──▶ view
 * ⭐ ONE read per fact for the whole year, never one per month. A read that fails is null ("not known"), never "done".
 * OWNER     cb-accounting (the route is signed by cb-api)
 * RISK      money (a read)
 */
const { textOf } = require('./input-hygiene');
const View = require('./books-period-end');
const MonthsRead = require('./books-periods-read');
const Store = require('./books-store');

const WAITING_CAP = 500;
const attempt = (handle, run) => require('../db').trySavepoint(handle, run, null);

/** the bank facts of the year, one read per fact: the kept statement files · the day each statement account is in use from · which has an entry in which month · how far each is signed off */
async function banksOf(handle, entity, setting, from, to) {
  const Log = require('./bank-rec-log'),
    Files = require('./bank-statement-file'),
    { isBankLedger, isAskedForStatement } = require('./cash-roles');
  const chart = await Store.accounts(handle, entity);
  const kept = await handle.query('SELECT account_id, period_from::text AS "from", period_to::text AS "to", created_at, sha256 FROM bank_statement_file WHERE entity_id = $1 AND period_from <= $3::date AND period_to >= $2::date', [entity, from, to]);
  const banks = chart.filter((item) => isBankLedger(chart, item));
  const signing = await Log.ready();
  const begun = await handle.query(`SELECT a.account_id, ${Files.startsColumns('$1', 'a')}, ${Files.statementHeldSql('a', '$1', signing)} AS held${signing ? `, (SELECT json_agg(s) FROM (${require('./bank-rec-reopen').signedSpansSql('$1')}) s WHERE s.account_id = a.account_id) AS signed_spans` : ''} FROM ledger_account a WHERE a.entity_id = $1 AND a.account_id = ANY($2::uuid[])`, [entity, banks.map((item) => item.account_id)]);
  const known = new Map(begun.rows.map((row) => [row.account_id, row]));
  const listed = banks.filter((item) => isAskedForStatement(chart, item, (known.get(item.account_id) || {}).held));
  const ids = listed.map((item) => item.account_id);
  const starts = new Map(begun.rows.map((row) => [row.account_id, Files.inUseFrom(row)]));
  const used = await handle.query(
    `SELECT DISTINCT to_char(en.posting_date, 'YYYY-MM') AS month, li.account_id FROM journal_entry en JOIN journal_line li ON li.entry_id = en.entry_id AND li.entity_id = en.entity_id
      WHERE en.entity_id = $1 AND en.posting_date >= $2::date AND en.posting_date <= $3::date AND li.account_id = ANY($4::uuid[]) AND NOT en.is_opening`,
    [entity, from, to, ids]
  );
  const entries = new Map();
  for (const row of used.rows) entries.set(row.month, (entries.get(row.month) || new Set()).add(row.account_id));
  const dayOf = require('./books-hooks').dayOf;
  const files = kept.rows.map((row) => ({ account_id: row.account_id, from: row.from, to: row.to, added_at: new Date(row.created_at).toISOString(), sha256: row.sha256, added_day: dayOf(row.created_at, setting) }));
  const signs = signing ? (await handle.query(Log.LATEST_SQL('$1', null, await Log.evidenceReady()), [entity])).rows : [];
  const accounts = listed.map((item) => ({ account_id: item.account_id, active: item.active, starts: starts.get(item.account_id) || null }));
  return { accounts, entries, files, signedSpans: new Map(begun.rows.map((row) => [row.account_id, row.signed_spans || []])), signedTo: new Map(signs.map((row) => [row.account_id, Log.evidenceFields(row).signed_to])) };
}

/** 0% sales lines that name no tax kind, by month: the SAME rows the return's own note counts (books-period.unknownKindNeed), asked once for the year */
async function kindlessOf(handle, entity, setting, from, to) {
  const books = require('./books'),
    pack = books.packOf(setting),
    row = pack.returns && pack.returns.unknownKind;
  if (!row || !(await require('./books-period').shopChargesTax(handle, entity, setting))) return new Map();
  const months = await Store.zeroRateSalesByMonth(handle, entity, from, to, row.role, books.curOf(setting));
  return new Map(months.filter((item) => require('./books-money-ops').signMinor(item.total_minor) === 1).map((item) => [item.month, item.lines]));
}

/** the posts waiting for a person, by the month of the shop's day they arrived */
async function waitingOf(handle, entity, setting) {
  const rows = await Store.waiting(handle, entity, WAITING_CAP, 0);
  const out = new Map(),
    dayOf = require('./books-hooks').dayOf;
  for (const row of rows) {
    const month = dayOf(row.created_at, setting).slice(0, 7);
    out.set(month, (out.get(month) || 0) + 1);
  }
  return out;
}

/** the return of the year: the pack's periods with their due days and the books' own closed test; null when this pack's return is not read here */
async function taxReadOf(handle, entity, setting, yearKey, parts, today) {
  const Overdue = require('./return-overdue'),
    books = require('./books'),
    pack = books.packOf(setting);
  if (!Overdue.asksReturns(pack)) return null;
  const held = await require('./books-start').overdueAndStart(handle, entity, setting, pack, today, { rows: parts.rows, states: parts.taxStates });
  const short = require('./pack-words').wordsFor(pack).returnShort || pack.returns.short || pack.returns.id;
  const owes = !held.unregistered && (await require('./books-period').shopChargesTax(handle, entity, setting));
  if (!owes) return { owes: false, short };
  const table = require('./books-period').periodsOfYear(pack, yearKey, held.frequency);
  if (!table.ok) return null;
  const years = Array.from(new Set(parts.rows.map((row) => row.fiscal_year))).filter((year) => year < yearKey).sort();
  const before = [].concat(...years.map((year) => require('./books-period').periodsOfYear(pack, year, held.frequency).periods || []));
  const unlodged = await lockedUnlodged(handle, entity, setting, before.concat(table.periods), parts.rows, today);
  const periods = table.periods.map((item) => ({ start: item.start, end: item.end, due: item.due, closed: held.closedOf(item), locked_unlodged: unlodged.has(item.period) }));
  const locked = parts.rows.filter((row) => row.status === 'soft_locked').map((row) => String(row.start_date).slice(0, 7));
  /* an earlier year's locked month without its return stands in the way of this year's too; months open again newest first, over every year */
  return { owes: true, short, start: held.start, periods, earlier: before.filter((item) => unlodged.has(item.period)).map((item) => ({ end: item.end })), lastLocked: locked.sort().pop() || '' };
}

/** the periods the close door will refuse: over, not closed by the books' own test, and their last month locked by hand (a close posts into that month) → Set of period ids */
async function lockedUnlodged(handle, entity, setting, periods, rows, today) {
  const Lock = require('./books-period-lock'),
    closed = await require('./books-cashflow-return').closedReturnsOf(handle, entity, setting),
    out = new Set();
  if (!closed) return out;
  const byHand = new Set(rows.filter((row) => row.status === 'soft_locked' && !Lock.lockedByTaxClose(row)).map((row) => String(row.start_date).slice(0, 7)));
  for (const item of periods) {
    const stuck = item.end < today && byHand.has(item.end.slice(0, 7)) && !closed.has(item.period);
    if (stuck && !(await Lock.monthsClosedHow(handle, entity, setting, item, rows))) out.add(item.period);
  }
  return out;
}

/** every fact of one request, on one handle */
async function factsOf(deps, req, handle, entity) {
  const yearAsked = textOf(req.query.fy, { trim: false, empty: null, field: 'fy' });
  const parts = await MonthsRead.read(handle, entity, null);
  const viewWhy = require('./access').canEdit(req.identity) ? deps.ownerOnly : 'View-only: you can read the books, not change them.';
  const { advised, shopDay, beginDay } = MonthsRead.advise(parts, { owner: deps.isOwner(req), why: viewWhy });
  const Choices = require('./books-period-choices'),
    books = require('./books');
  const years = Choices.yearsOf(advised.filter((row) => !row.before_books && row.start_date <= shopDay), shopDay).map((item) => item.fy);
  const under = Choices.underReview(require('./books-month-advice').markBeforeBooks(advised, beginDay), shopDay);
  const yearKey = yearAsked || (under && under.fy) || years[0] || require('./books-engines').packs().fiscalYearOf(shopDay, books.packOf(parts.setting));
  const months = View.monthsOfYear(advised, yearKey, shopDay);
  const base = { today: shopDay, currency: deps.curOf(req), fy: yearKey, years, rows: advised, banks: null, kindless: new Map(), waiting: new Map(), tax: null, yearClosed: false };
  if (!months.length) return base;
  const from = months[0].start_date,
    to = months[months.length - 1].end_date;
  base.banks = await attempt(handle, () => banksOf(handle, entity, parts.setting, from, to));
  base.kindless = await attempt(handle, () => kindlessOf(handle, entity, parts.setting, from, to));
  base.waiting = await attempt(handle, () => waitingOf(handle, entity, parts.setting));
  base.tax = await attempt(handle, () => taxReadOf(handle, entity, parts.setting, yearKey, parts, shopDay));
  const ended = months.some((row) => Number(row.period) === 12 && row.end_date < shopDay); /* the year's own state is asked only once its last month is over */
  if (ended) base.yearClosed = await attempt(handle, async () => (await books.yearState(handle, entity, yearKey)).closed === true);
  return base;
}

/** mounts GET /period-end on the books router with the router's own gates (deps): the same seats as GET /periods */
module.exports = function mount(router, deps) {
  // @does A year (or none) in -> we read each month's entries, bank, things to clear up, return and lock from their own readers -> one line a month with its open steps (no amounts).
  router.get('/period-end', deps.auth, deps.periodsReader, deps.on, deps.declaresStatuses([403, 404, 422, 503]), ...deps.checked('GET /period-end'), async (req, res) => {
    try {
      const entity = deps.ctx(req);
      res.json(View.view(await deps.withEntity(entity, (handle) => factsOf(deps, req, handle, entity))));
    } catch (err) {
      deps.problem(req, res, deps.refusalOf(err, req));
    }
  });
};
