'use strict';
// lib/books-backfill.js — the ledger start date and the backfill of bills on or after it
// OWNER     cb-accounting
// RISK      money
// OWNS      THE LEDGER START DATE AND THE BACKFILL OF BILLS ON OR AFTER IT (walks P-F-02 and S2-F-07, 1129): when the books are switched on after the shop has billed,
//           the owner chooses a start date - bills on or after it are posted (once), bills before it are in the opening balances, and the screen says how many of each.
// CALLED BY routes/books.js (POST /enable with start_date, POST /backfill, GET /backfill)
// FLOW      runBackfill(entity, { start_date }) -> lower enabled_at to the start day (never raised) -> counter days before today through hooks.postDay -> every unposted chit from the start, oldest first, through hooks.postChit -> { posted, waiting, before_start }
// CARD      14-accounting/books-health-to-do-outbox
/**
 * NO SECOND POSTER: every bill goes through lib/books-hooks (postChit, postDay), the posting the nightly sweep and the reconciler use. A bill that already has its entry is not even
 *   read (store UNPOSTED_FROM is the one test), so a second run posts nothing new. The period lock is postChit's own (L-F-05: a bill in a locked month posts on the first open day, said in its note).
 * THE START DATE is books_setting.enabled_at, the one lower bound the nightly, the reconciler and ledgerStart already read. It only moves earlier, and never before the financial year the
 *   ledger opened in (that year's months exist; an earlier year would need a carry-forward, so it is refused in words: what was owed before goes in as an opening balance).
 * TODAY'S OPEN COUNTER DAYS wait for their day close (the walk-in rule); the answer says how many bills wait, never silently.
 */
const hooks = require('./books-hooks');
const store = require('./books-store');
const books = require('./books');
const engines = require('./books-engines');
const { startFacts } = require('./books-store-start'); /* the SQL of a move-in's start day (kept apart from books-store: its size row) */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PICK_A_DAY = 'Choose the day your books start, like 2026-07-01.'; /* the one sentence for a start day that is not a day */
const PAGE = 200;
const MAX_PAGES = 25; /* 5,000 bills in one press; a bigger shop presses again (a named stop, never silent) */
const withEntity = (e, fn) => require('../db').withEntity(e, fn);

function refuse(words, code) {
  const x = new Error(words);
  x.refused = true;
  x.code = code || 'BOOKS_START_DATE';
  return x;
}

/** MOVEIN-PAST-YEAR-1: how many financial years before the one the ledger was opened in a move-in may take the books back (Athi 16 Dec: "up to 3 prior financial years") */
const MOVE_IN_PRIOR_YEARS = 3;

/**
 * the earliest day a move-in may start the books on: the first day of the financial year MOVE_IN_PRIOR_YEARS before the one the shop's OWN books opened in, by the country pack's year
 * (AU 1 Jul - 30 Jun). Read from live_from when a move-in has already lowered the start, so the cap never slides back with each lowering. null = the ledger's first day is not known.
 */
function earliestMoveInDay(setting) {
  const pack = books.packOf(setting),
    packs = engines.packs();
  const opened = Object.assign({}, setting, { enabled_at: setting.live_from || setting.enabled_at });
  let first = books.ledgerStart(opened, pack);
  for (let count = 0; first && count < MOVE_IN_PRIOR_YEARS; count++) first = engines.ymd(packs.fyRange(packs.fiscalYearOf(engines.addDays(first, -1), pack), pack).start);
  return first;
}

/** the "books empty" refusals, one per fact, each in words with its own code; null when the window [day, current start) holds nothing */
function emptyRefusal(facts, day, current) {
  const window = books.dateWords(day) + ' and ' + books.dateWords(current); /* D3: days in words, never ISO */
  if (facts.chits) return refuse(facts.chits + oneOrMany(facts.chits, ' bill or document is', ' bills or documents are') + ' dated between ' + window + ', so moving the start back would post ' + oneOrMany(facts.chits, 'it', 'them') + ' a second time. Move the older years in from the opening balances instead.', 'BOOKS_START_CHITS');
  if (facts.entries_in_window) return refuse('Your books already hold ' + facts.entries_in_window + oneOrMany(facts.entries_in_window, ' entry', ' entries') + ' dated between ' + window + '. Move-in history would repeat ' + oneOrMany(facts.entries_in_window, 'it', 'them') + '.', 'BOOKS_START_ENTRIES');
  if (facts.opening) return refuse('Your books already hold an opening balance. Reverse the opening first, then move your earlier years in.', 'BOOKS_START_OPENING');
  if (facts.closed) return refuse('A month or a return period is already closed. Open it again first; a start day cannot move back past closed books.', 'BOOKS_START_CLOSED');
  if (facts.signed_off) return refuse('A bank statement is already signed off before ' + books.dateWords(current) + '. A start day cannot move back past a sign-off.', 'BOOKS_START_SIGNED');
  return null;
}

