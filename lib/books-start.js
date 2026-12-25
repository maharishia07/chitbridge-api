'use strict';
/**
 * lib/books-start.js — THE BOOKS' START: the one day every period reader asks (PATTERN-A, walk 2 Dec 2026, W-11 · W-13 · W-15 and the comparatives).
 * OWNER     cb-accounting
 * RISK      money
 * MOVEIN-GAP-1: the floor is the EARLIER of live_from and moved_in_until (the day after the last moved-in journal, lib/books-movein-floor).
 * OWNS      isOutside · markOutside · outsideWords (MOVEIN-PAST-YEAR-2: the ONE "handled outside ChitBridge" reader over the live floor) · owedDataFromOf (the owed-from day before the floor) · startDay (pure) · startOf · owedFromOf (RW-05: the day no return is owed before) (reads the months and the setting) · isBefore · monthsFrom · outsideReturns · addOutsideRow (the To do row) · returnDueNext + addReturnDue (W-14: the return due next, calm) · refuseBeforeBooks (the BAS close gate)
 * CALLED BY lib/books-todo.js (the overdue BAS, the months to lock, the "before your books" row) · lib/books-period.js taxReturn (the BAS periods: before_books, no $0 close) · lib/books-practice.js (the firm's row)
 *           · routes/books.js GET /bank/statement-files (books_start, so the sign-off grid skips the months before) · lib/books-report-period.js (a comparative before the start says so)
 * CARD      14-accounting/gst-returns
 * FLOW      books_setting.enabled_at (the shop's day) + the first month holding an entry → the EARLIER of the two = the day the books start → a period or month whose last day is before it is "before your books"
 * ⭐ "THE BOOKS' START" = the earlier of (the day the books were switched on, the first day of the first month that holds an entry). The old rule read only the entries: a shop switched on today with nothing posted had NO start,
 *   so every period from the financial year's first day was "overdue", closable at $0 and asked for a sign-off. A period wholly before the start is "before your books" (handled outside): never overdue, never closable at nil,
 *   never a sign-off gap. The ledger's first day (books.ledgerStart, the START OF THE FINANCIAL YEAR it was switched on in) is a different thing — it only says how far back a typed date may go.
 */
const isoDay = (day) => require('./books-engines').ymd(day);

/** the day the books were switched on, the shop's day (books-hooks.dayOf over books_setting.enabled_at); null = not switched on / not known */
const switchedOnDay = (setting) => (setting && setting.enabled_at ? require('./books-hooks').dayOf(setting.enabled_at, setting) : null);

/**
 * MOVEIN-PAST-YEAR-1: THE LIVE FLOOR. A move-in that lowered enabled_at (books-backfill.lowerForMoveIn) kept the day the shop's OWN books began in books_setting.live_from (b938). Everything
 * wholly before it is "handled outside": no return owed, no sign-off gap, no "lock these months" to-do, no bank line offered on top of the imported journals. The DATA start (startOf: comparatives,
 * balance-sheet earlier columns, the opening) is untouched and moves earlier with the journals. null = nothing was moved in.
 */
const liveFloorDay = (setting) => {
  if (!setting || !setting.live_from) return null;
  const dayOf = (stamp) => require('./books-hooks').dayOf(stamp, setting);
  return [dayOf(setting.live_from), setting.moved_in_until ? dayOf(setting.moved_in_until) : null].filter(Boolean).sort()[0]; /* MOVEIN-GAP-1: the day AFTER the last moved-in journal, never later than the switch-on day */
};
/** the later of a start day and the live floor (a day with no floor stays as it is) */
const floorOf = (day, setting) => [day, liveFloorDay(setting)].filter(Boolean).sort().pop() || null;
/** an owed-from answer ({ day, ground }) raised to the live floor, ground 'moved_in' when the floor won */
function owedWithFloor(owed, setting) {
  const floor = liveFloorDay(setting);
  return floor && (!owed || !owed.day || floor > owed.day) ? { day: floor, ground: 'moved_in' } : owed;
}

/**
 * startDay(setting, firstEntryMonth) → 'YYYY-MM-DD' | null: the earlier of the switch-on day and the first day of the first month holding an entry (booksLockLine's books_start); null when neither is known.
 * A shop that posted an entry dated in July and switched on in December starts in July: its books hold something for that quarter.
 */
