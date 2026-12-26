'use strict';
/**
 * lib/books-needs.js — WHO NEEDS YOU, AND WHY (W15-114/115/116): the ONE list of reasons a bill or an entry wants the owner, counted on the server.
 * OWNER     cb-finance
 * RISK      money
 * OWNS      KINDS · ACTION · reasonsOf(bill) (a bill's reasons, in the order they matter; a hold and a missing tax invoice are BOTH kept, the web shows one chip + n) · partyNeeds(handle, e, req, ctx, bills) (reasons by bill ref + the same counts by party) · sumNeeds(list) · openMarks(handle, e, req) (the open marks, one read)
 * CALLED BY routes/books.js GET /dues (the Needs column + the header line) · lib/books-party-bills.js (the Needs you tab, a why-chip and ONE action per bill) · routes/books.js GET /attention (the open queries; the ⚑ Needs you count of the Day book)
 * FLOW      open bills (the netted ones, with their entry ids) ──▶ the flag (books-evidence.flaggedAmong — the Day book's own rule asked of THESE entries) + the open marks (review-mark.openList, ONE read) + the bill's own figures (disputed, no due date, days late from billBands)
 *           ──▶ reasonsOf ──▶ a count per party and per kind, and the reasons of each bill
 * CARD      16-finance/collections-and-dues
 * ⭐ ONE SOURCE: /dues (the Needs column), the party's Needs you tab and the Day book's ⚑ count read THIS file; none of them counts a reason itself. Nothing is decided here: the flag is the pack's, the age is books-engines.billBands, a hold and a query are the reviewer's marks.
 * ⭐ A reason is a fact about a bill, never an instruction: ACTION names the ONE button the web may offer for it; nothing posts by itself.
 */
const Evidence = require('./books-evidence');
const { sumKeyed } = require('./books-keyed-sum');

/** the reasons, in the order they matter (the first is the bill's WHY) */
const KINDS = ['disputed', 'query', 'held', 'overridden', 'no_tax_invoice', 'no_terms', 'overdue'];
/** the ONE action a reason offers (the web's words: Answer · Release · Attach · Set terms · Pay / Receive) */
const ACTION = { disputed: 'answer', query: 'answer', held: 'release', overridden: 'accept', no_tax_invoice: 'attach', no_terms: 'terms', overdue: 'pay' };

/** the reasons a bill wants you, in the order they matter, each with the test that raises it (a hold and the tax-invoice flag are both kept) */
const REASON_RULES = [
  ['disputed', (bill) => !!bill.disputed],
  ['query', (bill, mark) => mark.class === 'open' && mark.asked !== false], /* FW4-07: an answered Query waits for the checker; it is not the owner's reason any more */
  ['held', (bill, mark) => mark.class === 'hold' || mark.kind === 'on_hold'],
  /* FIN-126: the owner overrode the auditor's hold and it waits for the auditor (Accept = Checked, or Raise again). Counted for EVERY seat (one figure); the page offers Accept only where the mark's own actions.set_kinds / set says the reader may */
  ['overridden', (bill, mark) => mark.kind === 'overridden'],
  ['no_tax_invoice', (bill) => bill.evidence_flag === 'no_tax_invoice'],
  ['no_terms', (bill) => !!bill.no_terms],
  /* ACC-412 (30 Nov): a payable with no terms is due on its bill date: it carries BOTH reasons (no_terms = the cause, overdue = the state); the flag is billBands' `overdue` */
  ['overdue', (bill) => (bill.overdue != null ? !!bill.overdue : !bill.no_terms && Number(bill.days_overdue) > 0)]
];
/** a bill's reasons from what is known of it: { owed_minor, disputed, no_terms, overdue, days_overdue, evidence_flag, mark } → [kind] (a hold and the tax-invoice flag are both kept: Release stays offered, the web shows one chip and +n) */
function reasonsOf(bill) {
  if (!bill || !(Number(bill.owed_minor) > 0)) return [];
  const mark = bill.mark || {};
  return REASON_RULES.filter(([, applies]) => applies(bill, mark)).map(([kind]) => kind);
}

