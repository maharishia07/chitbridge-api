'use strict';
/**
 * lib/books-movein.js — the move-in doors' shared reads: what the body says (kind, source, side, date, file), where the books come from, and the plan for a confirmed file.
 * OWNS      moveInBody · moveInOrigin · moveInPlan · moveInShut (no route, no state)
 * CALLED BY routes/books.js (POST /move-in/preflight, /preview, /import)
 * FLOW      moveInBody(req) -> moveInLib.readFile + the owner's choices -> moveInPlan(req, db): the world read once, then the pure dry run (lib/move-in)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
const moveInLib = require('./move-in');
const booksLib = require('./books');
const auth = require('../middleware/auth');
const CLOCK = require('./shop-clock');
const { fyStart } = require('./books-daybook');

const ctx = (req) => auth.entityOf(req);
const dateQ = (value, fallback) => require('./books-period').dateGiven(value, null, fallback);
const curOf = (req) => booksLib.curOf(req.books); /* CX2 (A3): the setting's money, else its pack's */
const today = (req) => CLOCK.today(req && req.books); /* the shop's day */

/** the side a file is on: contacts 'auto' | 'supplier' | 'customer'; the open files and the payment links 'payable' | 'receivable'; any other kind none */
function sideOf(kind, body) {
  if (kind === 'contacts') return body.side === 'auto' ? 'auto' /* CON-206: each contact on the list its open files say (lib/move-in-sides) */ : body.side === 'supplier' ? 'supplier' : 'customer';
  if (kind !== 'open_bills' && kind !== 'payment_links') return null;
  return body.side === 'payable' || body.side === 'supplier' ? 'payable' : 'receivable';
}
/** what every move-in door reads from the body: the file (csv | xlsx + sheet / header_row), which export (kind), which system (source), the side, the move date,
 *  ⭐ W1.1b the country the OWNER states the file is from (source_country, two letters — checked against the shop's by lib/move-in-gate, kept in the proof)
 *  and W1.4 their company id when they know it (source_company: QBO realm · Xero organisation · Zoho organization) */
function moveInBody(req) {
  const body = req.body || {};
  const kind = moveInLib.kindOf(body.kind),
    source = moveInLib.sourceOf(body.source);
  const as_at_declared = !!dateQ(body.as_at, null); /* false = the door read the end as the financial-year start (the plan says so in words) */
  const as_at = dateQ(body.as_at, null) || fyStart(req, today(req));
  const side = sideOf(kind, body);
  return Object.assign(
    { kind, source, side, as_at, as_at_declared, parsed: moveInLib.readFile(body, kind), decisions: body.decisions, client_ref: require('./books-input').clientRef(body.client_ref), sides: side === 'auto' ? require('./move-in-sides').read(body) : null },
    moveInOrigin(body)
  );
}
/** where the owner says the books come from: the country as given (lib/move-in-gate judges it) and their company id, each cut to size or null */
function moveInOrigin(body) {
  const sized = (value, size) => (value == null ? null : String(value).slice(0, size));
  return { source_country: sized(body.source_country, 60), source_company: sized(body.source_company, 80) };
}

/**
 * MOVEIN-PAST-YEAR-1 "books start on": the day the owner asked the books to start on for a general ledger — 'earliest' = the earliest journal day in the file, else a day; null when not asked or another kind.
 */
function askedStartDay(req, moveInRequest, rows) {
  const asked = (req.body || {}).books_start;
  if (moveInRequest.kind !== 'general_ledger' || !asked) return null;
  return asked === 'earliest' ? require('./move-in-ledger').earliestDay(rows) : String(asked);
}

/**
 * the preview's dry run of the start (writes nothing): the answer { current, to, moves, may, why, code, sentence, chits, earliest } the screen shows, and the setting the plan is made with — the shop's own, or (the owner asked, and the gate says yes) a lowered COPY in memory.
 * An asked day the gate refuses is thrown here, in words with its code. → { setting, answer }
 */
async function startDryRun(req, db, moveInRequest, rows) {
  const e = ctx(req),
    backfill = require('./books-backfill'),
    earliest = moveInRequest.kind === 'general_ledger' ? require('./move-in-ledger').earliestDay(rows) : null,
    asked = askedStartDay(req, moveInRequest, rows);
  if (!earliest || !req.books || !req.books.enabled_at) return { setting: req.books, answer: null };
  const said = await backfill.moveInStartAnswer(db, e, req.books, asked || earliest);
  if (asked && !said.answer.may) throw backfill.refuse(said.answer.why, said.answer.code);
  return { setting: asked && said.plan ? said.plan.setting : req.books, answer: Object.assign({ earliest, asked: !!asked }, said.answer) };
}

/**
 * the import's own press for the start (MOVEIN-PAST-YEAR-1): called by the route BEFORE its transaction. The owner must have confirmed the sentence (books_start_confirmed: true); the lowering runs on its OWN handle (lib/books-backfill lowerForMoveIn),
 * then req.books is read again so the import plans and posts against the lowered start. A repeat, or a day that is not earlier, moves nothing.
 */