function startDay(setting, firstEntryMonth) {
  const switched = switchedOnDay(setting),
    monthStart = firstEntryMonth && firstEntryMonth.start_date ? isoDay(firstEntryMonth.start_date) : null;
  /* W-52: the month is only a stand-in for the day; entries in the switch-on month itself (an opening saved on the start day) never move the start earlier than the day the owner chose */
  if (switched && monthStart && monthStart.slice(0, 7) >= switched.slice(0, 7)) return switched;
  return [switched, monthStart].filter(Boolean).sort()[0] || null;
}

/** the months' entry counts: asked once while a read-only caller keeps its reads (books-credit-waits.withKeptReads: a return asks the books' start from several places), every time otherwise */
const figuresOf = (store, handle, entity) => require('./books-credit-waits').keptRead(handle, 'periodFigures|' + entity, () => store.periodFigures(handle, entity, null));

/** startOf(handle, entity, setting, rows?, figures?) → the books' start day: reads the month rows and their entry counts unless the caller already holds them */
async function startOf(handle, entity, setting, rows, figures) {
  const store = require('./books-store'),
    months = rows || (await store.periods(handle, entity, null));
  return startDay(setting, require('./books-month-advice').booksLockLine(months, figures || (await figuresOf(store, handle, entity))).books_start);
}

/**
 * owedFromOf(handle, entity, setting, rows?, figures?) → the day NO RETURN is owed before (RW-05, walk 10 Dec round 4): the books' start (startOf), or later when the owner gave a registration day or, while the books hold no entry at all,
 * the day the shop was created here (books-return-registration.registrationDayIn): a business set up today with its books backdated to 1 Jul has no Q1 to be late for. A shop WITH entries is owed from them, as before.
 * The BAS list (GET /returns), the Year close, the cash plan, the owner's To do and Home all read THIS day, so every screen agrees; the sign-off grid, the opening and the comparatives keep startOf.
 */
/** owedFromIn(setting, firstEntryMonth, governance) → { day, ground: 'books' | 'registered_on' | 'created' } | null, pure: the firm's row holds the three already in its one statement (governance = { registered_on, created }) */
function owedFromIn(setting, firstEntryMonth, governance) {
  const registration = require('./books-return-registration');
  return owedWithFloor(registration.owedFromGround(startDay(setting, firstEntryMonth), registration.registrationIn(governance, !!firstEntryMonth)), setting);
}
async function owedDataFromOf(handle, entity, setting, rows, figures) {
  const store = require('./books-store'),
    months = rows || (await store.periods(handle, entity, null)),
    first = require('./books-month-advice').booksLockLine(months, figures || (await figuresOf(store, handle, entity))).books_start,
    registration = require('./books-return-registration');
  return registration.owedFromGround(startDay(setting, first), await registration.registrationOf(handle, entity, !!first)); /* the SQL twin of owedFromIn, BEFORE the live floor: the BAS list shows these periods, read-only (MOVEIN-PAST-YEAR-2) */
}
async function owedFromOf(handle, entity, setting, rows, figures) {
  return owedWithFloor(await owedDataFromOf(handle, entity, setting, rows, figures), setting);
}

/**
 * MOVEIN-PAST-YEAR-2: "HANDLED OUTSIDE ChitBridge", THE ONE READER (Athi 16 Dec, D1). A period or year that ended before the live floor holds the moved-in books: it is SHOWN, read-only, with its figures, and never owed, locked, reconciled or closed here.
 * Every screen asks isOutside(end, setting); the floor itself is liveFloorDay. No floor (nothing moved in) = nothing is outside.
 */
const isOutside = (end, setting) => {
  const floor = liveFloorDay(setting);
  return !!floor && !!end && isoDay(end) < floor;
};
/** the return periods with `handled_outside: true` on those wholly before the live floor */
const markOutside = (periods, setting) => (periods || []).map((item) => (isOutside(item.end, setting) ? Object.assign({}, item, { handled_outside: true }) : item));
/** Athi 16 Dec: screens never name the product; the one sentence, in ONE place (the web holds the label "Handled in your earlier system") */
const OUTSIDE_WORDS = 'These periods were kept and lodged before you moved here. Their figures are shown for reference.';
/** the one plain sentence saying why (the Year close, the BAS list and the To do say these words); null when nothing is outside */
function outsideWords(setting) {
  return liveFloorDay(setting) ? OUTSIDE_WORDS : null;
}