/**
 * the reason THIS seat can do something about, with its one action → { why, action }; both null when none is left. `overridden` waits for the seat that checks (review-mark.seatChecks): any other seat gets the next reason
 * (an overdue bill keeps its Pay) while `reasons` still names them all.
 */
function turnOf(reasons, mayCheck) {
  const why = reasons.find((kind) => kind !== 'overridden' || mayCheck) || null;
  return { why, action: why && ACTION[why] };
}

/** one mark as the reasons read it (the shape both reads of the open marks answer) */
/** `mayCheck` = the seat that checks (review-mark.seatChecks); `asked` = this open Query waits on THIS seat (review-mark.askedOf, the one turn rule: a Query the owner has answered waits for the checker, not the owner) */
const markRow = (mark, date, mayCheck) => ({ subject_id: String(mark.subject_id), class: mark.class, kind: mark.kind, posting_date: date, waiting_on: mark.waiting_on, asked: require('./review-mark').askedOf(mark, mayCheck) });

/** the open marks (a query or a hold) of THESE entries, ONE read per MAX_IDS: marksFor is the latest mark per entry; only open and hold count, the rule openList lists by (a cleared or removed mark raises nothing), plus the one clear word that still waits for the reviewer (FIN-126 overridden; openList does not list it: its Needs-you reason lives on the bill rows only) */
async function openMarksOf(handle, e, req, ids) {
  const Mark = require('./review-mark'), ctx = require('./mark-door').ctxOf(req), mayCheck = Mark.seatChecks('acc.audit', ctx), open = [];
  for (let at = 0; at < ids.length; at += Mark.MAX_IDS) {
    const got = await Mark.marksFor(handle, 'acc.audit', e, ids.slice(at, at + Mark.MAX_IDS), ctx);
    Object.values(got.marks).filter((mark) => mark && (['open', 'hold'].includes(mark.class) || mark.kind === 'overridden')).forEach((mark) => open.push(markRow(mark, null, mayCheck)));
  }
  return open;
}

/**
 * the open marks of the books (queries and holds), ONE read under a savepoint; null while marking is not switched on or cannot be read — a mark that fails never fails the count.
 * `ids` given (FIN-125/126: the page entries; posting_date is null on this path, nothing reads it) = only those entries are read, never the shop whole mark list; without it, every open mark of from..to (the Day book's count, the year-close warning).
 */
async function openMarks(handle, e, req, from, to, ids) {
  if (!(await require('./schema').hasTable('review_mark'))) return null;
  await handle.query('SAVEPOINT needs_marks');
  try {
    const mayCheck = require('./review-mark').seatChecks('acc.audit', require('./mark-door').ctxOf(req));
    const rows = ids ? await openMarksOf(handle, e, req, ids) : (await require('./review-mark').openList(handle, 'acc.audit', e, require('./mark-door').ctxOf(req), { from, to })).open.map((mark) => markRow(mark, require('./books-engines').ymd(mark.posting_date), mayCheck));
    await handle.query('RELEASE SAVEPOINT needs_marks');
    return rows;
  } catch (err) {
    await handle.query('ROLLBACK TO SAVEPOINT needs_marks').catch(require('./logger').orElse('needs: the rollback after the marks read failed', undefined));
    require('./logger').fellBack('needs: the open marks could not be read, the list is counted without them', err);
    return null;
  }
}

/** the flag of these entries, under a savepoint: a read that fails is logged and leaves the flags uncounted, it never fails the list the count sits on (the marks do the same) */
async function flaggedSafely(handle, e, ctx, ids) {
  if (!ids.length) return [];
  try {
    await handle.query('SAVEPOINT needs_flag');
    const found = await Evidence.flaggedAmong(handle, e, { pack: ctx.pack, cur: ctx.cur }, ids);
    await handle.query('RELEASE SAVEPOINT needs_flag');
    return found.map(String);
  } catch (err) {
    await handle.query('ROLLBACK TO SAVEPOINT needs_flag').catch(require('./logger').orElse('needs: the rollback after the flag read failed', undefined));
    require('./logger').fellBack('needs: the tax-invoice flag could not be read, the bills are counted without it', err);
    return [];
  }
}