async function moveInLower(req) {
  const moveInRequest = moveInBody(req),
    e = ctx(req);
  const backfill = require('./books-backfill');
  if (moveInRequest.kind !== 'general_ledger' || !(req.body || {}).books_start) return {};
  if ((req.body || {}).books_start_confirmed !== true) throw backfill.refuse("This moves the day your books start back and cannot be raised later. Confirm it to go on.", 'BOOKS_START_UNCONFIRMED');
  const startDay = askedStartDay(req, moveInRequest, moveInLib.cells(moveInRequest.kind, moveInRequest.parsed, moveInRequest.decisions));
  const moved = await backfill.lowerForMoveIn(e, startDay, req.identity && req.identity.identity_id ? req.identity.identity_id : null);
  if (!moved.moved) return {};
  req.books = await require('../db').withEntity(e, (handle) => booksLib.settingOf(handle, e));
  return { books_start_moved: { from: moved.current, to: moved.to } };
}

const IMPORT_RUNNING = 'IMPORT_RUNNING'; /* the register's code when an import of this shop is already running */
/** one import of a shop at a time (BAS-X3-NONDET-1): a second one is refused at once, nothing written, so a client retry cannot run beside the first (Xero and QuickBooks do the same). */
async function moveInTurn(db, entity) {
  if (await require('./xact-lock').tryLockKey(db, entity, 'move-in-import')) return;
  throw Object.assign(new Error('An import of this shop is still running. Nothing was imported. Wait for it to finish, then send the file again.'), { refused: true, code: IMPORT_RUNNING, status: 409 });
}

/** true for the import door only: a preview (even one that says confirm) never takes the shop's turn and never refuses */
const takesTurn = (req) => /\/move-in\/import\/?$/.test(String((req && (req.path || req.url)) || '').split('?')[0]);

/** the plan for a confirmed file: the world read once (chart · parties · tax ids · phones · products), then the pure dry run */
async function moveInPlan(req, db) {
  const e = ctx(req),
    moveInRequest = moveInBody(req);
  if (takesTurn(req)) await moveInTurn(db, e); /* before any read of the shop's books */
  /* ⭐ ACC-329: the dry run refuses a future date as the import does (a trial balance or open bills post as an opening; lib/books openingDateGate) */
  if (moveInRequest.kind === 'trial_balance' || moveInRequest.kind === 'open_bills') {
    booksLib.openingDateGate(req.books, moveInRequest.as_at);
    await booksLib.openingMonthGate(db, e, req.books, moveInRequest.as_at); /* AP-F-05: a locked month takes no opening either */
  }
  const rows = moveInLib.cells(moveInRequest.kind, moveInRequest.parsed, moveInRequest.decisions);
  const start = await startDryRun(req, db, moveInRequest, rows);
  const setting = start.setting;
  const world = await moveInLib.world(db, e, moveInRequest.kind, setting, { source: moveInRequest.source, side: moveInRequest.side, rows });
  const plan = moveInLib.plan(moveInRequest.kind, {
    source: moveInRequest.source,
    side: moveInRequest.side,
    sides: moveInRequest.sides,
    rows,
    world: world,
    currency: curOf(req),
    as_at: moveInRequest.as_at,
    as_at_declared: moveInRequest.as_at_declared,
    country: setting && setting.country,
    source_country: moveInRequest.source_country,
    country_how: 'stated',
    source_company: moveInRequest.source_company
  });
  if (start.answer) plan.books_start = start.answer;
  await require('./move-in-pay-links').sayAlreadyIn(db, e, plan, moveInRequest, curOf(req)); /* one answer for both doors */
  return { m: moveInRequest, pl: plan, w: world };
}

/**
 * ⭐ AR-F-07 (walk AR, 22 Nov 2026): the preflight asks the SAME shop-side gate the import asks (lib/move-in-gate shopRules, one check) — an AE shop whose every kind is refused by country no longer reads ready:true.
 * → null when the shop's pack takes this kind, else { code, why } (the gate's own code and sentence). The source's country is the owner's word at preview, so it is not judged here.
 */
function moveInShut(req, kind) {
  try {
    require('./move-in-gate').shopRules(req.books && req.books.country, kind);
    return null;
  } catch (e) {
    if (e && e.refused) return { code: e.code, why: e.message };
    throw e;
  }
}

/** the preflight's `ready` and `refusal`: the file's own readiness AND the shop-side gate (one check, moveInShut) */
const moveInReady = (req, kind, fileReady) => {
  const refusal = moveInShut(req, kind);
  return { ready: !!fileReady && !refusal, refusal };
};

/** WHEN the assumed payment links of a general ledger file are planned (ORDER-1220): absent = after this file (today); 'later' = not yet, more files follow; 'last' = this is the last file, plan every contact held back. → { mode } | { bad: sentence } (any other value, or a flag on another kind, is refused, never ignored) */
function linksModeOf(body, kind) {
  const asked = (body || {}).assumed_links;
  if (asked == null) return { mode: null };
  if (kind !== 'general_ledger') return { bad: 'assumed_links only applies to a general ledger file.' };
  return asked === 'later' || asked === 'last' ? { mode: asked } : { bad: "assumed_links must be 'later' (more files follow) or 'last'." };
}

module.exports = { linksModeOf, takesTurn, moveInTurn, IMPORT_RUNNING, moveInBody, moveInPlan, moveInLower, moveInShut, moveInReady };