/**
 * the start day a caller may choose: a real day, not in the future, not before the ledger's first day; refused in words otherwise.
 * MOVEIN-PAST-YEAR-1, the "BOOKS EMPTY" MODE: with `empty` ({ facts, current }) the ledger's first day is not the floor; the floor is earliestMoveInDay (the cap), and the books must hold nothing in the window being opened (emptyRefusal).
 */
function startGate(setting, day, today, empty) {
  if (!DATE.test(String(day || ''))) throw refuse(PICK_A_DAY);
  if (day > today) throw refuse('The start date cannot be in the future.');
  if (!require('./books-period').isCalendarDay(String(day))) throw refuse(PICK_A_DAY); /* 99 November: after the future check, so a far year is told it is in the future */
  if (empty) return emptyGate(setting, day, empty);
  const first = books.ledgerStart(setting, books.packOf(setting));
  if (first && day < first) throw refuse('Your books cannot start before ' + first + ', the first day of the year they were opened in. What was owed before then goes in as an opening balance.');
  return day;
}

/** the books-empty mode of startGate: the cap, then the facts of the window */
function emptyGate(setting, day, empty) {
  const cap = earliestMoveInDay(setting);
  if (cap && day < cap) throw refuse('Your books can start at most ' + MOVE_IN_PRIOR_YEARS + ' financial years before the year you opened in: ' + books.dateWords(cap) + ' is the earliest day. Anything older goes in as an opening balance.', 'BOOKS_START_TOO_EARLY');
  const refusal = emptyRefusal(empty.facts, day, empty.current);
  if (refusal) throw refusal;
  return day;
}

/** the singular word for a count of one, the plural word for any other count */
const oneOrMany = (count, one, many) => (count === 1 ? one : many);
/** the words the Books screen says: nothing is silently left out */
function wordsOf(result) {
  const parts = [];
  if (result.before_start) parts.push(result.before_start + oneOrMany(result.before_start, ' bill before', ' bills before') + ' your start date ' + oneOrMany(result.before_start, 'is', 'are') + ' in the opening balances');
  if (result.posted) parts.push(result.posted + oneOrMany(result.posted, ' bill', ' bills') + ' posted from ' + result.start_day);
  if (result.waiting) parts.push(result.waiting + oneOrMany(result.waiting, ' bill waits', ' bills wait') + ' for its day to close or for an answer on the To-do list');
  return parts.length ? parts.join(' - ') : 'Every bill from ' + result.start_day + ' is in the books.';
}

/** how many bills sit before the start moment with no entry: the opening balances carry them, they are never back-dated */
async function beforeStart(h, entity, startFrom) {
  const c = await store.unpostedCount(h, entity, '1970-01-01T00:00:00Z', startFrom, { skipWalkin: false });
  return c.count;
}

/** lower the start (enabled_at) to the shop's start day, never raise it; one change-log line */
async function lowerStart(entity, setting, startDay, by) {
  const from = new Date(hooks.dayBounds(startDay, setting).from).toISOString();
  const current = setting.enabled_at ? new Date(setting.enabled_at).toISOString() : null;
  if (current && current <= from) return false;
  const moved = await withEntity(entity, async (h) => {
    const did = await store.lowerStart(h, entity, from);
    if (did) await store.logChange(h, entity, { by, table_name: 'books_setting', row_id: entity, field: 'enabled_at', old: current, new: from });
    return did;
  });
  return moved;
}

/**
 * moveInStartPlan(handle, entity, setting, day) -> { moves, current, to, setting }: what a move-in's "books start on" would do, WRITING NOTHING. A day on or after the current start moves nothing (the repeat press, and a retry after a lowered start);
 * an earlier one is gated by startGate in its books-empty mode against the facts read once (store.emptyFacts) and answers the books_setting as it would then stand, in memory (the preview plans against it).
 */