const empty = () => ({ parties: 0, bills: 0, disputed: 0, query: 0, held: 0, overridden: 0, no_tax_invoice: 0, no_terms: 0, overdue: 0, overdue_minor: 0 });

/**
 * partyNeeds(handle, e, req, ctx, bills) — bills: [{ ref, party, entry_id, owed_minor, disputed, no_terms, days_overdue }] (the OPEN ones); ctx = { pack, cur, supplier: boolean (the tax-invoice flag is a purchase-side fact) }.
 * → { reasons: Map(ref → [kind]), by_party: Map(party → { bills, <kind>: n …, overdue_minor }) }
 */
async function partyNeeds(handle, e, req, ctx, bills) {
  const ids = [...new Set(bills.map((bill) => bill.entry_id).filter(Boolean).map(String))];
  const flagged = new Set(ctx.supplier ? await flaggedSafely(handle, e, ctx, ids) : []);
  const marks = ids.length ? await module.exports.openMarks(handle, e, req, null, null, ids) : null;
  const markOf = new Map((marks || []).map((mark) => [mark.subject_id, mark]));
  const reasons = new Map(),
    byParty = new Map(),
    lists = bills.map((bill) => {
      const entry = bill.entry_id ? String(bill.entry_id) : null;
      const list = reasonsOf(Object.assign({}, bill, { evidence_flag: entry && flagged.has(entry) ? 'no_tax_invoice' : null, mark: entry ? markOf.get(entry) || null : null }));
      reasons.set(bill.ref, list);
      return list;
    });
  bills.forEach((bill, at) => {
    const list = lists[at];
    if (!list.length) return;
    const row = byParty.get(String(bill.party)) || byParty.set(String(bill.party), { bills: 0, overdue_minor: 0 }).get(String(bill.party));
    row.bills += 1;
    list.forEach((kind) => (row[kind] = (row[kind] || 0) + 1));
  });
  overdueByParty(bills, lists).forEach((minor, party) => (byParty.get(party).overdue_minor = minor)); /* a party with an overdue bill has a row: its bill raised the reason */
  return { reasons, by_party: byParty };
}

/** FIG-OVERDUE · the ONE statement of "the overdue money of a party": Map party → the sum of owed_minor of its bills whose reason list (reasonsOf, never a second test of bill.overdue) holds 'overdue'. `lists[i]` is the reason list of `bills[i]`. */
function overdueByParty(bills, lists) {
  const out = new Map();
  bills.forEach((bill, at) => {
    if (!(lists[at] || []).includes('overdue')) return;
    const party = String(bill.party);
    out.set(party, (out.get(party) || 0) + Number(bill.owed_minor));
  });
  return out;
}

/** the page's header line: parties that need you and each kind's number of bills, over the rows given (each row's `needs`, or none) */
function sumNeeds(rows) {
  const needsOf = (row) => (row && row.needs && row.needs.bills ? row.needs : null);
  const sums = sumKeyed(rows, ['bills', ...KINDS, 'overdue_minor'], needsOf); /* the ONE fold (lib/books-keyed-sum) */
  return Object.assign(empty(), sums, { parties: (rows || []).filter((row) => needsOf(row)).length });
}

/**
 * P-04 · THE ONE "NEEDS YOU" READ over a range (the Day book strip, /attention, To do and Home all read it): Evidence.attentionIn is the one counter
 * (needs = no tax invoice or an open query, by day; quiet = no file / no source, shown never counted as an ask) and `queryIds` below is the one
 * read of the open queries (class 'open' only), so a count and its per-day split never come from two places.
 * → attentionIn's answer { from, to, total, no_tax_invoice, no_file, no_source, open_queries, needs, needs_by_day, quiet, quiet_by_day } (+ the entries behind `kind`)
 */