/** startOf raised to the live floor: the day the shop's own books begin for months, sign-offs and bank lines (the data start stays startOf) */
async function liveStartOf(handle, entity, setting, rows, figures) {
  return floorOf(await startOf(handle, entity, setting, rows, figures), setting);
}

/** is a period (or month) that ends on `end` wholly before the books start; no start known → never before */
const isBefore = (end, start) => !!start && !!end && isoDay(end) < String(start);

/** the month rows marked `before_books` against the start day: the ONE marking (books.markBeforeBooks reads a day too) */
const monthsFrom = (rows, start) => require('./books-month-advice').markBeforeBooks(rows, start);

/**
 * outsideReturns(handle, entity, pack, start, shopDay) → the return periods of this financial year that ended before the books start and that the shop owed (not before its registration day): not overdue, not closable at nil.
 * Only a pack that LISTS them: returns.outside_rows (AU 1.0.4), the periods are the pack's own first frequency (returns.frequencies[0]); a pack without it lists none (AE, NZ, IN), and no country is named here (W-18 round, 2 Dec 2026). The To do names them once, with the start, and offers the way in.
 */
async function outsideReturns(handle, entity, pack, start, shopDay) {
  if (!start || !pack || !pack.returns || !pack.returns.outside_rows) return [];
  const table = require('./books-period').periodsOfYear(pack, require('./books-engines').packs().fiscalYearOf(shopDay, pack), (pack.returns.frequencies || [])[0]); /* FIN-174: the one period table */
  if (!table.ok) return [];
  const registered = await require('./books-return-registration').registrationDayOf(handle, entity, true);
  return table.periods.filter((item) => isBefore(item.end, start) && (!registered || String(item.end) >= registered));
}
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** RW-05: the sentence names the ground owedFromOf picked, never a second calculation: the owner's GST registration day, the day the shop was set up here, or (default) the books start */
const groundWords = (ground, taxWord) => (ground === 'moved_in' ? 'Your own books go live on' : ground === 'registered_on' ? 'You registered for ' + (taxWord || 'tax') + ' on' : ground === 'created' ? 'You set this shop up here on' : 'Your books start on');
/** the To do row "books_start_outside" (W-11): names the start, the periods before it and the two ways forward (lodged outside: leave it · bring the figures in: the opening balances) */
function addOutsideRow(addRow, outside, start, form, ground, taxWord) {
  if (!outside || !outside.length || !start) return;
  const names = outside.map((item) => item.label).join(', '),
    many = outside.length > 1;
  addRow(
    'books_start_outside',
    outside.length,
    groundWords(ground, taxWord) + ' ' + Number(start.slice(8, 10)) + ' ' + MONTH_NAMES[Number(start.slice(5, 7)) - 1] + ' ' + start.slice(0, 4) + ', so ' + form + ' ' + names + (many ? ' are' : ' is') + (ground === 'registered_on' || ground === 'created' || ground === 'moved_in' ? ' before that' : ' before your books') + '. Nothing is owed here for ' + (many ? 'them' : 'it') + ': if you lodged outside ChitBridge, leave it. To have those figures here, bring them in as opening balances.',
    { label: 'Bring the figures in', screen: 'opening', call: 'POST /api/books/opening' },
    outside.map((item) => ({ period: item.period, label: item.label, start: item.start, end: item.end }))
  );
}
/** the close gate (W-13): a return period wholly before the books' start is handled outside; closing it would record a nil return the shop never made — refused in words, with the way in */
async function refuseBeforeBooks(handle, entity, setting, span, verb) {
  const begin = await liveStartOf(handle, entity, setting);
  if (!isBefore(span.end, begin)) return;
  throw Object.assign(new Error(span.label + ' is before your books start (' + begin + '), so there is nothing here to ' + verb + '. If you lodged it outside ChitBridge, leave it. To have its figures here, bring them in as opening balances.'), { code: 'BEFORE_BOOKS_START', refused: true });
}