async function moveInStartPlan(handle, entity, setting, askedDay) {
  const today = hooks.dayOf(require('./shop-clock').now(), setting),
    current = setting.enabled_at ? hooks.dayOf(setting.enabled_at, setting) : null;
  if (!DATE.test(String(askedDay || ''))) throw refuse(PICK_A_DAY);
  if (!current || askedDay >= current) return { moves: false, current, to: current, setting };
  const bounds = hooks.dayBounds(askedDay, setting).from,
    old = new Date(setting.enabled_at).toISOString();
  const facts = await startFacts.emptyFacts(handle, entity, bounds, old, askedDay, current);
  startGate(setting, askedDay, today, { facts, current });
  return { moves: true, current, to: askedDay, from_iso: old, to_iso: new Date(bounds).toISOString(), facts, setting: Object.assign({}, setting, { enabled_at: new Date(bounds).toISOString(), live_from: setting.live_from || old }) };
}

/** the same answer for the preview's screen: never throws, says may / why / code (the server decides, the screen greys the action with the sentence) */
async function moveInStartAnswer(handle, entity, setting, askedDay) {
  try {
    const plan = await moveInStartPlan(handle, entity, setting, askedDay);
    const first = (shop, day) => (plan.moves && books.ledgerStart(shop, books.packOf(shop))) || day; /* D2: ONE start day, the ledger's first day, the same one a held journal names (move-in-ledger before_start) */
    return { plan, answer: { current: first(setting, plan.current), to: first(plan.setting, plan.to), moves: plan.moves, may: true, why: null, code: null, sentence: plan.moves ? "This moves your books' first day from " + books.dateWords(first(setting, plan.current)) + ' to ' + books.dateWords(first(plan.setting, plan.to)) + ' and cannot be raised later.' : null, chits: plan.moves ? plan.facts.chits : 0 } };
  } catch (error) {
    if (!error || !error.refused) throw error;
    return { plan: null, answer: { current: setting.enabled_at ? hooks.dayOf(setting.enabled_at, setting) : null, to: askedDay, moves: false, may: false, why: error.message, code: error.code } };
  }
}

/**
 * lowerForMoveIn(entity, day, by) -> { moved, current, to }: the import's own press (MOVEIN-PAST-YEAR-1). ONE transaction of its OWN (never the journals'): the gate again on the facts as they are now, the day the shop's own books began kept once
 * (live_from, b938), enabled_at lowered, one change-log line, then the hooks forget the cached setting. Before b938 it refuses in words. Nothing moves when the day is not earlier (idempotent).
 */
async function lowerForMoveIn(entity, startDay, by) {
  if (!(await require('./schema').hasColumn('books_setting', 'live_from'))) throw refuse('Moving the start back is not set up on this server yet.', 'BOOKS_START_NOT_MIGRATED');
  const done = await withEntity(entity, async (h) => {
    const setting = await books.settingOf(h, entity);
    if (!setting || !setting.enabled) throw refuse('Switch the ledger on first.', 'BOOKS_OFF');
    const plan = await moveInStartPlan(h, entity, setting, startDay);
    if (!plan.moves) return { moved: false, current: plan.current, to: plan.current };
    await startFacts.keepLiveFrom(h, entity, plan.from_iso);
    await store.lowerStart(h, entity, plan.to_iso);
    await store.logChange(h, entity, { by, table_name: 'books_setting', row_id: entity, field: 'enabled_at', old: plan.from_iso, new: plan.to_iso });
    return { moved: true, current: plan.current, to: plan.to };
  });
  hooks.forget(entity);
  return done;
}

/** the books as they would open if switched on now: what startGate judges a chosen day against before anything is written */
async function asOpenedNow(handle, entity, current) {
  const setup = await require('./country-setup').profile(handle, entity, { constitution: false });
  const { country, pack } = books.enablePackOf({}, current, setup);
  const openedAt = (current && current.enabled_at) || require('./shop-clock').now().toISOString();
  return { country, timezone: setup.timezone, ...require('./books-fy-month').settingMonthOf(pack), functional_currency: pack.currency, enabled_at: openedAt };
}
/** the day chosen at the switch, judged BEFORE anything is written, by the one startGate; a refusal is thrown and nothing is left behind */
async function judgeStartDay(handle, entity, askedDay) {
  const current = await books.settingOf(handle, entity);
  const setting = current && current.enabled ? current : await asOpenedNow(handle, entity, current);
  startGate(setting, askedDay, hooks.dayOf(require('./shop-clock').now(), setting));
}