async function rangeNeeds(handle, e, req, ctx, from, to, kind, pg) {
  const asked = { pack: ctx.pack, cur: ctx.cur };
  const queryIds = async (h, first, last) => {
    const open = await module.exports.openMarks(h, e, req, first, last); /* the marks module's own read, one place (W15-116): null = marking is off or unreadable, the queries stay uncounted */
    if (open) asked.queriesAre = require('./review-mark').seatChecks('acc.audit', require('./mark-door').ctxOf(req)) ? 'answered' : undefined; /* the words of the count: the checker counts answered Queries */
    return open && open.filter((mark) => mark.class === 'open' && mark.asked !== false && mark.posting_date >= first && mark.posting_date <= last).map((mark) => mark.subject_id); /* FW4-07: only the Queries that wait on THIS seat (the owner: unanswered; the checker: answered) */
  };
  asked.queryIds = queryIds;
  return Evidence.attentionIn(handle, e, asked, from, to, kind, pg);
}
/** rangeNeeds under a savepoint: a read that fails is logged and answers null (the Day book keeps its page, the needs keys are left out), as books-todo evidenceCounts does */
async function rangeNeedsSafely(handle, e, req, ctx, from, to) {
  await handle.query('SAVEPOINT daybook_needs');
  try {
    const counted = await rangeNeeds(handle, e, req, ctx, from, to);
    await handle.query('RELEASE SAVEPOINT daybook_needs');
    return counted;
  } catch (err) {
    await handle.query('ROLLBACK TO SAVEPOINT daybook_needs').catch(require('./logger').orElse('daybook: the rollback after the needs read failed', undefined));
    require('./logger').fellBack('daybook: the needs could not be read, the page is sent without them', err);
    return null;
  }
}
/**
 * W-21/W31 · "COUNTER DAY NOT CLOSED" is one more thing that needs you, from the Till's own reader (books-missed-close.unclosedDaysBefore, which asks waitingWalkIns, the one reader To do's cash_bills_waiting uses): each counter
 * whose walk-in day BEFORE today has cash bills and no close (a MISSED close, never a counter still trading today) is ONE item on its day. It joins `needs` and `needs_by_day` here and nowhere else, and is listed as `day_close` [{ counter, day, bills }] so the strip can name it.
 * Read outside the open transaction (waitingWalkIns opens its own). Only the days in [from, to] are kept.
 */
async function withDayClose(e, setting, attention, from, to) {
  const shopDay = require('./shop-clock').today(setting);
  const missed = (await require('./books-missed-close').unclosedDaysBefore(e, setting, shopDay)).filter((item) => item.day >= from && item.day <= to);
  if (!missed.length) return Object.assign({}, attention, { day_close: [] });
  const needsByDay = Object.assign({}, attention.needs_by_day);
  for (const item of missed) needsByDay[item.day] = (needsByDay[item.day] || 0) + 1;
  return Object.assign({}, attention, { needs: attention.needs + missed.length, needs_by_day: needsByDay, day_close: missed });
}
/**
 * "Nothing waiting on you" as ONE boolean (never a count the screen judges): no to-do row (books-todo.todo) and no ask in the range (rangeNeeds.needs).
 * The Day book, To do and Home read this one function; none of them tests a list of kinds itself.
 */
/* To do's cash_bills_waiting row is a counter still trading TODAY: normal, not a thing that needs you (a missed close is in `needs`) */
const nothingWaiting = (todoRows, attention) => !(todoRows || []).some((row) => row.kind !== 'cash_bills_waiting') && !(attention && attention.needs);

/**
 * the answer of "nothing waiting" for ONE seat: the to-do rows (the /todo route's own seat rule) + the range's asks, through nothingWaiting. The Day book (daybookKeys) asks THIS; `attention` is rangeNeeds' answer (withDayClose'd), read by the caller.
 * Read outside the open transaction: todo opens its own.
 */