/** the overdue returns AND the books' start they were read against (a period wholly before it is never overdue), from ONE read of the months: the owner's To do and Home ask this */
async function overdueAndStart(handle, entity, setting, pack, shopDay) {
  const store = require('./books-store'),
    returns = require('./return-overdue'),
    rows = await store.periods(handle, entity, null),
    states = await require('./books-period').returnStatesFor(handle, entity, setting, rows),
    owed = await owedFromOf(handle, entity, setting, rows),
    start = owed.day,
    closes = new Set();
  for (const state of states.values()) for (const period of state.periods || []) if (period.closed) closes.add(period.period);
  /* NW-12: the BAS page's own two answers: a shop that SAID it is not registered owes no return (country-setup.registrationOf, the rule taxReturn reads), and the periods are the owner's held frequency (monthly or quarterly) */
  const periodRules = require('./books-period-state');
  const registration = await periodRules.registrationHeld(handle, entity);
  const held = registration === 'unregistered' ? {} : await periodRules.heldAnswersInto(handle, entity, pack, {});
  const { closedOf, overdue } = returns.returnsOwed(pack, shopDay, { rows, start, registration, held, closes }); /* ACC-588: the SAME answer the firm's row reads; W-14's due-next row reads closedOf */
  return { start, ground: owed.ground, overdue, closedOf };
}

/** W-14: the return due next and not yet overdue (return-overdue.dueNext on the shop's held period table, the SAME closed rule as the overdue row); null for a pack with no books-read return (the read is skipped) */
async function returnDueNext(handle, entity, pack, shopDay, closedOf, booksStart) {
  const returns = require('./return-overdue');
  if (!returns.asksReturns(pack)) return null;
  return returns.dueNext(pack, shopDay, await require('./books-cashflow-return').heldQuery(handle, entity, pack), closedOf, booksStart);
}
/** W-14 (walk 2 Dec, Athi): the calm To do row "return_due": which period, its due day and the days left; it opens the same return screen as the overdue row */
function addReturnDue(addRow, next) {
  if (!next) return;
  const left = next.days_left === 0 ? 'today' : next.days_left === 1 ? 'tomorrow' : 'in ' + next.days_left + ' days',
    dueWords = Number(next.due.slice(8, 10)) + ' ' + MONTH_NAMES[Number(next.due.slice(5, 7)) - 1] + ' ' + next.due.slice(0, 4);
  addRow(
    'return_due',
    1,
    next.form + ' ' + next.label + ' is due ' + dueWords + ' (' + left + ')' + (next.ended ? '. The period has ended: prepare it, and close the period once it is lodged.' : '. Close the period once it is lodged.'),
    { label: 'Open ' + next.form, screen: 'gstclose', call: 'POST /api/books/gst/close' },
    [{ period: next.period, label: next.label, due: next.due, days_left: next.days_left }]
  );
}

/** the period codes a tax close of this pack's return names */
function closesOf(refs, pack) {
  const head = 'gstclose:' + ((pack.returns && pack.returns.id) || '') + ':';
  return new Set((refs || []).filter((ref) => String(ref).startsWith(head)).map((ref) => String(ref).slice(head.length)));
}

/** ACC-588: the day a client read by a firm owes returns from (RW-05: the SAME day the owner's To do reads), or undefined when nothing says */
const owedDayOfRow = (row) => (owedFromIn(Object.assign({}, row.setting, { timezone: (row.identity || {}).timezone }), row.books_start, row.gov) || {}).day;

/** ACC-588: a per-client row (books-store-sql.returnFactsColumns) → { start, registration, held, closes } for return-overdue.returnsOwed, or null when the books name no country */
function returnFactsOf(row) {
  const setting = row && row.setting;
  if (!setting || !setting.country) return null;
  const pack = require('./books').packOf(setting),
    identity = row.identity || {},
    said = (row.gov || {}).tax_registration || null;
  return {
    start: owedDayOfRow(row),
    registration: require('./country-setup').registrationOf({ country: identity.country, number: identity.gstn, scheme: identity.reg_type, tax_registration: said }),
    held: require('./country-asks').returnQueryOf(said ? said.asked : null, {}, pack),
    closes: closesOf(row.close_refs, pack)
  };
}

module.exports = { returnFactsOf, owedDayOfRow, isOutside, markOutside, outsideWords, owedDataFromOf, liveFloorDay, floorOf, owedWithFloor, liveStartOf, owedFromOf, owedFromIn, returnDueNext, addReturnDue, overdueAndStart, startDay, startOf, isBefore, monthsFrom, switchedOnDay, outsideReturns, addOutsideRow, refuseBeforeBooks };