/** the counters' closed days from the start to yesterday, through postDay (idempotent by walkin:<counter>:<day>) */
async function postPastDays(entity, setting, startDay, today, out) {
  for (let d = startDay; d < today; d = engines.addDays(d, 1)) {
    const bounds = hooks.dayBounds(d, setting);
    const counters = await withEntity(entity, (h) => store.countersBilling(h, entity, bounds.from, bounds.to));
    for (const c of counters) {
      const posted = await hooks.postDay(entity, c, d, { setting });
      if (posted && posted.entry_no && !posted.duplicate) out.days.push(c + ' ' + d + ' -> ' + posted.entry_no);
      if (posted && posted.queued) out.problems.push({ what: 'walk-in day', counter: c, day: d, why: posted.why });
    }
  }
}

/** postChit's answer says nothing new was posted: no answer, no books, covered already, or a duplicate */
function nothingToPost(posted) {
  return !posted || posted.none || posted.off || posted.covered || posted.duplicate || !!(posted.payment && posted.payment.duplicate);
}

/** every unposted chit of the window, oldest first, each through postChit; what answered "waiting" is not read again in this press */
async function postChits(entity, setting, window, out) {
  const skip = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const found = await withEntity(entity, (h) => store.unpostedInWindow(h, entity, window.from, window.to, PAGE, { skipWalkin: setting.walkin_grain !== 'bill', skipIds: skip }));
    if (!found.length) return;
    for (const c of found) {
      const posted = await hooks.postChit(entity, c.chit_id, { setting });
      if (nothingToPost(posted)) skip.push(c.chit_id);
      else if (posted.queued || posted.waiting) {
        out.waiting++;
        skip.push(c.chit_id);
      } else out.posted++;
    }
  }
  out.problems.push({ what: 'more bills than one press posts', read: PAGE * MAX_PAGES });
}

/**
 * run(entity, { start_date, by }) -> { start_day, posted, waiting, before_start, days, problems, words }
 * Safe to press again: a bill with an entry is not read, a day posts once.
 */
async function runBackfill(entity, opt) {
  const asked = opt || {};
  const setting = await hooks.isOn(entity);
  if (!setting) throw refuse('Switch the ledger on first.', 'BOOKS_OFF');
  const today = hooks.dayOf(require('./shop-clock').now(), setting);
  const startDay = startGate(setting, asked.start_date, today);
  await lowerStart(entity, setting, startDay, asked.by || null);
  hooks.forget(entity);
  const live = (await hooks.isOn(entity)) || setting;
  const out = { start_day: startDay, posted: 0, waiting: 0, before_start: 0, days: [], problems: [] };
  const window = { from: hooks.dayBounds(startDay, live).from, to: hooks.dayBounds(today, live).to };
  await postPastDays(entity, live, startDay, today, out);
  await postChits(entity, live, window, out);
  out.before_start = await withEntity(entity, (h) => beforeStart(h, entity, window.from));
  out.words = wordsOf(out);
  return out;
}

/** read: what the Books screen says now, the start day and the bills before it that the opening balances carry */
async function status(entity) {
  const setting = await hooks.isOn(entity);
  if (!setting) return { enabled: false };
  const startDay = setting.enabled_at ? hooks.dayOf(setting.enabled_at, setting) : null;
  const from = setting.enabled_at ? new Date(setting.enabled_at).toISOString() : null;
  const before = from ? await withEntity(entity, (h) => beforeStart(h, entity, from)) : 0;
  const words = before ? wordsOf({ start_day: startDay, before_start: before, posted: 0, waiting: 0 }) : startDay ? 'Your books start on ' + startDay + '.' : '';
  return { enabled: true, start_day: startDay, before_start: before, words };
}

module.exports = { run: runBackfill, status, judgeStartDay, startGate, wordsOf, MOVE_IN_PRIOR_YEARS, refuse, earliestMoveInDay, moveInStartPlan, moveInStartAnswer, lowerForMoveIn };