async function nothingWaitingFor(e, req, setting, attention) {
  return nothingWaiting(await todoRowsFor(e, req, setting), attention);
}
/** the To do rows for ONE seat, by the /todo route's own seat rule (the one place the seat arguments are made) */
async function todoRowsFor(e, req, setting) {
  const seat = require('./books-approval').isBookkeeperSeat(req) ? (req.identity && req.identity.identity_id) || null : null;
  return require('./books-todo').todo(e, setting, undefined, seat, require('./owner').isOwner(req), await lateAskFor(req, setting), req);
}
/** FW2-03: what the To do needs to read the customers' late money INSIDE its own transaction (todo reads it with the handle it already holds: no extra trip, books-todo-late-dues); null for a seat that may not read money */
async function lateAskFor(req, setting) {
  return !setting || !setting.enabled || (await require('./seat-cut').noMoney(req)) ? null : { req, setting };
}
/**
 * GET /todo?count=1 → { rows, nothing_waiting }: the SAME todo() call as the list, answered small (Home's Accounts card asks this, never the list).
 * rows = the list's own length (the list's length); nothing_waiting = nothingWaiting over those rows, so a count of 1 can still be 'nothing waiting' (a shop trading today). The evidence gaps are rows of the list, so no second attention read is made.
 */
async function todoCountFor(e, req, setting) {
  const rows = await todoRowsFor(e, req, setting);
  return { rows: rows.length, nothing_waiting: nothingWaiting(rows, null) };
}

/**
 * the keys GET /daybook adds from the one needs read: needs · needs_by_day · quiet · quiet_by_day always; `day_close` (its items are inside `needs`) and `nothing_waiting` only when the strip asks (?waiting=1, once per screen open: the to-do rows and the per-counter day read cost trips, never paid per page).
 * `attention` is rangeNeeds' answer read inside the page's transaction; the counter day not closed and the to-do rows are read here, outside it.
 */
async function daybookKeys(e, req, attention, from, to, waitingAsked) {
  const counted = waitingAsked ? await withDayClose(e, req.books, attention, from, to) : attention; /* cb-speed: the per-counter day read runs only when the strip asks (?waiting=1, once per screen open), never on every page */
  const keys = { needs: counted.needs, needs_by_day: counted.needs_by_day, quiet: counted.quiet, quiet_by_day: counted.quiet_by_day, day_close: counted.day_close };
  if (!waitingAsked) return keys;
  return Object.assign(keys, { nothing_waiting: await nothingWaitingFor(e, req, req.books, counted) });
}

/**
 * Home's Accounts card state: the SAME boolean (nothingWaiting), fed with what the card already read (no second read, no to-do pipeline: the card is held to 2 trips; the To do's own count is asked by the page after it paints: GET /todo?count=1, todoCountFor, so Home's Do first and the To do show one count). The rows stand for the to-do rows the card has counts for
 * (the supplier-bill waiting list · an overdue return · the evidence gaps); `gaps` is the year-so-far attention read (null = it could not be read: the card then says nothing, never "all done").
 * → { nothing_waiting: true | false | null, state: 'in_use' | 'needs_you' | undefined }
 */
function cardState(waiting, overdue, gaps) {
  if (!gaps) return { nothing_waiting: null, state: undefined };
  const quiet = (gaps.no_tax_invoice || 0) + (gaps.no_file || 0) + (gaps.no_source || 0) + (gaps.open_queries || 0); /* sum-ok: a count of evidence gaps, not money */
  const rows = [waiting && { kind: 'waiting' }, overdue && { kind: 'return_overdue' }, quiet && { kind: 'evidence_gaps' }].filter(Boolean);
  const nothing = nothingWaiting(rows, gaps);
  return { nothing_waiting: nothing, state: nothing ? 'in_use' : 'needs_you' };
}

/** FW4-07 · the ONE wording of the open-query count, by whose turn it counts (the gaps' `queries_are`: 'open' = waits on the owner; absent = the owner's turn; 'answered' = the owner has replied, the checker is asked): the To do row and the Home card both read it */
const QUERY_WORDS = { open: { todo: 'with an open query', one: 'open query', many: 'open queries' }, answered: { todo: 'answered: check it', one: 'answered query to check', many: 'answered queries to check' } };
const queryWordsOf = (gaps) => QUERY_WORDS[gaps && gaps.queries_are] || QUERY_WORDS.open;

module.exports = { queryWordsOf, KINDS, ACTION, reasonsOf, turnOf, partyNeeds, sumNeeds, overdueByParty, openMarks, empty, rangeNeeds, rangeNeedsSafely, withDayClose, nothingWaiting, nothingWaitingFor, todoRowsFor, todoCountFor, daybookKeys, cardState };
