// @stage built
// OWNS  /api/books: the ledger's reads and the period-end writes, every refusal a code + a sentence (fail), never a 500 of prose.
// CALLED BY server.js (mounted at /api/books), CB Accounts and CB Finance.
// FLOW  auth → noKey → owner → (the money doors: onceOnly, FIN-63) → on → lib/books-* → the answer; a refusal → fail(res, e)
// CARD 14-accounting/ledger-accounts-day-book-entries-reverse
// @stage-note [BOOKS v2] /api/books — the ledger's reads (day book, ledgers, statement, dues, trial balance, P&L, balance
// @stage-note sheet) and its few writes (payments, manual entries, reversals, month locks, opening, packs). 404 while off.
'use strict';
const { waiting } = require('../lib/not-migrated');
const CLOCK = require('../lib/shop-clock');
const { NOT_A_UUID_WORDS } = require('../lib/knownerr'); const { declaresStatuses } = require('../lib/contract-kit'); const { bulkTurn } = require('../lib/limits');
const { problem } = require('../lib/problem'); // API-STANDARD S1: the one error writer; each answer's old body is frozen in docs/contracts/api-legacy.json
const { schemaValidate } = require('../middleware/validate'); // S9: the request is checked against the route's own schema
const { readsInput } = require('../lib/contract-kit'); /* the one test of whether a route takes input the validator reads */
const { refusalOf, SAID, operationFor, pathsOf } = require('../lib/books-contract'); // the contract (each route's operation) and the ledger's refusal mapper
const logger = require('../lib/logger');
/**
 * routes/books.js — SPEC-books-v2 §5, in the shapes the Ledger screen reads (chitbridge-web public/app/cap-books.js).
 *
 * ⚠️⚠️ SCREENS NEVER CALL THIS "ACCOUNTING". The words are Ledger, Day book, Dues, Statement, Trial balance (Athi).
 * ⭐ 404-QUIET WHILE OFF: every route answers 404 until the shop's switch is on — a shop without the ledger sees no door
 *   (the web probes /health once a session). Only GET /status and POST /enable (the owner's switch) answer while off.
 * ⭐ EVERY READ AND WRITE RUNS AS THE SHOP (withEntity) — the books tables are FORCE RLS.
 * ⭐ WRITES GO THROUGH lib/books.js postEntry (the one writer); the figures come from the engines (CBLedger et al.)
 *   through lib/books-engines.js. This file shapes answers; it computes no balance of its own.
 * ⚠️ OWNER-ONLY, enforced HERE (the screen does not check role): manual entries, reversals, write-offs, month locks
 *   (hard or soft), opening balances, packs, the switch, a new ledger. A co-assist may read and record a payment (the
 *   hat gate still decides whether their hat may write at all).
 * ⚠️⚠️ NO API KEY REACHES THE LEDGER (critic M9, 2026-09-30). The counter sends a chit and calls nothing here, so its key
 *   lost these routes in middleware/auth.js KEY_ROUTES; `noKey` is the second fence on the five that used to be listed.
 * ⭐ A SECOND TAP NEVER RECORDS TWICE (M11): payments, opening balances, write-offs and manual entries take `client_ref`
 *   (unique per shop) — the same ref answers 200 with the FIRST result and `duplicate: true`.
 * Money in and out is *_minor (integer minor units) with the currency beside it.
 */
const express = require('express');
const router = express.Router(); router.use(require('../middleware/books-grant')); /* ACC-176: a request that names a member's books (X-Books-For) is read-only for a live grant; no header, no effect */
const auth = require('../middleware/auth');
const pageLimit = require('../lib/page-limit');
const ListControls = require('../lib/list-controls');
const DUES_ROUTE = 'GET /api/books/dues'; /* the register row of its sort and search: docs/contracts/list-sorts.json */
const DUES_PAGE_DEFAULT = 100,
  DUES_PAGE_MAX = 200; /* PG-1: one page of GET /dues parties (the contract's limit bound is 200) */
const Daybook = require('../lib/books-daybook');
const { WORD, fyStart, sourceOf, traceOf, momentOf, pageQ, cursorOf, partyNames, postedByIn, UUID } = Daybook; // the Day book's readers (a line's source, the page asked for, who posted)
const { withEntity } = require('../db');
const { clientRef } = require('../lib/books-input'); /* the one client_ref reader: over 80 characters is 422, never cut */
const BooksLib = require('../lib/books'), statementNotes = require('../lib/books-statement-notes'), statementLine = require('../lib/books-statement-line');
const { flat, taggedFlat, sched3, bsTagged } = require('../lib/books-bs-shape'); /* the P&L and balance sheet shapes */
const booksEngines = require('../lib/books-engines'); const moneyOps = require('../lib/books-money-ops');
const MonthsRead = require('../lib/books-periods-read'), Store = require('../lib/books-store'), LiveBill = require('../lib/books-live-bill'), LedgerMonths = require('../lib/ledger-months');
const Evidence = require('../lib/books-evidence'); /* the source document and the files held on it, per row (one read per page) */
const Needs = require('../lib/books-needs');
const Dues = require('../lib/books-dues'); /* the ONE dues read: GET /dues and the owner's overview call it (REQ-MIS-SHOWCASE A2) */ /* who needs you, and why: the one list of reasons (W15-114) */
const LedgerRead = require('../lib/books-ledger-read'), StatementRead = require('../lib/books-statement-read'), BsSheet = require('../lib/books-bs-months');
const OtherSide = require('../lib/books-other-side'); /* W15-89b: a ledger line's other side (the entry's other ledger, and the party it names) */
const { marksIn } = require('../lib/mark-embed'); /* MARK & QUERY: the marks of the entries a list serves, in the list's own transaction */
const ctx = (req) => auth.entityOf(req);
/** the schema check of one route (its own operation in lib/books-contract.js), as a list to spread after the gates: a route that takes no input has none */
function checked(route) {
  const operation = operationFor(route);
  return readsInput(operation) ? [schemaValidate(operation)] : [];
}
const { isOwner, isInHouseAccountant, roleGate } = require('../lib/owner'); const booksMay = require('../lib/books-may'); /* REQ-ACTION-GRANT: one predicate per action, read by the gate and by GET /api/books/may */ /* one owner test — the folder inventory's switch reads it too */
const byOf = (req) => (req.identity && req.identity.identity_id) || null; const suspenseCaveat = (handle, e, req, asAt, accountId) => require('../lib/books-suspense').caveatAsAt(handle, e, asAt, (minor) => require('../lib/money-words').moneyWords(minor, curOf(req)), accountId, curOf(req)); /* the sign-off's caveat: what sat in Suspense as at the period end, read from the ledger, never stored */
/** an adviser firm's person acting under a grant: { grant_id, name, firm } for the record's stamp (b871); null for the owner's own request */
const actingOf = (req) => (req.acting_for_grant && req.identity && req.identity.acting_preset === 'adviser' ? { grant_id: req.acting_for_grant, name: req.identity.display_name, firm: req.acting_firm_name || null } : null);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** API-25: an id in the query or body that is no uuid names no row: the same 404 NOT_FOUND the router guard (lib/id-guard) gives an address id */
const notAnId = (req, res) => problem(req, res, { status: 404, code: 'NOT_FOUND', detail: NOT_A_UUID_WORDS, legacy: { error: 'Not found', message: NOT_A_UUID_WORDS } });
/* ⚠️ WX-P2P-02 (2026-10-13, the real stack): "today" is the SHOP's day (books-hooks.dayOf — the one calendar, M210), not the UTC date.
   /dues filtered its items by the shop's day of created_at but took asOf from the UTC clock: a bill recorded after midnight IST
   (18:30–24:00 UTC) was ahead of asOf and vanished from Payables / Receivables until the next UTC day — "You owe nobody" beside
   a supplier chip saying you owe lakhs. One day, from one helper, everywhere this file says today. */
const today = (req) => CLOCK.today(req && req.books); /* the shop's day; dayOf of a moment is never null */
/* ACC-274: a date the caller GIVES must be a real day or it is a 400 DATE_INVALID (refusalOf names the field); absent → the fallback. The one reader is books-period.dateGiven (dateOf is its body twin). */
const dateQ = (value, fallback) => require('../lib/books-period').dateGiven(value, null, fallback);
/* E1 (Fable walk 17 Nov): an ageing is "as at" a day that has happened. A page asked for the end of the year in progress (30 Jun 2027) and every bill fell into 90+ while the owner, asking nothing, read 1-30 days. ONE rule for every seat: the as-at of an ageing is the earlier of the day asked and the shop's today. */
/* P1-3 (18 Nov), changed by AUDBS (28 Nov): headingDay caps the ageing (dues, cash held) to the shop's today. The Trial balance and the Balance sheet are NOT capped: their shown_as_at is the day the figures are read at. */
const headingDay = (asked, req) => { const now = today(req); return asked > now ? now : asked; };
const agedAt = (req) => headingDay(dateQ(req.query.asOf, today(req)), req);
/* minor units in; an amount in major units goes through the api's ONE major → minor (books-cashflow.toMinor: money.round, then the
   currency's own decimals). ⚠️ ACC-179: it was × 100 for every currency — a JPY amount came out 100× too big. */
const cashflow = () => require('../lib/books-cashflow');
/** the amount of a payment or write-off as minor units, by the ONE strict reader (books-period.amountOf: a whole JSON number); throws the plain question "How much?" (a 400) when it is not one */
const minorOf = (input, currency) => require('../lib/books-period').amountOf(input, 'amount', currency, { ask: 'How much?', zero: true, plain: 'How much?' });
/** minorOf for a caller that answers the question itself: null when the amount is not a whole number (the payment door asks "How much?") */
function minorAsked(input, currency) {
  try {
    return minorOf(input, currency);
  } catch (err) {
    if (err.code === 'BOOKS_BAD_REQUEST') return null;
    throw err;
  }
}

/**
 * WHAT A REFUSAL OF THE LEDGER MEANS (the mapping itself is lib/books-contract.js refusalOf, first match wins; each answer keeps the {error, message} keys it always had):
 *  - PERIOD_LOCKED · YEAR_CLOSED · SUSPENSE_NOT_NIL     409 (a CLOSE or a lock only; a READ never refuses for Suspense) WITH the code the web's friendlyErr maps (and its exact sentence): a typed date in a locked month.
 *  - BOOKS_NOT_FOUND                                    404 "Not found" with the sentence.
 *  - FX_RATE_MISSING                                    422 WITH the code, so a screen offers "Add rate" beside the sentence (FX1).
 *  - NO_COUNTRY_PACK · NO_COUNTRY · COUNTRY_SETUP_PENDING · NO_MONEY    422 WITH the code and sentence, never the quiet 404 (CS1: the country gate).
 *  - RETURN_FROM_RAIL                                   422 WITH the code: an Indian shop asking GET /returns reads its GSTR from the rail (BAS1).
 *  - BOOKS_ENGINE · BOOKS_NOT_MIGRATED                  503: missing tables are the server's state, and this is read BEFORE the 422 ("not migrated" is thrown as a refusal too).
 *  - BOOKS_BAD_REQUEST                                  400: a question the owner can answer (a missing field, a date that is not a date).
 *  - STOCK_* (refused)                                  422 WITH the code and the products, so a screen offers Count / Enter by hand (T1-INV).
 *  - any other refusal                                  422 (with its own code when it carries one), or the status 409 / 422 it names.
 *  - a terms sentence (e.say, 400/404) · 23505          400/404 in the sentence the owner can fix · 409 "That is already recorded."
 *  - 42501 / insert-only                                503 BOOKS_NOT_MIGRATED in words (M30-2: the books are insert-only, b273; b295 not run) — never a bare 500.
 *  - anything else                                      500 that says nothing of its cause; the real error is logged with the request id (silence is the bug).
 */
/** W2-BOOKS: a refusal that carries its own code (PERIOD_NOT_ENDED · RCM_NETTING_NOT_BUILT · NOT_FOR_COUNTRY …) says it — a screen branches on the code, never on the prose.
 *  lib/books-contract.js refusalOf maps every typed refusal of the ledger to its status, code and the old {error, message} keys; this wrapper is the door routes/chits.js (drift D1) uses. */
function fail(res, e) {
  return problem(res.req, res, refusalOf(e, res.req));
}
/** one refusal in the ledger's words: the Problem body with the old {error, message} keys beside it (API-STANDARD S2: the Ledger screen reads those keys) */
function refuse(req, res, status, code, error, message) {
  return problem(req, res, { status, code, detail: message === undefined ? error : message, legacy: message === undefined ? { error } : { error, message } });
}
/** the payment quote's own refusal: its status and words ride on q.refuse (a currency that is not the ledger's is a 422, the rest are questions) */
function refuseQuote(req, res, refusal) {
  return refuse(req, res, refusal.status, refusal.status === 422 ? 'CURRENCY_NOT_THE_LEDGERS' : 'BOOKS_BAD_REQUEST', refusal.words, refusal.words);
}
/** a key-bearer (a counter, a TV, a connector) has no business in the ledger — the second fence behind KEY_ROUTES */
function noKey(req, res, next) {
  if (req.api_key) return problem(req, res, { status: 403, code: 'SIGN_IN_FOR_LEDGER', detail: SAID.signIn, legacy: { error: SAID.signIn, message: SAID.signIn } });
  next();
}
const ownerOrAccountant = (req, res, next) => (booksMay.ownerOrBookkeeperAct(req, req.method) || req.acting_bank_propose === true /* BB-P1-2: a firm's PROPOSAL, stamped by the grant front on POST /events and /events/batch only; grantProposeGate is terminal */ ? next() : owner(req, res, next)); /* RC-7: events, entries and the opening are the owner's and the owner's own accountant's; every other `owner` door stays the owner's */
const { postVerdict, openingGate } = require('../lib/books-approval'); /* W25 postVerdict · RC-7 openingGate: the seat gates live beside the owner-approves gate */
function owner(req, res, next) {
  if (!booksMay.ownerAct(req, req.method)) /* REQ-ACTION-GRANT: the ONE owner predicate, lib/books-may.js (the screen's may answer calls the same function). l16: the bank page's writes under adviser_posts (middleware/books-grant, from the live grant row) */ return problem(req, res, { status: 403, code: 'OWNER_ONLY', detail: SAID.ownerOnly, legacy: { error: SAID.ownerOnly, message: SAID.ownerOnly } }); /* ACC-176b: the owner's READS are the adviser's too (acting_preset comes from the live grant row only; the grant front lets an adviser GET through only on its read list) */
  next();
}
const { readers: booksReaders } = require('../lib/books-readers');
const { mayReadMoney, moneyReader, bankRecordReader, basReader, periodsReader, stripFigures } = booksReaders({ roleGate, problem, refusalOf }), { isTheAccountant } = require('../lib/books-readers'); /* SEC-161 / BOOKS-GATE / STAFF-BOOKS: who reads the ledger's money, who reads the months (lib/books-readers.js) */
/** ⚠️ WX-P2P-15 (2026-10-13, the real stack): a VIEW-ONLY co-assist recorded a payment from Payables › Pay — the writes a co-assist may reach
 *  (payments · cheque steps · disputes) had no level gate, only the owner-only ones did. The rail engine's ladder decides (lib/rail.byLevel:
 *  viewer → read_only, commenter → comment_only, editor → allowed), in its own sentence — the same word PATCH /payments/:id already answers. */
function editor(req, res, next) {
  const text = require('../lib/rail').byLevel(levelOf(req), 'amend');
  if (text) {
    const sentence = require('../lib/rail').say(text);
    return problem(req, res, { status: 403, code: text.toUpperCase(), detail: sentence, legacy: { error: sentence, message: sentence, why: text } });
  }
  next();
}
/** WALK U U-F-01: a bank reconciliation write (marks, a signed statement, a kept statement file) is a books WRITE: the seat that reads the books may keep it — the owner, the owner's own accountant or bookkeeper (RC-7), an adviser under a live grant — never a cashier or other staff seat that the books reads refuse (Xero and QBO limit bank work to an accountant or standard role with bank access). After the editor level gate; the sentence is the may/why the screen greys with. */
const BANK_WRITE_WORDS = "Only the owner or the shop's accountant or bookkeeper may keep or sign off a bank reconciliation.";
const bankWriter = roleGate('owner', (req, res, next) => (!req.api_key && (isOwner(req) || isInHouseAccountant(req) || !!req.acting_for_grant) ? next() : problem(req, res, { status: 403, code: 'OWNER_ONLY', detail: BANK_WRITE_WORDS, legacy: { error: BANK_WRITE_WORDS, message: BANK_WRITE_WORDS, may: false, why: BANK_WRITE_WORDS } })));
/**
 * the gate: the shop's ledger must be on, else a quiet 404.
 * ⭐ CS1 (2026-10-12): BEFORE the switch, the COUNTRY — a shop whose country has no regulation pack (or no country, or the setup still to
 * do) is refused with the sentence, 422 with a code, on every books route, on or off; never India's rules by default (DECISIONS
 * 2026-10-03). lib/country-setup.gate: one cached read per shop per minute, inside the same withEntity.
 */
const countrySetup = require('../lib/country-setup');
/** the shop's ledger setting, read after its country's gate in one transaction → { setting, countryState } */
async function settingWithCountry(e) {
  let countryState = null;
  const setting = await withEntity(e, async (handle) => {
    countryState = await countrySetup.gate(handle, e);
    return BooksLib.settingOf(handle, e);
  });
  return { setting, countryState };
}
/** the gate middleware: the country first (422 with its sentence), then the ledger switch (404 when off); sets req.books and req.booksCountry */
async function gateOn(req, res, next, whenOff) {
  try {
    const e = ctx(req);
    const { setting, countryState } = await settingWithCountry(e);
    if (!setting || !setting.enabled) {
      if (whenOff) return await whenOff(req, res, e, countryState); /* WALK S S-F-07: a read of a shop with nothing yet answers empty, 200 (empty is not missing) */
      return problem(req, res, { status: 404, code: 'LEDGER_OFF', detail: 'This shop has not switched the ledger on.', legacy: { error: SAID.notFound } });
    }
    req.books = setting;
    req.booksCountry = countryState || null;
    next();
  } catch (err) { problem(req, res, refusalOf(err, req)); }
}
const on = (req, res, next) => /* the ledger-off refusal is status: 404 LEDGER_OFF, written in gateOn; the register reads a route's statuses from the gate's own text */ gateOn(req, res, next, null);
/** GET /dues with the ledger off: nobody owes anybody yet — the same shape, empty (a side not asked for stays null) */
const onDues = (req, res, next) =>
  /* status: 404 LEDGER_OFF when the shop has no ledger and the read is not the dues one (see gateOn) */ gateOn(req, res, next, async (rq, rs, e, st) => {
    const sides = Dues.sidesOf(rq.query.side) || ['debtors', 'creditors']; /* a word that is neither side reads as both, as it always did here */
    rq.books = rq.books || {};
    rq.booksCountry = st || null;
    rs.json({ currency: BooksLib.curOf({ country: st && st.country && st.country.code }), asOf: agedAt(rq), parties: [], total_minor: 0, needs: Dues.needsBySide([], sides) });
  });
/**
 * ⭐ FIN-63 (5 Nov): A MONEY DOOR TAKES ONE KEY PER ATTEMPT. `client_ref` stops a second tap on POST /payments, but confirm had no replay
 * guard at all: a retry after a lost answer settled the bills twice from the same receipt. The four writes the web keys (web #447
 * idem:'attempt') now REQUIRE an Idempotency-Key — POST /payments · PATCH /payments/:id · POST /payments/:id/confirm · POST /gst/pay —
 * through the ONE gate (middleware/idempotency requireKey, the bearer form): no key → 422 IDEMPOTENCY_KEY_REQUIRED in words, BEFORE
 * the ledger's own gates; the same key again → the first answer, marked X-Idempotent-Replay. propose is a read and is not keyed.
 */
const onceOnly = require('../middleware/idempotency').requireKey();
const { textOf } = require('../lib/input-hygiene');
/** the ISO code of the country of the shop being read (the AUDITED shop's own, never the viewer's); null when the request carries none */
const countryOf = (req) => (req.booksCountry && req.booksCountry.country && req.booksCountry.country.code) || null;
/** one Day book entry as the evidence reader wants it: the entry, its source chit and its raw lines */
const vouchItem = (entry, rawOf) => ({ item: entry, chit_id: entry.source && entry.source.chit_id, ref: entry.source && entry.source.ref, source: entry.source, entry, lines: rawOf.get(entry.entry_id), bank_line: entry.bank_line });
/** what a page of entries is vouched with, in this one transaction: accepted bank links, evidence (ASA 500: each entry vouches to its source, ONE read of the page's files), narration, reverse answers and the marks → { answered, markSide } */
async function daybookVouch(handle, e, req, entries, rawOf) {
  await require('../lib/bank-rec-log').acceptedLinksIn(handle, e, entries);
  await Evidence.attach(handle, entries.map((entry) => vouchItem(entry, rawOf)), { pack: BooksLib.packOf(req.books), cur: curOf(req), flag: true });
  await require('../lib/books-narration').saidAll(handle, e, entries, 'narration'); /* R8 #18 */ await require('../lib/books-narration').markByRule(handle, e, entries);
  const answered = await LiveBill.markReverseAnswers(handle, e, entries);
  const markSide = await marksIn(handle, req, 'acc.audit', entries.map((item) => item.entry_id)); /* MARK & QUERY: the marks of these entries, read in this same transaction (null while b868 is not run) */
  if (markSide) for (const item of entries) item.mark = markSide.byId[String(item.entry_id)] || null;
  return { answered, markSide };
}
/** the one transaction of GET /daybook: the page's lines, parties, vouching, the ONE needs read (paged reads) and who posted → { read, markSide, attention, answered } */
async function daybookRead(handle, e, req, asked) {
  const { since, sincePage, pg, from, to } = asked;
  const read = await Daybook.linesRead(handle, e, { since, sincePage, pg, from, to });
  const { lines, changed } = read;
  const names = await partyNames(handle, e, lines.map((item) => item.party_id).filter(Boolean));
  const entries = Daybook.entriesOf(lines, names, since);
  if (since) entries.sort((first, second) => changed.ids.indexOf(first.entry_id) - changed.ids.indexOf(second.entry_id)); /* newest posted first, as the page was cut */
  const rawOf = new Map();
  for (const line of lines) (rawOf.get(line.entry_id) || rawOf.set(line.entry_id, []).get(line.entry_id)).push(line);
  const { answered, markSide } = await daybookVouch(handle, e, req, entries, rawOf);
  const attention = read.paged ? await Needs.rangeNeedsSafely(handle, e, req, { pack: BooksLib.packOf(req.books), cur: curOf(req) }, from, to) : null; /* P-04: the ONE needs read, the same call GET /attention makes; a read that fails leaves the keys out, never the page */
  await postedByIn(handle, e, entries); /* b871: an entry an adviser firm's person posted says by whom and for whom */
  return { read, markSide, attention, answered };
}
const curOf = (req) => BooksLib.curOf(req.books); /* CX2 (A3): the setting's money, else its pack's — never 'INR' typed */

/* ── the switch ─────────────────────────────────────────────────────────────────────────────────────────────── */
// @does Nothing in -> we read whether the shop's books are switched on and whether its country allows them -> the switch state, walk-in grain and country verdict (owner only).
router.get('/status', auth, owner, ...checked('GET /status'), async (req, res) => {
  try {
    const e = ctx(req);
    /* ⭐ CS1: `country` says whether the books MAY open here — { books, code, why, required, country } — so the switch is greyed WITH its sentence */
    const opened = await withEntity(e, async (handle) => ({ s: await BooksLib.settingOf(handle, e), country: await countrySetup.status(handle, e) }));
    const setting = opened.s;
    res.json({ migrated: setting !== null, enabled: !!(setting && setting.enabled), walkin_grain: setting ? setting.walkin_grain : null, engines: booksEngines.status(), country: opened.country });
  } catch (err) { problem(req, res, refusalOf(err, req)); }
});
// @does Optional walk-in grain in -> we check the country allows books, switch the shop's books on and lay the chart of accounts -> the opened setting (owner only).
router.post('/enable', auth, owner, ...checked('POST /enable'), async (req, res) => {
  try {
    const body = req.body || {};
    /* ⭐ CS1: the switch itself is refused for a pack-less country — the server decides, in the same sentence the screen shows */
    await withEntity(ctx(req), async (handle) => { await countrySetup.gate(handle, ctx(req)); await require('../lib/country-setup-missing').requireAnswers(handle, ctx(req)); if (body.start_date) await require('../lib/books-backfill').judgeStartDay(handle, ctx(req), String(body.start_date)); }); /* W-28: the gate, every answer the pack requires, then the chosen start day: all before a write */
    const grain = ['day', 'shift', 'bill'].indexOf(body.walkin_grain) >= 0 ? body.walkin_grain : undefined;
    const enabled = await BooksLib.enable(null, ctx(req), { by: byOf(req), walkin_grain: grain });
    require('../lib/books-hooks').forget(ctx(req));
    /* P-F-02 / S2-F-07: a start date chosen at the switch posts the bills from that day, through the ONE backfill (books-backfill) */
    const late = body.start_date ? await require('../lib/books-backfill').run(ctx(req), { start_date: String(body.start_date), by: byOf(req) }) : null;
    res.json({ ok: enabled.ok, accounts_added: enabled.accounts_added, fiscal_year: enabled.fiscal_year, parties_numbered: enabled.parties_numbered, backfill: late });
  } catch (err) { problem(req, res, refusalOf(err, req)); }
});
// @does A start date in -> we post every bill from that day through the one posting path, once, and say how many were posted, wait, or sit in the opening balances -> the counts and the words (owner only, safe to press again).
router.post('/backfill', auth, owner, on, ...checked('POST /backfill'), async (req, res) => {
  try {
    res.json(await require('../lib/books-backfill').run(ctx(req), { start_date: String((req.body || {}).start_date || ''), by: byOf(req) }));
  } catch (err) { problem(req, res, refusalOf(err, req)); }
});
// @does Nothing in -> we read the start day and how many bills before it are in the opening balances -> the start day and the words the Books screen says.
router.get('/backfill', auth, owner, on, ...checked('GET /backfill'), async (req, res) => {
  try {
    res.json(await require('../lib/books-backfill').status(ctx(req)));
  } catch (err) { problem(req, res, refusalOf(err, req)); }
});
// @does Walk-in grain and on or off in -> we save the shop's books setting and log the change -> the saved setting (owner only).
router.post('/setting', auth, owner, on, ...checked('POST /setting'), async (req, res) => {
  try {
    const e = ctx(req),
      sent = req.body || {},
      setting = req.books;
    const grain = ['day', 'shift', 'bill'].indexOf(sent.walkin_grain) >= 0 ? sent.walkin_grain : setting.walkin_grain;
    const enabled = sent.enabled !== false; let restamped = null;
    await withEntity(e, async (handle) => {
      await Store.saveSetting(handle, e, Object.assign({}, setting, { enabled, walkin_grain: grain })); if (sent.pack_version) restamped = await require('../lib/books-pack-pin').restampFor(handle, e, setting, sent, byOf(req)); /* pack pinning: forward only, from a tax-period start, audited; periods already closed keep their version */
      if (grain !== setting.walkin_grain)
        await Store.logChange(handle, e, { by: byOf(req), table_name: 'books_setting', row_id: e, field: 'walkin_grain', old: setting.walkin_grain, new: grain });
      if (!enabled) await Store.logChange(handle, e, { by: byOf(req), table_name: 'books_setting', row_id: e, field: 'enabled', old: 'true', new: 'false' });
    });
    require('../lib/books-hooks').forget(e);
    res.json({ ok: true, enabled, walkin_grain: grain, pack_version: restamped });
  } catch (err) { problem(req, res, refusalOf(err, req)); }
});
/**
 * ⭐ CB FINANCE · TERMS (F2) — GET /terms?party_id&side → { terms_migrated, may_set, why_not, default, party: { party_id, side, own, effective } | null, events }
 * The shop's default terms and (with party_id) that party's own override + what applies (lib/finance-terms.resolve: its own value, else the shop's).
 * Readable by any signed-in login of a shop with the ledger on (the CRM record, Accounts, the counter read it); `may_set` is the SERVER's answer for THIS login.
 * Before b298 runs: terms_migrated false, the party's own days/limit still answered. POST /terms (owner) sets — { party_id?, side?, credit_days,
 * credit_limit_minor, interest: { on, rate_pct, grace_days }|null, early: { pct, within_days }|null } — one change event per changed key; 503 TERMS_NOT_MIGRATED before b298.
 */
// @does Optional party and side in -> we read the credit limit, interest and early-pay terms of one customer or supplier, else the shop default -> those terms.
router.get('/terms', auth, noKey, on, ...checked('GET /terms'), async (req, res) => {
  try {
    const e = ctx(req),
      Terms = require('../lib/finance-terms'),
      pid = req.query.party_id ? String(req.query.party_id) : null,
      side = req.query.side === 'supplier' ? 'supplier' : 'customer';
    if (pid && !UUID.test(pid)) return notAnId(req, res); /* FIN-86: an id that is not an id names no party: the shared 404, never the database */
    const migrated = await Terms.migrated(), mayEdit = isOwner(req);
    const out = await withEntity(e, async (handle) => {
      const dflt = migrated ? await Terms.shopTerms(handle, e) : {};
      const events = migrated ? await (pid ? Terms.partyEvents(handle, e, pid) : Terms.shopEvents(handle, e)) : [];
      let party = null;
      if (pid) {
        const row = await Terms.partyRow(handle, e, pid, side, migrated);
        if (row)
          party = {
            party_id: pid,
            side,
            own: {
              credit_days: row.credit_days,
              credit_limit_minor: row.credit_limit_minor == null ? null : Number(row.credit_limit_minor),
              interest: row.terms?.interest || null,
              early: row.terms?.early || null
            },
            effective: Terms.resolve(dflt, row)
          };
      }
      return { dflt, party, events };
    });
    const terms = {
      terms_migrated: migrated,
      may_set: mayEdit,
      why_not: mayEdit ? null : 'Only the owner may set terms.',
      default: out.dflt,
      party: out.party,
      events: out.events
    };
    res.json(await require('../lib/seat-cut').forTerms(req, e, side, pid, terms));
  } catch (err) { problem(req, res, refusalOf(err, req)); }
});
// @does A party or the shop default with credit limit, interest and early-pay terms in -> we save the terms and log each changed key -> the saved terms (owner only).
router.post('/terms', auth, owner, on, ...checked('POST /terms'), async (req, res) => {
  try {
    const e = ctx(req),
      terms = require('../lib/finance-terms'),
      body = req.body || {},
      pid = body.party_id ? String(body.party_id) : null,
      side = body.side === 'supplier' ? 'supplier' : 'customer';
    if (pid && !UUID.test(pid)) return notAnId(req, res); /* FIN-86 */
    if (!(await terms.migrated()))
      return problem(req, res, { status: 503, code: 'TERMS_NOT_MIGRATED', detail: SAID.termsNotMigrated, legacy: { error: SAID.termsNotMigrated, message: SAID.termsNotMigrated } });
    const out = await withEntity(e, (handle) => (pid ? terms.saveParty(handle, e, pid, side, body, byOf(req)) : terms.saveShop(handle, e, body, byOf(req))));
    res.json({ ok: true, terms: out });
  } catch (err) { problem(req, res, refusalOf(err, req)); }
});
const HEALTH_PAGE = 50,
  HEALTH_PAGE_MAX = 200; /* the Waiting list's page: a screen that needs every row follows ?page= until `waiting` is shorter than `limit` */
/**
 * GET /health → { enabled, currency, country, walkin_grain, last_check, last_posted_day, engines, year: { fiscal_year, from, start_month }, waiting: [{ id, chit_id, ref, reason, tries, since, job, todo, name, candidates }],
 *               total, page, limit, capped?, cap_note?, todo: { accept, add_supplier, record } }
 * — the web's probe (404 = off) and the to-do list: `waiting` is ONE PAGE (?page=&limit=, default 50, at most 200) of the posts that failed or were parked, least-tried first,
 * each with the `reason` it could not post (lib/books-hooks waitingRow; POST /outbox/retry tries them again).
 */
// @does Nothing in -> we read the health of the books: postings still waiting to reach the ledger, the to-do counts and the year's checks -> one health summary.
router.get('/health', auth, on, ...checked('GET /health'), async (req, res) => {
  try {
    const e = ctx(req);
    /* STD1: the waiting list is a PAGE (50, least-tried first) with its total; `todo` is the ONE count by what each row asks (books-store
       waitingCount, GROUP BY over every open row) — Home, the Accounts card and Books' To do say the same numbers. Same transaction. */
    const paging = pageLimit.firstPageOf(req.query, HEALTH_PAGE, HEALTH_PAGE_MAX); /* PG-2: ?page=&limit= follow the list; nothing asked = the first 50 (lib/page-limit, the till's pager) */
    const [waiting, counts, lastPostedDay] = await withEntity(e, async (handle) => [await Store.waiting(handle, e, paging.limit, paging.offset), await Store.waitingCount(handle, e), await Store.lastPostedDay(handle, e)]);
    /* ⭐ WX-R2R + CX2 (2026-10-13): ONE health shape for the shop's year and country (INT5b) — `year` = the shop's YEAR, as the reads below default
       it (fyStart — the pack's year on the setting's fy_start_month; the screens paint it instead of assuming April), and `country` = the CS1 status
       the gate just read (accounts.html sets SESSION.country from it — CX0's reader). CX2's top-level fy_start_month is year.start_month. 0 new trips. */
    const pack = BooksLib.packOf(req.books),
      packs = booksEngines.packs(),
      fiscalYear = packs.fiscalYearOf(today(req), pack);
    const health = {
      enabled: true,
      currency: curOf(req),
      country: req.booksCountry || null,
      walkin_grain: req.books.walkin_grain,
      last_check: req.books.last_check || null, last_posted_day: lastPostedDay, /* ACC-107 */
      engines: booksEngines.status(),
      year: { fiscal_year: fiscalYear, from: fyStart(req, today(req)), start_month: Number(pack.fy_start_month) || null },
      ...pageLimit.pageOut('waiting', waiting.map(require('../lib/books-hooks').waitingRow), paging, counts.total),
      todo: { accept: counts.accept, add_supplier: counts.add_supplier, record: counts.record }
    };
    res.json(health.waiting.some((row) => row.short || /\d/.test(row.reason || '')) ? await forBooksDoor(req, e, 'waiting', health) : health);
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
// @does Nothing in -> we run the books' self-check for this shop now -> what it found (owner only).
router.post('/check', auth, owner, on, ...checked('POST /check'), async (req, res) => {
  try {
    res.json(await require('../lib/books-nightly').check(ctx(req)));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
// @does Nothing in -> we try again every posting that was waiting to reach the books -> how many were tried, posted and still waiting (owner only).
router.post('/outbox/retry', auth, owner, on, ...checked('POST /outbox/retry'), async (req, res) => {
  try {
    const out = await require('../lib/books-hooks').retryOutbox(ctx(req), 100, { forward: !!(req.body && req.body.forward === true) }); /* forward: the OWNER's press — a locked-month item posts into the first open month */
    res.json({ tried: out.tried, posted: out.posted, still: out.still });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

/* ── the chart ──────────────────────────────────────────────────────────────────────────────────────────────── */
/** GET /accounts → { accounts: [{ account_id, code, name, is_group, tally_group, nature, role, parent_code }] } */
// @does Nothing in -> we read the shop's chart of accounts, leaving out parked rows of a corrected country -> the accounts with code, name, group and nature.
router.get('/accounts', auth, on, ...checked('GET /accounts'), async (req, res) => {
  try {
    const e = ctx(req);
    const { chart, older } = await withEntity(e, async (handle) => ({ chart: await Store.accounts(handle, e), older: await require('../lib/books-account-rename').olderNames(handle, e) }));
    const codeOf = new Map(chart.map((item) => [String(item.account_id), item.code]));
    /* FX-AU1: a PARKED row (active false — only books-store.parkChart writes it, when the country was corrected before anything posted) is
       the old country's ledger the new pack did not lay over: never posted to, kept only because cb_app has no DELETE (b272). It is not the
       shop's chart and is not shown — India's CGST/SGST/IGST beside Australia's GST was the F8 finding. Code allocation still sees it (S.accounts). */
    res.json({
      can_rename: booksMay.ownerAct(req, 'POST') /* the rename route's own gate */,
      accounts: chart
        .filter((item) => item.active !== false)
        .map((item) => ({
          account_id: item.account_id,
          code: item.code,
          name: item.name,
          is_group: !!item.is_group,
          tally_group: item.tally_group,
          nature: item.nature,
          role: item.role,
          parent_code: item.parent_id ? codeOf.get(String(item.parent_id)) || null : null,
          active: item.active !== false, ...(older.has(String(item.account_id)) ? { was: { name: older.get(String(item.account_id)).name, on: require('../lib/books-hooks').dayOf(older.get(String(item.account_id)).at, req.books) } } : {})
        }))
    });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /accounts { name, parent_code | parent_id, source_code? } → { account: { code, account_id, name, source_code?, source_code_written? } } — the code is the system's (engines nextCode, role null); one typed here is refused (422).
 *  IM1: `source_code` = the code the ledger had in Xero / QuickBooks, kept beside ours (b302); one another ledger already holds is refused (422, a code clash). */
// @does A name and a parent account in -> we add a new account to the chart and log it -> the new account (owner only).
router.post('/accounts', auth, owner, on, ...checked('POST /accounts'), async (req, res) => {
  try {
    const e = ctx(req),
      body = req.body || {};
    let parent = body.parent_id;
    if (!parent && body.parent_code)
      parent = ((await withEntity(e, (handle) => Store.accounts(handle, e))).find((item) => String(item.code) === String(body.parent_code) && item.is_group) || {}).account_id;
    const added = await BooksLib.addAccount(null, e, {
      name: body.name,
      parent_id: parent,
      code: body.code != null ? body.code : body.account_code,
      source_code: body.source_code,
      by: byOf(req)
    });
    res.json({
      ok: true,
      account: Object.assign(
        { code: added.code, account_id: added.account_id, name: added.name },
        added.source_code !== undefined ? { source_code: added.source_code, source_code_written: added.source_code_written } : {}
      )
    });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

/** POST /accounts/:id/reclass { to_group_id, why, statement_change? } → { ok, effective_from, code, words } — a ledger counts as another group from the FIRST DAY OF THE NEXT MONTH; earlier months and lodged returns keep the old class (MOVEIN-RECLASS-1). DARK: RECLASS_OFF unless CB_RECLASS=on. */
// @does A ledger, a group and a reason in -> we count the ledger in that group from next month, leaving earlier months as they were -> the day it starts and what stays the same (owner only).
router.post('/accounts/:id/reclass', auth, owner, on, ...checked('POST /accounts/:id/reclass'), async (req, res) => {
  try {
    const entity = ctx(req),
      body = req.body || {};
    const done = await withEntity(entity, (handle) => require('../lib/books-reclass').reclass(handle, entity, { account_id: req.params.id, to_group_id: body.to_group_id, why: body.why, statement_change: body.statement_change === true, by: byOf(req) }));
    res.json(done);
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

/** GET /daybook?from&to → { currency, country (the shop's ISO code), entries: [{ entry_no, posting_date, source_chit_id, source: { chit_id, ref, kind, counter, by, count, how, how_ref, split, doc_at, recorded_at } | null, narration, no_narration, recorded_at, made_by, bank_line,
 *  lines: [{ code, name, party_id, party_name, dr_minor, cr_minor, counter, rate }] }] } — `source` is sourceOf(), read in the same query as the lines */
// @does A date range and page in -> we read every journal entry posted in those days with its lines and the bill behind it -> a page of day-book entries.
router.get('/daybook', auth, moneyReader, on, ...checked('GET /daybook'), async (req, res) => {
  try {
    const e = ctx(req),
      from = dateQ(req.query.from, today(req)),
      to = dateQ(req.query.to, from),
      pg = Daybook.daybookPageQ(req.query); /* 1132: nothing asked = ONE default page, never the whole range */
    const asked = await Daybook.sinceAsked(req, e);
    if (asked.refusal) return problem(req, res, asked.refusal);
    const since = asked.since;
    const sincePage = { limit: pageLimit.limitOf(req.query.limit, Store.PAGE_DEFAULT, Store.PAGE_MAX), page: pageLimit.pageOf(req.query.page) }; /* the changed list always pages (the default page, the server maximum) */
    const done = await withEntity(e, (handle) => daybookRead(handle, e, req, { since, sincePage, pg, from, to }));
    const { read, markSide, attention } = done, out = done.answered;
    /* PERF1: a page says its place — total entries in [from, to] · page · limit · `next` (the ?after= of the next page, null on the last) · the range's Σ Dr / Σ Cr, from the server */
    const page = Daybook.pagePlace(since, read, sincePage, pg);
    const needsKeys = attention ? await Needs.daybookKeys(e, req, attention, from, to, !!req.query.waiting) : {}; /* P-04: the ONE needs read's keys (+ the counter day not closed, + the one boolean when ?waiting=1) */
    /* S34: every key a page can add is named (an unpaged answer leaves them undefined, which JSON leaves out) */
    res.json(await forBooksDoor(req, e, 'daybook', { can_correct: await require('../lib/books-correct').mayCorrect(req, e), currency: curOf(req), country: countryOf(req) /* the AUDITED shop's own country: the Day book's weekend test uses its calendar, never the viewer's */, timezone: require('../lib/books-hooks').zoneOf(req.books) /* RW3-11: and its own zone: an adviser reading a client's books sees the CLIENT's clock, never the firm's or the device's */, from, to, entries: out, count: out.length, ...Daybook.pageKeys(page), ...needsKeys, mark_actions: markSide ? markSide.actions : undefined, mark_vocabulary: markSide ? markSide.vocabulary : undefined, seen_to: since ? read.changed.seen_to : undefined, since: since ? { at: since.at, never: since.never } : undefined }));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

/** GET /ledger/:account?party&from&to — :account is the code (1300), the role (debtors) or the id →
 *  { currency, account, opening_minor, lines: [{ date, what, ref, source_chit_id, source (as the day book), dr_minor, cr_minor, running_minor }], months: [{ month YYYY-MM, debit_minor, credit_minor, closing_minor }] (ACC-381, server totals of the whole range), closing_minor } */
// @does An account and optional party and dates in -> we read that account's lines with a running balance from its opening -> the ledger with opening, lines and closing.
router.get('/ledger/:account', auth, moneyReader, on, ...checked('GET /ledger/:account'), async (req, res) => {
  try {
    const entity = ctx(req);
    const asked = LedgerRead.askedOf(req, { to: (asking) => dateQ(asking.query.to, today(asking)), from: (asking, to) => dateQ(asking.query.from, fyStart(asking, to)) });
    const { out, markSide } = await withEntity(entity, (handle) => LedgerRead.readLedger(handle, entity, req, asked));
    if (!out) return refuse(req, res, 404, 'NOT_FOUND', 'Not found', 'No such ledger.');
    /* every root key named (the page keys are undefined on an unpaged read and leave the JSON): the output allow-list reads them here */
    res.json(await forBooksDoor(req, entity, 'ledger', { can_correct: await require('../lib/books-correct').mayCorrect(req, entity), currency: curOf(req), account: out.account, party: out.party, from: out.from, to: out.to, opening_minor: out.opening_minor, lines: out.lines, months: out.months, closing_minor: out.closing_minor, return_reading: out.return_reading, parties_check: out.parties_check, page_opening_minor: out.page_opening_minor, total: out.total, page: out.page, limit: out.limit, next: out.next, totals: out.totals, mark_actions: markSide ? markSide.actions : undefined, mark_vocabulary: markSide ? markSide.vocabulary : undefined }, { account: out.chart_account }));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

/**
 * GET /evidence/:id → the file's bytes: a DOCUMENT file on a chit that is the source of an entry of THIS shop's books. The owner reads his own; a firm reads a member's through a live grant (X-Books-For, read only; the middleware logs the look and
 * refuses a revoked, expired or stranger caller with 403). Images and PDFs render inline, everything else downloads; never cached (a revoked grant must stop at once). A file that is not evidence answers 404 exactly as a file that is not there.
 */
// @does A file id in -> we serve it when it is a document file behind an entry of these books (read only, logged as a look under a grant) -> the file bytes.
router.get('/evidence/:id', auth, moneyReader, on, ...checked('GET /evidence/:id'), async (req, res) => {
  try {
    const e = ctx(req),
      id = String(req.params.id);
    if (!UUID.test(id)) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    if ((await require('../lib/cost').isCostBlind(req, e)) && !(await withEntity(e, (handle) => Evidence.isSalesEvidence(handle, e, id)).catch(require('../lib/logger').orElse('books evidence: the sales check could not be read, the file stays closed', false, 'warn')))) {
      await costBlindStops(req, res, e, REPORT_COST_BLIND_SAY); /* ACC-292 */
      return;
    }
    const held = await withEntity(e, (handle) => Evidence.isEvidence(handle, e, id));
    const file = held ? await require('../lib/storage').getBlob(id, e, { documentsOnly: true }) : null;
    if (!file) return refuse(req, res, 404, 'NOT_FOUND', 'Not found', 'No such file behind these books.');
    require('../lib/attachment-send').sendBlob(res, file, { cache: 'private, no-store' });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

/** GET /party/:id/statement?from&to → CBLedger.partyStatement, as { currency, party_id, from, to, code, opening_minor, lines: [{ date, what, ref, source_chit_id, source (as the day book's), dr_minor, cr_minor, running_minor,
 *  M29 (docs/FIELDS.md): entry_id, entry_no, event_type, reverses_entry_id, reversed_by, reversed_why, payment_id, unapplied_minor, advice }], closing_minor }
 *  ⭐ ONE read per table, never per row: the lines (with their reversal, in the same query), the sources, and — only when a payment line is present — the party's
 *  items once, so each payment's unapplied part is the engine's `outstanding` (the figure the preview and the outcome already use).
 *  M30: `advice` = { chit_id, state: none·sent·delivered·shared·disputed, shared_at } from the payments' b285 columns (one read) and my copy's chit status
 *  (one read) — 'none' for every line while b285 has not run (books-store adviceReady), never a 42703. */
// @does A customer or supplier and a date range in -> we read what they were billed and paid, with the advice state of each payment -> their statement.
router.get('/party/:id/statement', auth, moneyReader, on, ...checked('GET /party/:id/statement'), async (req, res) => {
  try {
    const e = ctx(req),
      id = String(req.params.id);
    if (!UUID.test(id)) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const to = dateQ(req.query.to, today(req)),
      from = dateQ(req.query.from, fyStart(req, to));
    const out = await withEntity(e, (handle) => StatementRead.readStatement(handle, e, id, from, to));
    if (!out) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    res.json(await forBooksDoor(req, e, 'statement', { currency: curOf(req), party_id: id, from, to, code: out.code, opening_minor: out.opening_minor, closing_minor: out.closing_minor, lines: out.lines, payee_entries: out.payee_entries, payee_count: out.payee_count }, { roles: out.roles }));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/**
 * ?list=1 also gives each CUSTOMER row age_days { d0_30, d31_60, over60 } (the days late of the oldest late bill OF THAT AGE, null when none; the same bills as age_minor) and bill_count (its open bills). Other answers do not carry them.
 * GET /dues?asOf&side=customer|supplier → { currency, asOf, parties: [{ party_id, party_no, name, side, balance_minor (+ they owe
 * you, − you owe them), oldest_due, disputed_minor, buckets }], total_minor } — CBReceivables.outstanding → CBLedger.ageing.
 * ⭐ PG-1: ONE page of `parties` (?limit 1-200, default 100 · ?after= the cursor the last answer's `next` gave) → + total · limit · more · next; every total/aged_totals/needs/groups beside it is the WHOLE set's. Without `side`: both, one row per party (a party on both lists nets). ⚠️ A supplier's buckets are Schedule III's
 * PAYABLE ones (not_due · lt_1y · y1_2 · y2_3 · gt_3y) — the six receivable columns do not apply to them.
 * ⭐ ?side=supplier&finance=1 (CB Finance · Payables, F4 — lib/books-payables.view): each supplier row + `payable` { total_minor, buckets (the engine's due-date set,
 *   every country) + buckets_msme (India only), msme, msme_risk, msme_words, pay_by, group (msme · overdue · week · later), terms, early, bills[] }, and `payables` { total_minor }
 *   beside the parties — the bills are F3's own (books-cashflow.datedSide 'out'), so the total IS the cash view's outgoing dues. Owner only, as Collections.
 *   Trips added: cheques 1 · Udyam ids 1 · supplier terms 1 (+ the terms-column check, cached). Nothing per party.
 */

/**
 * GET /party/:id/bills?side=customer|supplier&state=open|paid|all|part|unpaid&band&sort&dir&page&limit&asOf → { currency, party_id, side, asOf, bills: [{ ref, bill_no, date, due_date, days_overdue (null = not due), band, status, amount_minor, owed_minor, from_account_minor (money on account counted against it),
 *   disputed, no_terms, entry_id, mark, evidence_flag }], total, page, limit, counts { open, paid, all }, owed_minor, bands, on_account_minor, mark_actions, checks } — W15-107: what a Receivables / Payables row opens to.
 * A party that is not this shop's (unknown, another shop's, or no id) is the one 404 (S35), as the statement answers it.
 * Open bills only by default, newest first, a page at a time; paid bills only when asked for. The band and the days late are the ONE ageing (books-engines.billBands). Money is the books' own; a reader who may not see costs gets no supplier bills.
 */
// @does A party, a side and a filter in -> we read that party's bills with what is still owed, their age, mark and evidence flag -> one page of bills and the counts.
router.get('/party/:id/bills', auth, moneyReader, on, ...checked('GET /party/:id/bills'), async (req, res) => {
  try {
    const e = ctx(req),
      id = String(req.params.id),
      side = req.query.side === 'supplier' ? 'supplier' : 'customer',
      asOf = agedAt(req);
    if (side === 'supplier' && (await require('../lib/cost').isCostBlind(req, e))) return res.json({ currency: curOf(req), party_id: id, side, asOf, bills: [], total: 0, page: 1, limit: 0, counts: { open: 0, paid: 0, all: 0 }, owed_minor: null, bands: {}, checks: true });
    if (!UUID.test(id)) return refuse(req, res, 404, 'NOT_FOUND', 'Not found'); /* S35: a path id that is no party of this shop (unknown, another shop's, not an id) is the one 404, as the statement answers it */
    const out = await withEntity(e, async (handle) => ((await BooksLib.knownParty(handle, e, id)) ? require('../lib/books-party-bills').read(handle, e, req, { party: id, side, asOf, pack: BooksLib.packOf(req.books), cur: curOf(req), query: req.query }) : null));
    if (!out) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    res.json(out);
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

/**
 * GET /attention?from&to[&kind=flag|none|nodoc|query|needs&page&limit] → { from, to, total, no_tax_invoice, no_file, no_source, open_queries, needs, [kind, entries, count, page, limit] } — W15-102: the Day book's evidence states counted on the server over the range
 * (lib/books-evidence attentionIn, the Day book's own rules), and with `kind` the entries behind one count, newest first, a page at a time. The Day book, Ledgers, BAS, To do and the auditor's view read these counts.
 */
// @does A date range (and one kind) in -> we count the entries with no tax invoice, no file, no source and the open queries, or list those behind one -> the counts, or a page of entries.
router.get('/attention', auth, noKey, on, ...checked('GET /attention'), async (req, res) => {
  try {
    const e = ctx(req),
      from = dateQ(req.query.from, today(req)),
      to = dateQ(req.query.to, from),
      pg = require('../lib/page-limit').pageArgs({ page: req.query.page, limit: req.query.limit || 25 }, 25, 100);
    const reads = await mayReadMoney(req); /* the counts feed every seat's To do; the entries behind a count carry amounts, so only a money reader gets them (same gate as the day book) */
    const counted = await withEntity(e, (handle) => Needs.rangeNeeds(handle, e, req, { pack: BooksLib.packOf(req.books), cur: curOf(req) }, from, to, reads ? req.query.kind : undefined, pg));
    res.json(await forBooksDoor(req, e, 'attention', await Needs.withDayClose(e, req.books, counted, from, to)));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

/**
 * ⭐ CB FINANCE · CASH POSITION (F3) — GET /cashflow?days=7|30[&asOf] → lib/books-cashflow.project():
 *   { currency, asOf, days, from, to, opening_minor, opening: [{ role, code, name, balance_minor }], in_minor, out_minor, closing_minor, lowest: { date, balance_minor },
 *     shortfall: null | { date, short_minor, balance_minor, driver: { kind, ref, name, amount_minor } | null, words }, words,
 *     uncounted: { overdue_in_minor, overdue_parties, disputed_in_minor, disputed_out_minor, words }, gst: { payable_minor, due_date, counted, why } | null,
 *     series: [{ date, in_minor, out_minor, balance_minor, items: [{ kind, ref, party_id, name, amount_minor, due_date, promised, overdue, cheque_no }] }] }
 * Today's balance of the cash / bank ROLE ledgers, then money in (receivable dues by due date · promised dates · cheques in hand) and out (payable dues ·
 * cheques written · GST by the 20th of next month) day by day, and the FIRST day below zero in shopkeeper words. Finance suggests; nothing posts.
 * Owner only — the server decides (403 with the sentence); 404 while the ledger is off (`on`), like every books read. Reads only; one query per source.
 */
// @does A horizon in days and a date in -> we read the cash held and what falls due in and out -> the cash position (owner only).
router.get('/cashflow', auth, moneyReader, on, ...checked('GET /cashflow'), async (req, res) => {
  try {
    if (await costBlindStops(req, res, ctx(req), REPORT_COST_BLIND_SAY)) return;
    const e = ctx(req),
      cashflowLib = require('../lib/books-cashflow'), horizonSay = 'Pick ' + cashflowLib.HORIZONS.slice(0, -1).join(', ') + ' or ' + cashflowLib.HORIZONS.slice(-1)[0] + ' days.';
    if (req.query.days !== undefined && cashflowLib.HORIZONS.indexOf(Number(req.query.days)) < 0) return refuse(req, res, 400, 'BOOKS_BAD_REQUEST', horizonSay, horizonSay); /* AX-F-07: a garbage horizon was read as 7 */
    const days = req.query.days === undefined ? 7 : Number(req.query.days),
      asOf = agedAt(req); /* AX-F-07: the cash held is as at a day that has happened (E1: the one rule for every as-at read), never a future day answering zeros */
    const cash = await withEntity(e, (handle) => cashflowLib.read(handle, e, req.books, { asOf, days }));
    // prettier-ignore
    res.json({ asOf: cash.asOf, days: cash.days, from: cash.from, to: cash.to, currency: cash.currency, opening_minor: cash.opening_minor, drawer_minor: cash.drawer_minor, bank_minor: cash.bank_minor, overdraft_minor: cash.overdraft_minor, overdraft_words: cash.overdraft_words, in_transit: cash.in_transit, in_transit_minor: cash.in_transit_minor, headline_includes: cash.headline_includes, headline_minor: cash.headline_minor, opening: cash.opening, in_minor: cash.in_minor, out_minor: cash.out_minor, closing_minor: cash.closing_minor, lowest: cash.lowest, shortfall: cash.shortfall, words: cash.words, uncounted: cash.uncounted, gst: cash.gst, series: cash.series });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

/**
 * GET /overview?period=week|mtd|quarter|ytd[&asOf] → { as_at (the day every figure is read at: the asOf asked, else the shop's today), currency, period { word, from, to }, compare { how, from, to } | null, sales (SOLD, tax in: minor · prior · change_bp · through), bars[12], to_collect, to_pay, income · expenses · profit · gross · profit_share_bp, profit_by_month[12], cash (30 days), cost_hidden } — the owner's "How we are doing" (REQ-MIS-SHOWCASE, lib/books-mis).
 * ONE read, one transaction; every figure is the code its own page runs (the P&L, Dues, the cash view). A period it does not know is a 400, never the year to date. A reader without can_see_costs gets no costs, profit, to-pay or cash (cost_hidden); cash is also the owner's or a grant's.
 */
// @does A period word in -> we read sales, profit, owed, owing and cash ahead once, each by its own page's rule -> the overview for this reader.
router.get('/overview', auth, moneyReader, on, ...checked('GET /overview'), async (req, res) => {
  try {
    const misOverview = require('../lib/books-mis'),
      period = req.query.period === undefined ? 'ytd' : String(req.query.period);
    if (!misOverview.PERIODS.includes(period)) return refuse(req, res, 400, 'PERIOD_UNKNOWN', 'Pick week, month so far, quarter or year to date.');
    const entity = ctx(req),
      asOfDay = agedAt(req), /* INT-03: the one as-at rule (E1) every dated read takes; no asOf = the shop's today, so a screen that asks for none is unchanged */
      seat = await misOverview.seatOf(req, entity, isOwner);
    res.json(await withEntity(entity, (handle) => misOverview.read(handle, entity, req, { period, today: asOfDay, fyMonth: Number(fyStart(req, asOfDay).slice(5, 7)), seat })));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

/** GET /trial-balance?asOf&from (from: each row also says opening and period debit and credit; the closing columns stay dr_minor · cr_minor) → { currency, asOf, rows: [{ code, name, dr_minor, cr_minor }], total_dr_minor, total_cr_minor, balanced, bank?: [{ account_id, code, name, currency, state: reconciled|unexplained|earlier|none_by_date|no_run|never|not_shared, period_to, statement_minor, books_signed_minor, unexplained_minor (absolute), books_now_minor, moved_minor, signed_at }] (rank 9: one line per bank account, the Bank page's own newest-sign-off rule; absent before b864) } */
// @does An as-at date in -> we read every account's debit and credit total -> the trial balance and whether it balances.
router.get('/trial-balance', auth, moneyReader, on, ...checked('GET /trial-balance'), async (req, res) => {
  try {
    if (await costBlindStops(req, res, ctx(req), REPORT_COST_BLIND_SAY)) return;
    const entityCtx = ctx(req),
      asOf = dateQ(req.query.asOf, today(req));
    const reportPeriod = require('../lib/books-report-period'),
      tbSeries = require('../lib/books-tb-series'),
      kind = tbSeries.compareKindOf(req.query.compare); /* ACC-471: none · month_before · last_year (the default, unchanged) · trend12 · side12 · quarters (the list and its refusal sentence: lib/books-tb-series) */
    if (!kind) return refuse(req, res, 400, 'COMPARE_UNKNOWN', tbSeries.COMPARE_UNKNOWN_SAY);
    const earlier = tbSeries.earlierDayOf(kind, asOf);
    const trialBalance = await withEntity(entityCtx, (handle) => tbSeries.readAll(BooksLib, Store, handle, entityCtx, { kind, asOf, currency: curOf(req), from: dateQ(req.query.from, null), ask: req }));
    res.json(await forBooksDoor(req, entityCtx, 'trial_balance', {
      currency: curOf(req),
      asOf,
      shown_as_at: asOf /* AUDBS (28 Nov): the heading says the day the figures were READ at: a report for any day you pick, future included, is headed with that day (Xero, QuickBooks, MYOB); never a capped day over figures of another */,
      fy_from: fyStart(req, asOf) /* the year the as-at day is in: the year each line reads its entries from */,
      rows: reportPeriod.compareTrialRows(trialBalance.rows, trialBalance.was && trialBalance.was.rows, curOf(req)).map((item) => tbSeries.lineOf(item, trialBalance)),
      over_rule: reportPeriod.overRule(curOf(req)) /* ASA 520: the one threshold a change is highlighted at, as the P&L states it */,
      ...tbSeries.seriesKeysOf(trialBalance), compare: tbSeries.compareBlockOf(trialBalance, kind, earlier) /* the day last year's figures are read at; null = no earlier figures (the first year of the books) */,
      total_dr_minor: trialBalance.total_dr_minor,
      total_cr_minor: trialBalance.total_cr_minor,
      balanced: trialBalance.balanced,
      ...tbSeries.periodTotalsOf(trialBalance), ...tbSeries.bankKeysOf(trialBalance),
      ...(trialBalance.bankMoves ? { bank_moves: trialBalance.bankMoves } : {})
    }));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** the P&L reads of GET /pl in one handle: the range, its comparison (none when that range ends before the books start: "before your books") and the columns when asked */
async function plReads(handle, e, req, { from, to, prior, colAsk }) {
  const now = await BooksLib.profitAndLoss(handle, e, from, to);
  const beforeBooks = !!prior && require('../lib/books-start').isBefore(prior.to, await require('../lib/books-start').startOf(handle, e, req.books)); /* PATTERN-A: a comparison range wholly before the books start is "before your books", not a $0 column */
  let priorPl = null;
  if (prior && !beforeBooks) priorPl = await BooksLib.profitAndLoss(handle, e, prior.from, prior.to).catch(logger.orElse('P&L: the comparison range could not be read — the page shows no comparison', null)); /* a range that leaves the financial year, or years before the books began: no comparison, said */
  return { now, was: priorPl, beforeBooks, columns: await colAsk.read(handle, e), classCodes: await Store.ledgerClassCodes(handle, e) /* BIZ-new-4: the Sales / cost-of-sales ledger codes, as the Overview reads them */ };
}
/** GET /pl?from&to | ?preset&step&compare → { currency, income, expense, profit_minor, profit_share_bp, by_line (each head and ledger: prior_minor, change_bp, share_bp), period, presets, compare } (inside one financial year; ACC-357: the same range last year beside it) */
// @does A date range in -> we read the income and expense accounts for the period -> the profit and loss with the profit.
router.get('/pl', auth, moneyReader, on, ...checked('GET /pl'), async (req, res) => {
  try {
    if (await costBlindStops(req, res, ctx(req), REPORT_COST_BLIND_SAY)) return;
    const e = ctx(req),
      reportPeriod = require('../lib/books-report-period');
    const { shopDay, many, picked, from, to, compareKind } = require('../lib/books-pl-compare').rangeOf(BooksLib, req, { shopDay: today(req), fyStartOf: (day) => fyStart(req, day), dateQ });
    const prior = compareKind === 'none' ? null : reportPeriod.priorOf({ from, to }, compareKind), colAsk = require('../lib/books-pl-columns').askOf(BooksLib, req, { from, to }, many); /* P-14: absent = no columns (today's answer unchanged); month | quarter = the range cut at the pack's own ends */
    if (colAsk.refuse) return refuse(req, res, colAsk.refuse.status || 400, colAsk.refuse.code, colAsk.refuse.message);
    const out = await withEntity(e, (handle) => plReads(handle, e, req, { from, to, prior, colAsk }));
    res.json(await forBooksDoor(req, e, 'pl', colAsk.finish(plAnswerOf({ currency: curOf(req), from, to, shopDay, out, picked, prior, compareKind }), out.columns, flat, curOf(req))));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/* ⭐ THE ONE DUE FIGURE (R73/R76): a party's open documents below are the NETTED bills (booksEngines.dues → books-engines.netOpen — net of its receipts on account), so oldest_due, the age buckets, the interest and the early-pay offer all read what is really owed; balance_minor is the engine's by_party. */
/** the whole dues answer this question reads, before the seat's cut and the page */
async function duesWholeOf(req, { withFinance, sides, asOf }) {
  const entity = ctx(req);
  const asPayables = Dues.isPayables(withFinance, req.query.side), byDay = require('../lib/books-credit-calendar').asks(req.query, withFinance); /* F4 Payables: the supplier side of CB Finance · the Credit calendar */
  const billNos = req.query.bill_nos === '1' && ((await require('../lib/cost').isCostBlind(req, entity)) ? 'customer' : 'all'); /* the Bills list's numbers; supplier ones only for a seat that may see costs */
  const { rows: dueRows, payables, tbControl, notItemised, calendar } = await withEntity(entity, (handle) => Dues.read(handle, entity, { req, byDay, fin: withFinance, pay: asPayables, sides, asOf, partyNames, control: req.query.control === '1', pattern: req.query.pattern === '1', billSearch: req.query.list === '1', billNos }));
  return {
    currency: curOf(req), asOf, calendar, parties: dueRows, total_minor: moneyOps.sumMinor(dueRows, curOf(req), (item) => item.balance_minor), needs: Dues.needsBySide(dueRows, sides), ...Dues.pageExtras(withFinance && sides.includes('debtors'), payables, dueRows, sides, curOf(req), notItemised), ...(tbControl ? { tb_control: tbControl } : {})
  };
}
/** the dues read: the page of parties (searched, sorted: lib/list-controls), or with idsOnly the ids of every party matching (the select-all of the list, at most 5,000) */
const duesRoute = (idsOnly) => async (req, res) => {
  try {
    /* ?finance=1: the Collections view (lib/books-dues financeRefusal says what it adds and who may see it) */
    const withFinance = req.query.finance === '1';
    if (withFinance && !require('../lib/seat-abilities').mayDo('collections', req)) return problem(req, res, Dues.financeRefusal(req.query.side));
    const sides = Dues.sidesOf(req.query.side), wrong = Dues.askRefusal(sides, req.query, withFinance);
    if (wrong) return refuse(req, res, 400, 'BOOKS_BAD_REQUEST', wrong, wrong); /* AX-F-07: a side that is neither was read as both */
    const entity = ctx(req), asOf = agedAt(req);
    /* PG-1: the whole set is built and totalled, the seat's cut is taken over the WHOLE answer, and only then is ONE page of parties cut (a blind seat's hidden total is decided once, never per page) */
    const whole = await forReader(req, entity, await duesWholeOf(req, { withFinance, sides, asOf }));
    const listed = require('../lib/dues-list-read').forRoute(req, entity, whole, { asOf, currency: curOf(req) }); /* ?list=1: the Dues and Payables pages' extras; may set whole.parties */
    const matched = ListControls.apply(DUES_ROUTE, Dues.listOf(whole.parties, req.query), req.query); /* listOf = the pay-pattern list: only who still owes; the seat's cut is already taken: a hidden figure sorts as missing, the order never ranks what was not sent */
    if (idsOnly) return res.json(ListControls.idsOf(DUES_ROUTE, matched));
    const answer = Object.assign({}, whole, Dues.pageOfParties(matched, pageLimit.firstPageOf(req.query, DUES_PAGE_DEFAULT, DUES_PAGE_MAX), req.query.after), Dues.lateHead(matched, req.query, curOf(req), whole.cost_hidden));
    answer.parties = require('../lib/dues-list-read').daysForLate(answer.parties, asOf, curOf(req), req.query.late); /* the late list's Days late column, and each customer's money of the age asked */
    if (req.query.count) answer.by_period = await require('../lib/books-dues-periods').columnsOf(req, entity, { asOf, sides, currency: curOf(req) }); /* requirement 17: the same ages at each period's end, under this route's own gate */
    res.json(await listed.fill(answer));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
};
// @does Customer or supplier side, optionally the finance view, a search and a sort in -> we read who owes what by age (limits and interest for the owner only) -> one page of the dues list.
router.get('/dues', auth, moneyReader, onDues, ...checked('GET /dues'), duesRoute(false));
// @does The same side, finance view and search in -> we read the same dues and hand out the party ids of everyone matching, at most 5,000 -> the ids and their count.
router.get('/dues/ids', auth, moneyReader, onDues, ...checked('GET /dues/ids'), (req, res) => duesRoute(true)(req, res).catch((err) => problem(req, res, refusalOf(err, req)))); /* duesRoute answers its own refusals; this net keeps the one error shape visible on the route */
/** the P&L answer's comparison block: the comparison range's totals and each change in basis points, money and over-the-rule (moved out of plAnswerOf unchanged: the figures are the books' own) */
function plCompareBlockOf(reportPeriod, { priorPl, profitLoss, currency, compareKind, prior }) {
  return {
    how: compareKind,
    from: prior.from,
    to: prior.to,
    total_income_minor: priorPl.total_income_minor,
    total_expense_minor: priorPl.total_expenses_minor,
    profit_minor: priorPl.profit_minor,
    income_change_bp: reportPeriod.changeOf(profitLoss.total_income_minor, priorPl.total_income_minor, currency),
    expense_change_bp: reportPeriod.changeOf(profitLoss.total_expenses_minor, priorPl.total_expenses_minor, currency),
    profit_change_bp: reportPeriod.changeOf(profitLoss.profit_minor, priorPl.profit_minor, currency),
    income_change_minor: moneyOps.diffMinor(profitLoss.total_income_minor, priorPl.total_income_minor, currency),
    expense_change_minor: moneyOps.diffMinor(profitLoss.total_expenses_minor, priorPl.total_expenses_minor, currency),
    profit_change_minor: moneyOps.diffMinor(profitLoss.profit_minor, priorPl.profit_minor, currency),
    income_change_over: reportPeriod.overThreshold(profitLoss.total_income_minor, priorPl.total_income_minor, currency),
    expense_change_over: reportPeriod.overThreshold(profitLoss.total_expenses_minor, priorPl.total_expenses_minor, currency),
    profit_change_over: reportPeriod.overThreshold(profitLoss.profit_minor, priorPl.profit_minor, currency)
  };
}
/** one side's lines of the P&L, each with its change against the comparison range (moved out of plAnswerOf unchanged: the figures are the books' own) */
function plCompareOf(reportPeriod, { priorPl, profitLoss, currency }, lines, side) {
  return reportPeriod.compareLines(lines, priorPl && (side === 'income' ? priorPl.income : priorPl.expenses), profitLoss.total_income_minor, priorPl ? priorPl.total_income_minor : null, currency);
}
/** the profit-and-loss answer's body: the period's figures, each line's change against the comparison range, and the page's presets (the figures are the books' own, never added here) */
function plAnswerOf({ currency, from, to, shopDay, out, picked, prior, compareKind }) {
  const reportPeriod = require('../lib/books-report-period');
  const profitLoss = out.now,
    /* F-66: a comparison range that holds no income and no expense (before the books began) is NO comparison — never a "Last year A$0.00" with a change of the whole figure, like the trial balance and the balance sheet */
    priorPl = reportPeriod.withFigures(out.was);
  const withCompare = (lines, side) => plCompareOf(reportPeriod, { priorPl, profitLoss, currency }, lines, side);
  return {
    currency,
    from,
    to,
    income: flat(profitLoss.income),
    expense: flat(profitLoss.expenses),
    total_income_minor: profitLoss.total_income_minor,
    total_expense_minor: profitLoss.total_expenses_minor,
    profit_minor: profitLoss.profit_minor,
    gross_profit: reportPeriod.grossOf(taggedFlat(profitLoss.income, out.classCodes), taggedFlat(profitLoss.expenses, out.classCodes), currency) /* W18: sales less the cost of sales by account role; null when the period has no sales account */,
    profit_share_bp: reportPeriod.shareOf(profitLoss.profit_minor, profitLoss.total_income_minor, currency),
    total_income_share_bp: reportPeriod.shareOf(profitLoss.total_income_minor, profitLoss.total_income_minor, currency),
    total_expense_share_bp: reportPeriod.shareOf(profitLoss.total_expenses_minor, profitLoss.total_income_minor, currency),
    by_line: { income: withCompare(profitLoss.income, 'income'), expense: withCompare(profitLoss.expenses, 'expense') },
    over_rule: reportPeriod.overRule(currency) /* ASA 520: the one threshold a change is highlighted at, stated for the page's note */,
    period: Object.assign({ preset: picked ? picked.preset : 'custom', step: picked ? picked.step : 0, can_next: picked ? picked.can_next : false }, { from, to }, reportPeriod.throughOf(to, shopDay)) /* F-67: a range that runs past today says the day it is read to (the year box heads "1 Jul – 30 Jun" otherwise: the year to come) */,
    presets: reportPeriod.PRESETS.map(([id, label]) => ({ id, label })),
    compare_before_books: out.beforeBooks /* PATTERN-A: the comparison range ends before the books start: the page says so instead of a $0 column */,
    compare: priorPl ? plCompareBlockOf(reportPeriod, { priorPl, profitLoss, currency, compareKind, prior }) : null
  };
}
/** GET /bs: a head's subtotal per figure, summed here from the very ledgers it lists (the page never adds) */
function bsGroupsOf(list) {
  const heads = new Map();
  list.forEach((item) => {
    const key = item.group ? item.group.code : '_';
    const head = heads.get(key) || heads.set(key, { code: item.group ? item.group.code : null, name: item.group ? item.group.name : null, amount_minor: 0, prior_month_minor: 0, prior_year_minor: 0 }).get(key);
    head.amount_minor += item.amount_minor;
    ['prior_month_minor', 'prior_year_minor'].forEach((k) => (head[k] = head[k] == null || item[k] == null ? null : head[k] + item[k]));
  });
  return [...heads.values()];
}
/** GET /bs?asOf | ?kind&step (with ?by=month&from=YYYY-MM&to=YYYY-MM, 13 months or fewer, one more key: by_month { months, first, balanced, totals, rows, groups }) → { as_at, net_assets_minor, net_assets_ok, compare: { month, year }, each ledger: prior_month_minor · prior_year_minor · group; currency, assets, liabilities, equity, total_assets_minor, total_liab_equity_minor, balanced, by_line,
 *  schedule_iii: { equity_and_liabilities: { heads, total_minor }, assets: { heads, total_minor }, balanced, difference_minor } } */
// @does An as-at date in -> we read assets, liabilities and equity -> the balance sheet and whether it balances.
router.get('/bs', auth, moneyReader, on, ...checked('GET /bs'), async (req, res) => {
  try {
    if (await costBlindStops(req, res, ctx(req), REPORT_COST_BLIND_SAY)) return;
    const e = ctx(req),
      reportPeriod = require('../lib/books-report-period'),
      shopDay = today(req),
      fyMonth = Number(fyStart(req, shopDay).slice(5, 7));
    /* ACC-357 (W15-119): "as at" a shopDay, or a kind (today · month end · year end) stepped with ‹ ›; the prior month and the prior year beside it, in ONE view (beyond QuickBooks, which cannot) */
    const picked = req.query.kind ? reportPeriod.asAtOf({ kind: req.query.kind, step: req.query.step }, shopDay, fyMonth) : null;
    const asOf = picked ? picked.as_at : dateQ(req.query.count ? req.query.last : req.query.asOf, shopDay); /* with a count the sheet stands at the last period's day */
    const out = await withEntity(e, (handle) => BsSheet.sheetWith(handle, { req, entity: e, currency: curOf(req), asOf, shopDay, groupsOf: bsGroupsOf })); /* ACC-475: the sheet, and by_month when asked */
    res.json(await forBooksDoor(req, e, 'bs', Object.assign({ currency: curOf(req), asOf, shown_as_at: asOf /* AUDBS: the day the figures are read at, the heading's day (not capped to today) */, fy_from: fyStart(req, asOf), as_at: picked || { kind: 'custom', step: 0, as_at: asOf, can_next: false } }, out)));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/* ── payments: record → propose → confirm ─────────────────────────────────────────────────────────────────── */

/**
 * POST /payments { party_id, direction: in|out, amount_minor, currency, mode, reference?, cheque?: { number, bank, date },
 * received_at?, client_ref? } → { ok, payment: { payment_id, status: 'recorded' | 'cheque_received', duplicate }, posted }
 * The payment row and its entry are ONE transaction: a refusal (a locked month) leaves nothing half-recorded.
 * ⭐ client_ref: the same ref again → 200, the FIRST payment (duplicate: true) and its entry — never a second posting.
 * ⚠️ Refused in words (422): a party on neither of the shop's lists; a date before the ledger began or in the future.
 * A cheque posts only when it CLEARS (C3) — until then it is a status row, and there is nothing to propose.
 */
/** the body's payment mode when it is one the shop's country pack takes (lower-cased), a cheque included — a payment records one — else null (ACC-300: P().modesOf, the one list) */
function knownMode(body, shop) {
  const given = String(body.mode || '').toLowerCase();
  return Period().modesOf(shop, { cheque: true }).indexOf(given) >= 0 ? given : null;
}
/** how the body wants the money spread: 'none' · 'oldest_first', else null (the books decide) */
function allocateOf(body) {
  return body.allocate === 'none' ? 'none' : body.allocate === 'oldest_first' ? 'oldest_first' : null;
}
const { directionOf, payOut } = require('../lib/pay-out-gate').make({ UUID, isOwner, isInHouseAccountant, ctx, withEntity, store: Store, problem, refusalOf }); /* FIN-79 directionOf · AK-F-02 payOut: who may pay a supplier */
/** the party a body names (party_id, else party), '' when neither */
const partyIdOf = (body) => String(body.party_id || body.party || '');
/** the bill-by-bill split a body spells out, null when it names none (the books then decide) */
const spreadOf = (body) => (Array.isArray(body.allocations) && body.allocations.length ? body.allocations : null);
/** the payment question a body asks — shared by /payments/preview and /payments; a refusal is { status, words } */
function paymentQuestion(req, needMode, fxRate) {
  const body = req.body || {}, currency = String(curOf(req)).toUpperCase(), party = partyIdOf(body);
  if (!UUID.test(party)) return { refuse: { status: 400, words: 'Which party?' } };
  const paidIn = paidInOf(body, currency, fxRate);
  if (paidIn.refuse) return paidIn;
  const amount_minor = minorAsked(body, paidIn.currency);
  if (!(amount_minor > 0)) return { refuse: { status: 400, words: 'How much?' } };
  const direction = directionOf(body); if (!direction) return { refuse: { status: 400, words: 'Is this money in or out?' } };
  const mode = knownMode(body, req.books);
  if (needMode && !mode) return { refuse: { status: 400, words: 'Paid how — ' + Period().modeList(Period().modesOf(req.books, { cheque: true })) + '?' } };
  const allocate = allocateOf(body), allocations = spreadOf(body);
  return { party, direction, amount_minor, cur: paidIn.currency, ledger: currency, mode, allocate, allocations, country: req.books && req.books.country };
}
/** ⭐ ACC-377: the currency a payment is made in — a FOREIGN one only when it states the bank's rate (fx_rate); without one the ledger's own currency is the only one */
function paidInOf(body, ledgerCurrency, fxRate) {
  const asked = String(body.currency || '').toUpperCase();
  if (!asked || asked === ledgerCurrency) return { currency: ledgerCurrency };
  if (fxRate == null || fxRate === '') return { refuse: { status: 422, words: 'This ledger is kept in ' + ledgerCurrency + '.' } };
  return { currency: asked };
}
/** M30: the advice, ready to send — from the facts just written (no second read of the bills); a replay carries none (its row already answers), nor does a foreign payment yet (its words say the rate) */
async function adviceOf(req, handle, entity, facts) {
  const { question, rec, payer, date, reference } = facts;
  if (rec.payment.duplicate || rec.fx) return null;
  const paid = { payment_id: rec.payment.payment_id, party_id: question.party, direction: question.direction, amount_minor: question.amount_minor, currency: question.cur, mode: question.mode, reference: reference || null, received_at: date };
  return BooksLib.adviceFor(handle, entity, paid, {
    level: levelOf(req),
    me: await meName(req, handle, entity),
    names: payer.names,
    ready: await Store.adviceReady(handle, entity),
    settled: rec.outcome.settled,
    on_account_minor: rec.outcome.on_account_minor,
    entry_no: rec.posted && rec.posted.entry_no,
    entry_id: rec.posted && rec.posted.entry_id
  });
}
/** a recorded payment's outcome in words: foreign → lib/books-fx-payment (the settlement's figures), any other → books.paymentOutcome */
function outcomeFor(handle, entity, question, rec, name) {
  const paid = { party_id: question.party, direction: question.direction, amount_minor: question.amount_minor, mode: question.mode };
  if (rec.fx) return require('../lib/books-fx-payment').fxPaymentOutcome(handle, entity, { ...paid, currency: question.ledger }, rec.payment.payment_id, rec.allocation, name, rec.fx);
  return BooksLib.paymentOutcome(handle, entity, { ...paid, currency: question.cur }, rec.payment.payment_id, rec.allocation, name);
}
/** the party as the words and the advice need it — the display name (else the nickname the lists keep; "this party" when neither is known), whether it is ON the rail
 *  (books-store parties: can it receive a chit), and the names map itself so the same read serves the outcome and the advice (M30) */
async function partyOf(db, e, party) {
  const names = await partyNames(db, e),
    partyRow = names.get(String(party)) || {};
  return { names, name: partyRow.name || partyRow.nickname || 'this party', on_rail: partyRow.on_rail === true };
}
/** M30: who is asking (viewer · commenter · editor — lib/access, the rail ladder) and the shop's own name (the advice names its sender; a co-assist's token names the person) */
const levelOf = (req) => require('../lib/access').levelOf(req.identity);
/** the signed-in person's display name, for the made-by words */
async function meName(req, db, entity) {
  return req.identity && req.identity.identity_type === 'entity' && req.identity.display_name ? req.identity.display_name : (await Store.shopName(db, entity)) || 'We';
}
/* RAIL-146i/m/n: the three reader cuts (forReader, forPayer, forBooksDoor) live in lib/seat-cut.js (ONEP-4): ONE can_see_costs read, the dues-view rules, the owner's bytes untouched */
const { forReader, forPayer, forBooksDoor } = require('../lib/seat-cut');
/** MONEY-01 A7: the four reports show costs and margins, so a reader without can_see_costs is refused in these words (fail closed; no cost-stripped variant) */
const REPORT_COST_BLIND_SAY = 'Your access does not include costs and margins, so this report is hidden.';
/** B3: a kept bank statement shows every supplier payment, so a reader without can_see_costs is refused (403 COST_BLIND) — the SAME ONE test /bank/rail asks (lib/cost.isCostBlind, fail-closed; a grant's can_see_costs rides the acting identity). true = answered. */
async function costBlindStops(req, res, entity, words) {
  if (!(await require('../lib/cost').isCostBlind(req, entity))) return false;
  const said = words || require('../lib/cost').COST_BLIND_READ_SAY;
  problem(req, res, { status: 403, code: 'COST_BLIND', detail: said, legacy: { error: 'Not permitted', message: said } });
  return true;
}
/** POST /payments/preview — W1–W4 and the 409 share one shape: { code: 'ALREADY_PAID', error, message: words, warnings } */
function alreadyPaid(res, err) {
  /* FIN-53: the title follows the list — "Already paid?" for the same money twice, "More than is owed" for W1/W2 alone (books.warningTitle) */
  const title = err.title || 'Already paid?',
    req = res.req,
    said = (seen) => problem(req, res, { status: 409, code: 'ALREADY_PAID', detail: seen.message, legacy: Object.assign({ error: title, message: seen.message, warnings: seen.warnings }, seen.cost_hidden ? { cost_hidden: true } : {}) });
  const plain = { message: err.message, warnings: err.warnings || [] };
  const direction = err.direction || (req.body || {}).direction; /* RAIL-146n: a chit's Mark-paid sends no body direction, so the books' error carries it */
  if (direction !== 'out') return said(plain); /* a customer's payment and a chit's Mark-paid (routes/chits payFailure): as before, synchronously */
  /* RAIL-146m R7: the sentence names what is open, so a blind payer to a supplier reads the title alone and the warnings without their figures */
  return forPayer(req, ctx(req), 'refusal', 'out', plain).then((seen) => said(seen.cost_hidden ? Object.assign(seen, { message: title }) : seen));
}

/**
 * POST /payments/preview { party_id, direction, amount_minor, currency, allocate?: 'oldest_first'|'none' } — NO WRITE (M26, SPEC-payments §4.1)
 * → { currency, party: { party_id, name }, open_minor, proposal: [{ against_ref, bill_no, due_date, open_minor, due_minor, apply_minor, disputed }],
 *     apply_minor, on_account_minor, held: null | { minor, bills, said, words }, skipped, warnings: [{ code, words, entry_no? }], words }
 * The proposal is B.proposeFor (the one function /propose and the one-call record use); the warnings are the duplicate rule
 * (PAY D5: W1–W4, 24 h). The web paints them; it composes none of the words.
 */
// @does A party, amount and mode in -> we work out how the payment would settle the open bills, posting nothing -> a preview with the proposed split and warnings.
router.post('/payments/preview', auth, noKey, on, ...checked('POST /payments/preview'), async (req, res) => {
  try {
    const e = ctx(req),
      question = paymentQuestion(req, false);
    if (question.refuse) return refuseQuote(req, res, question.refuse);
    const out = await withEntity(e, async (handle) => {
      const partyRow = await partyOf(handle, e, question.party),
        name = partyRow.name;
      const prop = await BooksLib.proposeFor(handle, e, { party: question.party, direction: question.direction, amount_minor: question.amount_minor, currency: question.cur });
      /* W15-95 / W15-96: `checks: true` (the bill list under a party, the Pay confirm) adds each open bill's own amount, its mark and its evidence flag — the Day book's own sources */
      const marking = (req.body || {}).checks === true ? await require('../lib/bill-checks').attach(handle, e, req, prop, { pack: BooksLib.packOf(req.books), cur: curOf(req) }) : null;
      const warnings = await BooksLib.duplicateWarnings(
        handle,
        e,
        { party: question.party, direction: question.direction, amount_minor: question.amount_minor, allocate: question.allocate, allocations: question.allocations, country: question.country, sheet: true },
        prop,
        name
      );
      /* M30: on_rail — the popup says "Tally Test is not on ChitBridge" before anything is recorded (SPEC §1.3) */
      return {
        currency: prop.currency, bills_currency: prop.bills_currency,
        party: { party_id: question.party, name, on_rail: partyRow.on_rail },
        open_minor: prop.open_minor,
        proposal: prop.proposal,
        apply_minor: prop.apply_minor,
        on_account_minor: prop.on_account_minor, held: prop.held /* payhold-1224: the part an open dispute holds, with its bill numbers and the sentence (null when none) */,
        skipped: prop.skipped,
        why: prop.why,
        warnings,
        words: BooksLib.previewWords(prop, name, question.direction),
        side: await BooksLib.paySide(handle, e, question.party, question.direction), /* FIN-146b: record-time side, the same reader recordPayment asks */
        mark_actions: marking ? marking.mark_actions : undefined,
        checks: marking ? true : undefined /* says the rows below carry the bill checks, so a caller never mistakes an older answer for "every bill paid" */
      };
    });
    res.json(await forPayer(req, e, 'preview', question.direction, { currency: out.currency, bills_currency: out.bills_currency, party: out.party, open_minor: out.open_minor, proposal: out.proposal, apply_minor: out.apply_minor, on_account_minor: out.on_account_minor, held: out.held, skipped: out.skipped, why: out.why, warnings: out.warnings, words: out.words, ...(out.checks ? { mark_actions: out.mark_actions, checks: true } : {}) }, out.side));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/**
 * POST /payments { party_id, direction: in|out, amount_minor, currency, mode, reference?, cheque?: { number, bank, date }, received_at?, client_ref?,
 *                  allocations?: [{ against_ref, amount_minor }], allocate?: 'oldest_first'|'none', acknowledge?: [codes] }
 * → { ok, payment: { payment_id, status: 'recorded' | 'cheque_received', duplicate }, posted, allocation: null | { settled, items, allocated_minor },
 *     outcome: { words, settled: [{ against_ref, bill_no, amount_minor, open_after_minor }], applied_minor, on_account_minor, balance_minor, balance_words },
 *     advice: null (a replay) | the GET /payments/:id/advice answer (M30: party.on_rail · may.send_advice / share_advice · words · body — the ready chit send body · share) }
 * ⭐ ONE CALL, ONE TRANSACTION (M26): the payment row, its entry and the bills it settles commit together or not at all — a refused
 *   allocation (confirmItems) rolls the payment back with it. `allocate: 'oldest_first'` with no list = the server's own proposal.
 * ⭐ client_ref: the same ref again → 200, the FIRST payment (duplicate: true) and its entry — never a second posting; a replay is
 *   answered BEFORE the duplicate rule looks at the new body.
 * ⭐ THE DUPLICATE RULE (PAY D5, W1–W4): a warning not named in `acknowledge` → 409 ALREADY_PAID with the words and the warnings;
 *   nothing is written. The web's "Pay as advance" button is what sets `acknowledge`.
 * ⚠️ Refused in words (422): a party on neither of the shop's lists; a date before the ledger began or in the future.
 * A cheque posts only when it CLEARS (C3) — until then it is a status row, and there is nothing to propose.
 */
/** the bills a payment body names: { against_ref, amount_minor } with the money rounded to the shop's currency; null when the body names none */
const allocationsOf = (body, currency) => require('../lib/books-input').billsOf(body.allocations, currency);
/** what a payment's body adds to its question: the day, the cheque, the acknowledged codes, the client_ref and the bills named */
function paymentExtras(req, body, question) {
  const { party, direction, amount_minor, cur: currency, mode, allocate } = question;
  const date = dateQ(body.received_at || body.date, today(req));
  const { chq: cheque, acknowledged } = require('../lib/books-input').payExtras(body); /* the cheque object, and the acknowledged codes (a code, or { code, over_minor } — books.acknowledgements reads both) */
  const client_ref = clientRef(body.client_ref);
  const allocations = allocationsOf(body, curOf(req));
  return { party, direction, amount_minor, currency, mode, allocate, date, cheque, acknowledged, client_ref, allocations };
}
/** ⭐ the payment row and its entry are ONE transaction (B.recordPayment) — a refusal leaves nothing half-recorded → the record with its outcome, advice and side */
async function recordPaymentIn(handle, e, req, body, question, extras) {
  const { party, direction, amount_minor, currency, mode, allocate, date, cheque, acknowledged, client_ref, allocations } = extras;
  const partyRow = await partyOf(handle, e, party), name = partyRow.name;
  await require('../lib/bank-pay-needs').askIfBankLine(handle, e, { bank_line: body.bank_line, direction, allocations, party, amount_minor, currency: curOf(req) }); /* BB-P1-3: a bank line to a party with no account and no bill is asked, never posted on account */
  /* the duplicate rule runs INSIDE recordPayment (p.warn), after its gates (a replay answers first; a stranger or a bad date is a 422) */
  const rec = await BooksLib.recordPayment(handle, e, {
    party_id: party,
    direction,
    amount_minor,
    currency: currency,
    fx_rate: body.fx_rate, settles: body.settles, setting: req.books, /* ACC-377: the bank's rate, or how much foreign bill this payment settles */
    mode, account: body.account, /* BANK-SECOND-ACCOUNT-1: the shop's own cash or bank ledger the payment settles in (a code); absent = the mode's role */
    reference: body.reference,
    cheque_no: cheque.number || cheque.no || body.cheque_no,
    cheque_bank: cheque.bank || body.cheque_bank,
    cheque_date: require('../lib/books-period').dateGiven(cheque.date || cheque.dated || body.cheque_date, 'cheque.date', null) /* FIN-82: a given day that is not one is DATE_INVALID, never dropped */,
    received_at: date,
    client_ref,
    by: byOf(req),
    note_if_moved: body.if_locked === 'next_open', /* W15-85a: the api writes the payment's narration, so it adds the "<Month> locked" note */
    strict_date: body.if_locked !== 'next_open', /* l16 banklock: the owner's own press on a bank line in a locked month; its date stays received_at */
    allocations,
    allocate,
    warn: { acknowledge: acknowledged, country: question.country, name, sheet: true } /* payhold-1224: the Pay sheet's own request; under a hold its advance or cheque is asked too */
  });
  if (!rec.payment.duplicate) rec.outcome = await outcomeFor(handle, e, question, rec, name);
  rec.advice = await adviceOf(req, handle, e, { question: question, rec, payer: partyRow, date, reference: body.reference });
  rec.side = await BooksLib.paySide(handle, e, party, direction, { payment_id: rec.payment.payment_id }); return rec; /* FIN-146b: the one side reader; the answer below names its own keys, so this never reaches the body */
}
/** a bill settled here is a step of R-1400 (lib/bill-privacy) — after the commit, best effort, as /confirm does for "Choose the bills" */
async function billMoneySteps(req, e, out) {
  if (out.allocation && out.allocation.settled && out.allocation.settled.length) {
    try {
      const paymentRow = await withEntity(e, (handle) => Store.payment(handle, e, out.payment.payment_id));
      const billPrivacy = require('../lib/bill-privacy');
      await billPrivacy.moneySteps(e, paymentRow, out.allocation.settled, { id: byOf(req), name: (req.identity && req.identity.display_name) || null }, (failure) => billPrivacy.raiseStepTicket(e, paymentRow, failure)); /* FIN-71: a failed bill step raises ONE deduped ticket */
    } catch (e2) {
      logger.warn('bill money steps failed after the payment was recorded', { code: e2.code, request_id: req.id, reason: e2.message });
    }
  }
}

// @does A party, amount and mode in -> we record money received or paid and settle open bills (a cheque waits until it clears); a repeat is ignored -> the payment and what it settled (editors).
router.post('/payments', auth, noKey, editor, payOut('body'), onceOnly, on, ...checked('POST /payments'), require('../lib/books-approval').paymentGate, async (req, res) => {
  try {
    const e = ctx(req),
      body = req.body || {},
      question = paymentQuestion(req, true, body.fx_rate);
    if (question.refuse) return refuseQuote(req, res, question.refuse);
    const extras = paymentExtras(req, body, question);
    const out = await withEntity(e, (handle) => recordPaymentIn(handle, e, req, body, question, extras));
    await billMoneySteps(req, e, out);
    res.json(await forPayer(req, e, 'record', extras.direction, { ok: true, payment: out.payment, posted: out.posted, allocation: out.allocation, outcome: out.outcome, advice: out.advice }, out.side)); /* a replay has no allocation or outcome: undefined leaves the JSON as before */
  } catch (err) {
    if (err && err.code === 'ALREADY_PAID') return alreadyPaid(res, err);
    problem(req, res, refusalOf(err, req));
  }
});
/**
 * GET /payments/:id/advice (M30, SPEC-payments §3 · §4.3) → { currency, payment_id, party: { party_id, name, on_rail }, advice: { chit_id, state, shared_at },
 *   may: { send_advice: { ok } | { ok: false, why, say }, share_advice: … }, words, body: the POST /api/chits/send body | null, share: { text, wa, mailto } | null }
 * ⭐ THE UNIT PAINTS, THE SERVER DECIDES: "Send advice" and "Share" are always shown; `may` says whether THIS login may press each, with the sentence
 *   to grey it by — the same B.adviceMay the PATCH enforces. The web sends the chit (`body`, client_ref 'advice:pay:<id>' — /send dedupes) and then PATCHes
 *   advice_chit_id. Before b285 runs: state 'none', may.*.why 'not_available' with its words — never a 500.
 */
// @does A payment id in -> we read whether a payment advice was sent to the other party and what may be done next -> the advice state.
router.get('/payments/:id/advice', auth, noKey, on, ...checked('GET /payments/:id/advice'), async (req, res) => {
  try {
    const e = ctx(req),
      id = String(req.params.id);
    if (!UUID.test(id)) return refuse(req, res, 404, 'NOT_FOUND', 'Not found', 'No such payment.');
    const out = await withEntity(e, async (handle) => {
      const p = await Store.payment(handle, e, id);
      if (!p) return null;
      const found = {}, advice = await BooksLib.adviceFor(handle, e, p, { level: levelOf(req), me: await meName(req, handle, e), names: await partyNames(handle, e), ready: await Store.adviceReady(handle, e), found });
      const side = (await require('../lib/books-pay-side').sideOfAccount(BooksLib.controlOf, handle, e, found.pay_account_id)) || await BooksLib.paySide(handle, e, p.party_id, p.direction, { payment_id: p.payment_id }); /* the side from the rows the advice read already holds; the full reader only when the payment has no rows yet */
      return Object.assign(advice, { direction: p.direction, side }); /* RAIL-146m: the side decides who may read the figures (FIN-146b: the derived side) */
    });
    if (!out) return refuse(req, res, 404, 'NOT_FOUND', 'Not found', 'No such payment.');
    res.json(await forPayer(req, e, 'advice', out.direction, { currency: curOf(req), payment_id: out.payment_id, party: out.party, advice: out.advice, may: out.may, words: out.words, body: out.body, share: out.share }, out.side));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/**
 * GET /bank/rail?from&to (BR1) — THE RAIL LEG of the bank reconciliation the device runs (DECISIONS: the statement never leaves the device; the
 *   page asks only for what the other party already TOLD us): → { currency, from, to, me, rail_chits: [{ chit_id, direction, status, created_at,
 *   party: { id, name }, business_json: { kind, currency, payment_advice | bank_query }, line_items: [{ ref_chit_id, bill_no, applied_minor }] }],
 *   parties: [{ party_id, name }] (on the rail — who may be ASKED), books: { parties: [{ id, name, kind }] (EVERY customer and supplier — who a line may name), open_items: [{ ref, bill_no, party, side, open_minor, currency, due_date }] (the open invoices and bills — lib/bank-open, M4) }, may: { ask: { ok } | { ok: false, why, say } } }
 *   ONE read of my advice + bank-question copies (S.bankRailChits, bounded) and the party list (one read). No money is computed here: the engine
 *   (bank-recon railPayments · explain) does it on the device. `may.ask` is the rail ladder (lib/rail byLevel) — POST /api/chits/send decides again.
 *   Who may call: any login of the shop with the Ledger on (a viewer reads; its Ask is greyed with the sentence). A key (counter) may not (noKey).
 */
// @does A date range of 400 days or fewer in -> we read the money chits on the rail for that range, to be matched against a bank statement -> the chits by day.
router.get('/bank/rail', auth, bankRecordReader, on, ...checked('GET /bank/rail'), async (req, res) => {
  try {
    const entity = ctx(req),
      to = dateQ(req.query.to, today(req)),
      from0 = dateQ(req.query.from, to);
    const from = from0 > to ? to : from0;
    if ((Date.parse(to) - Date.parse(from)) / 86400000 > 400)
      return refuse(req, res, 400, 'BOOKS_BAD_REQUEST', 'Too long', 'Choose a statement of 400 days or fewer.');
    const out = await withEntity(entity, async (handle) => {
      const rows = await Store.bankRailChits(handle, entity, from, to, 500);
      const names = await partyNames(handle, entity);
      const withCosts = !(await require('../lib/cost').isCostBlind(req, entity)); /* a supplier's bills are cost money (RAIL-146i) */
      const books = await require('../lib/bank-open').openDocuments(handle, entity, { names, currency: curOf(req), withCosts, chart: await Store.accounts(handle, entity), shopDay: today(req) }); /* W-56: card_sales = what the card clearing ledger still holds, so a settlement with nothing open to clear is asked, not cleared */
      return { rows, names, books, me: await meName(req, handle, entity) };
    });
    const rail = require('../lib/rail'),
      askBlock = rail.byLevel(levelOf(req), 'ask');
    const parties = [...out.names.values()]
      .filter((item) => item.on_rail)
      .map((item) => ({ party_id: item.party_id, name: item.nickname || item.name || null }));
    /* ⚠️ `rail_chits`, never `chits`: the web's api() collapses a `chits` array and would drop parties / may (core.js unwrap) */
    res.json({ currency: curOf(req), from, to, me: out.me, rail_chits: require('../lib/bank-open').railChitsOf(req, out.rows), parties, books: out.books, may: { ask: askBlock ? { ok: false, why: askBlock, say: rail.say(askBlock) } : { ok: true } } });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/* ── FIN-70 · THE BANK RECONCILIATION RECORD (lib/bank-rec-log, b864 bank_rec_log): the page's step actions and its signed statement, insert-only, who and when stamped HERE.
   Writes are the editor's (a viewer, the auditor, cannot); the read is any login with the Ledger on (the ACC-176 guest actor reads at viewer level). Before b864: 503 in words, the page keeps its marks on the device. ── */
const BANK_LOG = require('../lib/bank-rec-log');
/** the bank ledger a body or query names (code, role or id) inside this transaction, or the 404 */
async function bankAccountOf(handle, entity, key, write) {
  const chart = await Store.accounts(handle, entity),
    account = BANK_LOG.accountIn(chart, key);
  if (!account) throw Object.assign(new Error('That bank account was not found.'), { code: 'BOOKS_NOT_FOUND' });
  return write ? BANK_LOG.bankOnly(chart, account) : account; /* BA-F-07: a mark or a sign-off only on a bank ledger */
}
/** POST /bank/marks { account, file_hash?, marks: [{ act: accept|undo|note|attach, key, how?, chits?, ledger?, text?, ref? }] } → { marks: [row], by, at } — editor; insert-only, one transaction. `by` and `at` are the server's. */
// @does A bank account and marks (accept, undo, note, attach) in -> we append them to that account's reconciliation log -> the saved marks (editors).
router.post('/bank/marks', auth, noKey, editor, bankWriter, on, ...checked('POST /bank/marks'), async (req, res) => {
  try {
    const e = ctx(req), body = req.body || {};
    const marks = await withEntity(e, async (handle) => BANK_LOG.appendMarks(handle, e, await bankAccountOf(handle, e, body.account, true), body, byOf(req), actingOf(req)));
    res.status(201).json({ marks });
  } catch (err) {
    if (err && err.code === 'BOOKS_NOT_MIGRATED') return problem(req, res, { status: 503, code: err.code, detail: err.message, legacy: { code: err.code, error: err.message, message: err.message } }); /* before b864: the shared record is not set up, in words (the same answer refusalOf gives) */
    problem(req, res, refusalOf(err, req));
  }
});
/** a statement sign-off's refusals answered in words, by code (BOOKS_NOT_MIGRATED 503; CURRENCY_MISMATCH, STATEMENT_ALREADY_SIGNED AM-F-04, BOOKS_FIGURE_DIFFERS WALK U U-F-02: 409) → the problem to send, or null (refusalOf answers any other error) */
const STATEMENT_FAULT_STATUS = { BOOKS_NOT_MIGRATED: 503, CURRENCY_MISMATCH: 409, STATEMENT_ALREADY_SIGNED: 409, BOOKS_FIGURE_DIFFERS: 409 };
/** the refusal a bank-statement read answers for a thrown fault, or null when it is not one */
function statementFault(err) {
  const status = err && STATEMENT_FAULT_STATUS[err.code];
  if (!status) return null;
  const legacy = { code: err.code, error: err.message, message: err.message }; if (err.code === 'CURRENCY_MISMATCH') legacy.field = err.field;
  return { status, code: err.code, detail: err.message, legacy };
}
/** AM-F-05 (Athi, 22 Nov): a sign-off for a period that ends in a LOCKED month waits on the Waiting list, in words (the owner's press posts it) → { waiting } or { statement } */
async function signOffStatement(req, entity, body) {
  const lockedWait = require('../lib/books-locked-wait');
  return withEntity(entity, async (handle) => {
    const account = await bankAccountOf(handle, entity, body.account, true);
    const held = await require('../lib/bank-rec-signoff').heldOnTheBooks(handle, entity, req.books, body.period_to);
    if (held) return { waiting: { words: await lockedWait.parkStatement(handle, entity, account, body, { by: byOf(req), acting: actingOf(req) }, held), posts_on: held.posts_on } };
    return { statement: await BANK_LOG.appendStatement(handle, entity, account, curOf(req), body, byOf(req), actingOf(req)) };
  });
}
/** POST /bank/statements { account, period_from, period_to, opening_minor, closing_bank_minor, closing_books_minor, difference_minor, exceptions_minor, statement_end (the statement's last day; the sign-off may not run past it: 409 BANK_SIGNOFF_PAST_STATEMENT; absent = kept as not recorded), unmatched_lines (the statement lines still needing a decision; above 0 = 409 BANK_LINES_UNMATCHED), currency, file_hash } → { statement } — editor; the carried BRS figures, a re-sign is a new row. A bank/books difference the server works out from the figures that is not nil = 409 BANK_SIGNOFF_DIFFERENCE (Athi 29 Nov: no month is signed with a difference; sign-offs already stored are not refused retroactively). */
// @does A bank account with its period, opening and closing balances in -> we store the reconciled statement in the log -> the saved statement (editors).
router.post('/bank/statements', auth, noKey, editor, bankWriter, on, declaresStatuses([503]), ...checked('POST /bank/statements'), async (req, res) => {
  try {
    const e = ctx(req),
      body = req.body || {};
    const made = await signOffStatement(req, e, body);
    if (made.waiting) return res.status(202).json({ statement: null, waiting: made.waiting });
    res.status(201).json({ statement: made.statement, suspense_caveat: await withEntity(e, (handle) => suspenseCaveat(handle, e, req, made.statement && made.statement.period_to, made.statement && made.statement.account_id)) });
  } catch (err) {
    const fault = statementFault(err); if (fault) return problem(req, res, fault);
    problem(req, res, refusalOf(err, req));
  }
});
// @does A bank account, a sign-off number and a reason in -> we record that the sign-off was re-opened (who, when, why), the sign-off itself kept -> the re-open.
require('../lib/bank-rec-reopen-route')(router, { auth, noKey, editor, bankWriter, on, declaresStatuses, checked, ctx, byOf, actingOf, withEntity, bankAccountOf, refusalOf, problem }); /* router.post('/bank/statements/:seq/reopen') is mounted here from its own file (this one may not grow); the register reads the card from this line */
// @does A kept statement's id, the list of its entries the person saw and a reason in -> we reverse exactly those entries in one go (nothing deleted) -> the reversals.
require('../lib/bank-statement-undo-route')(router, { auth, noKey, editor, bankWriter, on, declaresStatuses, checked, ctx, byOf, actingOf, withEntity, refusalOf, problem }); /* router.post('/bank/statements/:file_id/undo') is mounted from its own file (this one may not grow) */
// router.get('/bank/statements/:file_id/undo') is mounted by the line above, from the same file (its dry run)
// @does A bank account in -> we read the cost and income ledgers this shop's bank-posted lines were put in, counted by their statement words -> the answers the Bank page's guesses start from.
require('../lib/bank-answers-route')(router, { auth, noKey, bankRecordReader, on, declaresStatuses, checked, costBlindStops, ctx, withEntity, bankAccountOf, refusalOf, problem }); /* router.get('/bank/answers') is mounted here from its own file (this one may not grow); the register reads the card from this line */
// @does A page and limit in -> we read this book's live payee rules, newest answer per payee -> the rules (a read; the device only caches them).
require('../lib/bank-rules-route')(router, { auth, noKey, bankRecordReader, on, declaresStatuses, checked, costBlindStops, ctx, withEntity, refusalOf, problem }); /* router.get('/bank/rules') is mounted here from its own file (this one may not grow) */
// @does Rules (teach, off, on, forget) in -> we append them to this book's insert-only log, who and when set by the server -> the rules those payees now hold (editors).
require('../lib/bank-rules-post-route')(router, { auth, noKey, editor, bankWriter, on, declaresStatuses, checked, costBlindStops, ctx, byOf, curOf, partyNames, refusalOf, problem }); /* router.post('/bank/rules/post') is mounted here from its own file (this one may not grow) */
require('../lib/bank-rules-save-route')(router, { auth, noKey, editor, bankWriter, on, declaresStatuses, checked, costBlindStops, ctx, byOf, actingOf, withEntity, refusalOf, problem }); /* router.post('/bank/rules') is mounted here from its own file */
// @does Nothing in -> we gather what is late, short or to look at from each figure's own read -> five kinds, each saying whether it was looked at (owner or the shop's accountant).
require('../lib/books-risk-route')(router, { auth, noKey, ownerOrAccountant, on, declaresStatuses, checked, ctx, withEntity, curOf, partyNames, refusalOf, problem, costBlindSay: REPORT_COST_BLIND_SAY }); /* router.get('/risk') is mounted here from its own file (this one may not grow); the register reads the card from this line */
// @does A year (or none) in -> we read each month's entries, bank, things to clear up, return and lock from their own readers -> one line a month with its open steps (no amounts).
require('../lib/books-period-end-route')(router, { auth, periodsReader, on, declaresStatuses, checked, ctx, withEntity, isOwner, curOf, ownerOnly: SAID.ownerOnly, refusalOf, problem }); /* router.get('/period-end') is mounted here */
require('../lib/bank-batch-route')(router, { auth, noKey, editor, bankWriter, on, onceOnly, bankRecordReader, declaresStatuses, checked, costBlindStops, isTheAccountant, ctx, withEntity, refusalOf, problem }); /* router.get('/bank/batches') router.post('/bank/batches') router.post('/bank/batches/:id/state') are mounted from their own file (this one may not grow) */
/** GET /bank/log?account&from&to[&marks_limit=0..5000&marks_before=<seq>] → (marks: the newest marks_limit, oldest first, marks_next = the cursor of the next older page or null) { currency, account: { account_id, code, name }, marks (oldest first), statements (newest first), posted: [{ ref, entry_no, posting_date, made_at, made_by }] (the bank lines already posted, both ref forms), exceptions: [{ code: POSTED_NOT_ACCEPTED, entry_no, amount_minor, currency, … }] } — any login with the Ledger on. One transaction. */
// @does A bank account and dates in -> we read its reconciliation marks, signed statements, the bank lines already posted (who and when) and exceptions -> the log.
router.get('/bank/log', auth, noKey, bankRecordReader, on, ...checked('GET /bank/log'), async (req, res) => {
  try {
    const e = ctx(req), from = req.query.from ? dateQ(req.query.from) : null,
      to = req.query.to ? dateQ(req.query.to) : null,
      marksPage = BANK_LOG.marksPageOf(req.query.limit == null || req.query.limit === '' ? req.query : Object.assign({}, req.query, { limit: String(pageLimit.limitOf(req.query.limit, 200, 200)) })); /* the standard limit is a list page size (1 to 200, limitOf); marks_limit keeps its own 0 to 5000; the NEWEST marks, marks_limit=0 reads none (the Bank home) */
    if (!isTheAccountant(req) && (await costBlindStops(req, res, e))) return;
    const out = await withEntity(e, async (handle) => {
      const account = await bankAccountOf(handle, e, req.query.account);
      const log = await BANK_LOG.read(handle, e, account, from, to, marksPage), newest = (log.statements || [])[0]; return Object.assign({ account: { account_id: account.account_id, code: account.code, name: account.name } }, log, { suspense_caveat: await suspenseCaveat(handle, e, req, newest && newest.period_to, account.account_id) }, req.query.detail === '1' ? { posted: await require('../lib/bank-log-lines').detail(handle, e, account, log.posted, { pack: BooksLib.packOf(await BooksLib.settingOf(handle, e)), currency: curOf(req) }) } : {});
    });
    res.json(Object.assign({ currency: curOf(req) }, out));
  } catch (err) {
    if (err && err.code === 'BOOKS_NOT_MIGRATED') return problem(req, res, { status: 503, code: err.code, detail: err.message, legacy: { code: err.code, error: err.message, message: err.message } }); /* before b864: the shared record is not set up, in words (the same answer refusalOf gives) */
    problem(req, res, refusalOf(err, req));
  }
});
/* ── l16 · THE STATEMENTS BOX (lib/bank-statement-file, b872): a bank statement kept against a bank account and a period; the page's own bank list names the accounts, the page's own reader reads the file (no parse here). ── */
const bankStatementFile = require('../lib/bank-statement-file');
const bankStatementPage = require('../lib/bank-statement-page');
/** a refusal of the box as a verdict: its code and the line the box wrote (bankStatementFile.verdictOf), with the old {error, message, field, existing_id} keys beside it; the exception's own text is never sent */
const statementBody = (box) => ({ code: box.code, detail: box.line, legacy: { code: box.code, error: box.line, message: box.line, field: box.field, existing_id: box.existing_id } });
/** a refusal of the box answers as its verdict (its own status, code and written line); anything else is the books' general mapping */
function statementFail(req, res, err) {
  const box = bankStatementFile.verdictOf(err);
  if (box) return problem(req, res, Object.assign({ status: box.status }, statementBody(box)));
  return problem(req, res, refusalOf(err, req));
}
/** the writer's stamp from the SESSION and the live grant (never the body): { user, name, firm, grant_id } */
const stampOfReq = (req) => Object.assign({ user: byOf(req), name: (req.identity && req.identity.display_name) || null, firm: null, grant_id: null }, actingOf(req) ? { firm: actingOf(req).firm, grant_id: actingOf(req).grant_id } : {});
/** POST /bank/statement-files { account, label?, period_from, period_to, currency, sha256, name, text } → 201 { file, overlaps: [{ id, name, period_from, period_to }], words } — the owner, or an adviser under a live grant (X-Books-Role: adviser). csv/json/txt, at most 6 MB; the sha256 is of the UTF-8 text and is recomputed here (HASH_MISMATCH); the same file on the same account is ALREADY_IN_BOX 409; a crossing period is stored with overlaps: true and the answer says so; another currency than the account's is CURRENCY_MISMATCH 409. */
// @does A bank account, its period, the file's text and its sha256 in -> we keep the file against that account and period (duplicate refused, overlap flagged) -> the kept file.
router.post('/bank/statement-files', auth, noKey, editor, bankWriter, on, ...checked('POST /bank/statement-files'), async (req, res) => {
  try {
    const entity = ctx(req),
      body = req.body || {};
    if (!body.account) return statementFail(req, res, bankStatementFile.refuse('Which bank account is this statement for? Pick one before it is kept.', 'ACCOUNT_NEEDED', 400));
    const account = await withEntity(entity, (handle) => bankAccountOf(handle, entity, body.account));
    res.status(201).json(await bankStatementFile.add(withEntity, entity, account, curOf(req), body, stampOfReq(req)));
  } catch (err) {
    const box = bankStatementFile.verdictOf(err); /* the box's own refusals that are not a bad question, each with its status named here: the same file twice, a file over 6 MB, a type that is no statement, the box not ready or the file not kept */
    if (!box) return statementFail(req, res, err);
    if (box.status === 409) return problem(req, res, { status: 409, ...statementBody(box) });
    if (box.status === 413) return problem(req, res, { status: 413, ...statementBody(box) });
    if (box.status === 415) return problem(req, res, { status: 415, ...statementBody(box) });
    if (box.status === 503) return problem(req, res, { status: 503, ...statementBody(box) });
    statementFail(req, res, err);
  }
});
/** the statements box of one shop for a read: the page of files + the sign-off grid + the books' start, the unexplained list, the card clearing, and (asOf) the sign-off as at a day */
async function statementFilesRead(req, handle, entity, months, asked) {
  const chart = await Store.accounts(handle, entity);
  const accounts = asked.map((key) => BANK_LOG.accountIn(chart, key)).filter((item, at, all) => item && all.indexOf(item) === at);
  const box = await bankStatementPage.list(handle, entity, { accounts, chart, months, limit: req.query.limit, after: req.query.after, q: req.query.q }); /* PG-4: always the page (no limit = the first 50), never the whole box */
  const Start = require('../lib/books-start'), setting = await BooksLib.settingOf(handle, entity), dataStart = await Start.startOf(handle, entity, setting), booksStart = Start.floorOf(dataStart, setting); /* MOVEIN-PAST-YEAR-1: the live floor (= liveStartOf); PATTERN-A (W-15): the books' start, so the sign-off grid leaves out the months before it */
  return Object.assign(box, { accounts: await bankStatementFile.withStarts(handle, entity, box.accounts, dataStart) /* FW4-02: each account's own first day; and its first bookable day, from the start the sign-off reads */, books_start: booksStart, months_due: bankStatementPage.monthsDueOf(months, booksStart, today(req)), unexplained: await BANK_LOG.unexplained(handle, entity), card_unsettled: await require('../lib/books-card-clearing').unsettledCard(handle, entity, chart, today(req), curOf(req)) }, req.query.asOf ? { signed_as_at: await BANK_LOG.signedAsAt(handle, entity, dateQ(req.query.asOf), chart) } : {}); /* the practice list's own rule (newest sign-off per account, in its currency): one figure per account and per currency, never added across */
}
const BANK_ACCOUNTS_ASKED_MAX = 200; /* 60 before 27 Dec 2026: a business with more bank accounts had the rest left off its Bank page without a word */
/** GET /bank/statement-files?accounts=<codes>&months=6&to=YYYY-MM[&limit=25&after=<cursor>&q=<search>][&asOf=YYYY-MM-DD → also signed_as_at: { asOf, accounts: [{ account_id, currency, period_to, statement_minor, books_signed_minor, unexplained_minor (absolute: the remainder after the timing items, NOT statement minus books), tied, made_at }] } = the sign-off of each account on or before that day, newest period end first (the ONE rule, LATEST_SQL)] (the files are ALWAYS a page, newest first: limit 1 to 200, none asked = 50; lib/bank-statement-page; the cells and the count always cover the whole window) → { currency, today, months, books_start ('YYYY-MM-DD' | null: the day the books start, lib/books-start; a month whose last day is before it is "before your books", never a sign-off to do), card_unsettled: { threshold_days, accounts: [{ account_id, code, name, currency, balance_minor, aged_minor, since, age_days }] } (P2-11: card takings unsettled beyond threshold_days, oldest first in first out; empty when none), accounts: [{ account_id, code, name, label }], cells: [{ account_id, month, missing, file_ids }], unexplained: { accounts: [{ account_id, currency, unexplained_minor, to }], by_currency: [{ currency, unexplained_minor, to }], currency, unexplained_minor, to, count } (the newest sign-off of each account: the practice list's own rule), files: [{ id, account_id, label, period_from, period_to, name, size, source, overlaps, by_name, by_firm, for_client, added_at, read_at, reads }], older } — the page's own bank list names the accounts; a month with no file reads missing. Two reads. */
// @does A list of bank accounts and a run of months in -> we say which statement files are kept for each account and month, and which months are missing -> the account by month list.
router.get('/bank/statement-files', auth, noKey, bankRecordReader, on, ...checked('GET /bank/statement-files'), async (req, res) => {
  try {
    const entity = ctx(req),
      months = bankStatementFile.windowOf(req.query, today(req)),
      asked = textOf(req.query.accounts, { trim: false }).split(',').map((item) => item.trim()).filter(Boolean).slice(0, BANK_ACCOUNTS_ASKED_MAX);
    if (!isTheAccountant(req) && (await costBlindStops(req, res, entity))) return;
    const out = await withEntity(entity, (handle) => statementFilesRead(req, handle, entity, months, asked));
    res.json(Object.assign({ currency: curOf(req), today: today(req), may: { write: require('../lib/access').mayWrite(req), post: postVerdict(req) } /* W26: the Bank page draws Add / Match / Sign off from what the server says this seat may do */ }, out)); /* today = the shop's day (the one clock), so a month not over yet is told by the server's day, never the browser's */
  } catch (err) {
    const box = bankStatementFile.verdictOf(err);
    if (box && box.status === 503) return problem(req, res, { status: 503, ...statementBody(box) }); /* the box is not set up yet: in words, nothing lost */
    statementFail(req, res, err);
  }
});
/** GET /bank/statement-files/:id/file?use=read|download → the kept file's bytes (nosniff, a download, never cached: a revoked grant stops at the next request). `use=read` is the Bank page loading it into its reader. The owner and the adviser write the event; an auditor's look is the grant's own log. */
// @does A kept statement's id in -> we serve its bytes and record who opened it -> the file.
router.get('/bank/statement-files/:id/file', auth, noKey, bankRecordReader, on, ...checked('GET /bank/statement-files/:id/file'), async (req, res) => {
  try {
    const entity = ctx(req),
      id = String(req.params.id);
    if (!isTheAccountant(req) && (await costBlindStops(req, res, entity))) return;
    if (!UUID.test(id)) return refuse(req, res, 404, 'NOT_FOUND', 'Not found', 'No such statement.');
    const out = await bankStatementFile.open(withEntity, entity, id, req.query.use === 'read' ? 'read' : 'download', stampOfReq(req));
    if (!out) return refuse(req, res, 404, 'NOT_FOUND', 'Not found', 'No such statement in this shop.');
    require('../lib/attachment-send').sendBlob(res, out.file, { cache: 'private, no-store' });
  } catch (err) {
    const box = bankStatementFile.verdictOf(err);
    if (box && box.status === 503) return problem(req, res, { status: 503, ...statementBody(box) }); /* the box is not set up yet, or the bytes could not be opened: in words, nothing lost */
    statementFail(req, res, err);
  }
});
/** the advice change a PATCH body asks: { chit, shared } or { refuse } (the words of a 400) */
function adviceChange(payload) {
  const chit = payload.advice_chit_id != null ? String(payload.advice_chit_id) : null;
  if (chit && !UUID.test(chit)) return { refuse: [400, 'BOOKS_BAD_REQUEST', 'Which advice chit?', 'Which advice chit?'] };
  let shared = null;
  if (payload.advice_shared_at === true) shared = CLOCK.now().toISOString();
  else if (payload.advice_shared_at != null) {
    const sharedMs = Date.parse(String(payload.advice_shared_at));
    if (!Number.isFinite(sharedMs)) return { refuse: [400, 'BOOKS_BAD_REQUEST', 'When was it shared?', 'When was it shared?'] };
    shared = new Date(sharedMs).toISOString();
  }
  if (!chit && !shared) return { refuse: [400, 'BOOKS_BAD_REQUEST', 'Nothing to change.', 'Nothing to change — advice_chit_id or advice_shared_at.'] };
  return { chit, shared };
}
/** a DIFFERENT chit on a payment that already sent one is the §4.3 409 (the same chit again is a replay, 200) */
function adviceElsewhere(advice, chit, verdict) {
  if (!(chit && verdict.why === 'already_sent' && advice.advice.chit_id && advice.advice.chit_id !== chit)) return null;
  return { status: 409, code: 'ADVICE_EXISTS', words: 'An advice is already recorded for this payment.', advice_chit_id: advice.advice.chit_id };
}
/** why the advice may not be set as asked (a different chit already sent is the §4.3 409; a read-only seat a 403), or null */
function adviceRefusal(advice, chit) {
  const verdict = chit ? advice.may.send_advice : advice.may.share_advice;
  const elsewhere = adviceElsewhere(advice, chit, verdict);
  if (elsewhere) return elsewhere;
  if (!verdict.ok && !(chit && verdict.why === 'already_sent' && advice.advice.chit_id === chit))
    return { status: /^(read_only|comment_only)$/.test(verdict.why) ? 403 : 409, code: verdict.why.toUpperCase(), why: verdict.why, words: verdict.say };
  return null;
}
/** the saved payment's advice as the answer (or the 404 and the 409 words), after S.setAdvice */
async function adviceAnswerOf(handle, e, id, saved) {
  if (!saved) return { status: 404, error: 'Not found', words: 'No such payment.' };
  if (saved.conflict) return { status: 409, code: 'ADVICE_EXISTS', words: 'An advice is already recorded for this payment.', advice_chit_id: saved.advice_chit_id };
  const states = saved.advice_chit_id ? (await Store.adviceStates(handle, e, [saved.advice_chit_id]))[saved.advice_chit_id] : null;
  return {
    status: 200,
    body: {
      ok: true,
      payment_id: id,
      advice: {
        chit_id: saved.advice_chit_id || null,
        state: BooksLib.adviceState(saved, states),
        shared_at: saved.advice_shared_at ? new Date(saved.advice_shared_at).toISOString() : null
      }
    }
  };
}
/** one transaction of PATCH /payments/:id: the payment, whether the advice columns exist, what this login may do, then the set */
async function changeAdviceIn(handle, e, req, id, change) {
  const { chit, shared, level } = change;
  const payment = await Store.payment(handle, e, id);
  if (!payment) return { status: 404, error: 'Not found', words: 'No such payment.' };
  const ready = await Store.adviceReady(handle, e);
  if (!ready) return { status: 503, code: 'BOOKS_NOT_MIGRATED', words: BooksLib.adviceMay({ level: 'editor', ready: false }).send_advice.say };
  const advice = await BooksLib.adviceFor(handle, e, payment, { level, me: await meName(req, handle, e), names: await partyNames(handle, e), ready });
  const refusal = adviceRefusal(advice, chit);
  if (refusal) return refusal;
  const saved = await Store.setAdvice(handle, e, id, { advice_chit_id: chit, advice_shared_at: shared });
  return adviceAnswerOf(handle, e, id, saved);
}

/**
 * PATCH /payments/:id { advice_chit_id? | advice_shared_at?: true | ISO } (M30, SPEC §4.3) — a merge-patch of the NAMED fields only, after the chit was sent
 *   (advice_chit_id) or the words were shared off-rail (advice_shared_at). → { ok, payment_id, advice: { chit_id, state, shared_at } }
 * ⭐ ONE ADVICE PER PAYMENT: the same advice_chit_id again → 200 (first-wins, idempotent); a different one → 409 ADVICE_EXISTS "An advice is already recorded for this payment."
 * ⭐ THE SAME RULE THE READ PAINTS (B.adviceMay): a viewer / commenter → 403 with the rail engine's sentence; reversed · a held cheque · not posted · off rail (send) /
 *   on rail (share) → 409 with the words. Before b285 runs → 503 BOOKS_NOT_MIGRATED "Advice not available yet…". Co-assist allowed (as record is).
 */
// @does A payment id and an advice chit in -> we link or unlink the advice that went with that payment -> the payment's advice state.
router.patch('/payments/:id', auth, noKey, onceOnly, on, ...checked('PATCH /payments/:id'), async (req, res) => {
  try {
    const e = ctx(req),
      id = String(req.params.id),
      payload = req.body || {};
    if (!UUID.test(id)) return refuse(req, res, 404, 'NOT_FOUND', 'Not found', 'No such payment.');
    const change = { ...adviceChange(payload), level: levelOf(req) }; /* the seat's level is asked here, in the handler (tools/seat-matrix.cjs reads it) */
    if (change.refuse) return refuse(req, res, ...change.refuse);
    const out = await withEntity(e, (handle) => changeAdviceIn(handle, e, req, id, change));
    if (out.status !== 200) {
      /* the old body, key for key: error, message, and the code, why and advice_chit_id only when there is one */
      const legacy = Object.assign({ error: out.error || out.words, message: out.words }, out.why ? { why: out.why } : {}, out.advice_chit_id ? { advice_chit_id: out.advice_chit_id } : {});
      return problem(req, res, { status: out.status, code: out.code || 'NOT_FOUND', detail: out.words, legacy });
    }
    res.json({ ok: out.body.ok, payment_id: out.body.payment_id, advice: out.body.advice });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /payments/:id/propose → { proposal: [{ against_ref, bill_no, due_date, open_minor, apply_minor, disputed }], on_account_minor } — B.proposeFor, the one function */
// @does A payment id in -> we propose which open bills it should settle, oldest first -> the proposed lines and the amount left on account (editors).
router.post('/payments/:id/propose', auth, noKey, editor, payOut('stored'), on, ...checked('POST /payments/:id/propose'), async (req, res) => {
  try {
    const e = ctx(req),
      id = String(req.params.id);
    if (!UUID.test(id)) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const out = await withEntity(e, async (handle) => {
      const payment = await Store.payment(handle, e, id);
      if (!payment) return null;
      const prop = await BooksLib.proposeFor(handle, e, {
        party: payment.party_id,
        direction: payment.direction,
        amount_minor: payment.amount_minor,
        currency: payment.currency,
        credit_ref: 'pay:' + id
      });
      return {
        proposal: prop.proposal,
        open_minor: prop.open_minor,
        apply_minor: prop.apply_minor,
        on_account_minor: prop.items.length ? prop.on_account_minor : 0,
        skipped: prop.skipped,
        why: prop.why,
        direction: payment.direction,
        side: await BooksLib.paySide(handle, e, payment.party_id, payment.direction, { payment_id: id })
      };
    });
    if (!out) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    res.json(await forPayer(req, e, 'propose', out.direction, { payment_id: id, proposal: out.proposal, open_minor: out.open_minor, apply_minor: out.apply_minor, on_account_minor: out.on_account_minor, skipped: out.skipped, why: out.why }, out.side));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/**
 * FIN-63 step 2: the confirm's list read RAW, before it becomes money (never inside the shared writeAllocation: settleBills and Mark-paid use that,
 * and a throw there rolls a payment back). → { words } for a 422, or { pairs }: against_ref TRIMMED (the hash and the engine take this one value),
 * amount_minor a whole non-negative number read BEFORE any Math.round (a fraction is refused, never rounded), one line per bill.
 */
function confirmPairs(list) {
  const seen = new Set(),
    pairs = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { words: 'Each line names a bill and an amount.' };
    const against_ref = String(item.against_ref == null ? '' : item.against_ref).trim(),
      amount = Number(item.amount_minor);
    if (!against_ref) return { words: 'Each line names the bill it settles.' };
    if (!Number.isInteger(amount)) return { words: 'Each amount is a whole number in paise/cents.' };
    if (amount < 0) return { words: 'An amount cannot be negative.' };
    if (seen.has(against_ref)) return { words: 'Bill ' + against_ref + ' is listed twice; give it one amount.' };
    seen.add(against_ref);
    pairs.push({ against_ref, amount_minor: amount });
  }
  return { pairs };
}
/** a payment's own money steps (R-1400), after the posting committed; never able to undo it */
async function confirmSteps(req, e, id, pairs) {
  try {
    const payment = await withEntity(e, (db) => Store.payment(db, e, id));
    const billPrivacy = require('../lib/bill-privacy');
    await billPrivacy.moneySteps(e, payment, pairs, { id: byOf(req), name: (req.identity && req.identity.display_name) || null }, (failure) => billPrivacy.raiseStepTicket(e, payment, failure)); /* FIN-71 */
  } catch (e2) {
    logger.error('books confirm: the R-1400 money steps failed after the posting committed — the books are right, the history step is missing', { id: req.id, payment_id: id, err: e2.message });
  }
}
/**
 * POST /payments/:id/confirm { allocations: [{ against_ref, amount_minor }] } — CBReceivables.confirmItems decides (disputed frozen, never more than open).
 * ⭐ FIN-63 step 2: the SAME allocation pressed again (the payment's latest live batch, within books-replay.ALLOC_REPLAY_WINDOW_MS) answers
 * 200 { ok, duplicate: true, items, allocated_minor } from the stored rows and posts nothing; a first posting carries no `duplicate` key.
 */
// @does A payment id and the chosen allocations in -> we post the settlement of those bills once, a repeat answers the first -> the allocated items (editors).
router.post('/payments/:id/confirm', auth, noKey, editor, payOut('stored'), onceOnly, on, ...checked('POST /payments/:id/confirm'), async (req, res) => {
  try {
    const e = ctx(req),
      id = String(req.params.id);
    if (!UUID.test(id)) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const read = confirmPairs(Array.isArray((req.body || {}).allocations) ? req.body.allocations : []);
    if (read.words) return refuse(req, res, 422, 'BOOKS_REFUSED', read.words);
    const out = await withEntity(e, async (handle) => {
      const payment = await Store.payment(handle, e, id);
      if (!payment) return null;
      return BooksLib.postEntry(handle, e, {
        type: 'allocation',
        party: payment.party_id,
        side: payment.direction === 'in' ? 'customer' : 'supplier',
        credit_ref: 'pay:' + id,
        payment_id: id,
        allocations: read.pairs,
        replay: true,
        currency: payment.currency,
        by: byOf(req)
      });
    });
    if (!out) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    /* a replay skips the money steps ON PURPOSE: moneySteps has no replay key, so a re-run would write each R-1400 step twice (lib/books-replay.js) */
    if (out.duplicate) return res.json({ ok: out.ok, duplicate: true, items: out.items, allocated_minor: out.allocated_minor });
    /* ⭐ a payment against a BILL is a step of R-1400 — written at its messaging level (lib/bill-privacy): my history, and the
       other party's too while R-1400 is external (a remittance advice). After the posting committed; never able to undo it. */
    await confirmSteps(req, e, id, read.pairs);
    res.json({ ok: out.ok, off: out.off, items: out.items, allocated_minor: out.allocated_minor });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/**
 * GET /cheques[?all=1] → { currency, cheques: [{ payment_id, party_id, party_no, name, direction, amount_minor, currency,
 *   reference, cheque_no, cheque_bank, cheque_date, received_at, status: received|deposited|cleared|bounced, next: [...] }] }
 * The cheques still HELD (with ?all=1, every cheque) — what a "Cheques held" list shows. `next` is the steps the ENGINE
 * will accept now (CBReceivables.itemsOfCheque decides — received → deposited → cleared | bounced); a screen offers those.
 * ⭐ F3: + pdc_reminders: [{ payment_id, cheque_no, cheque_date, amount_minor, state: deposit_today | overdue_for_deposit | not_yet }] — the post-dated
 *   cheques RECEIVED and not yet deposited, as CBReceivables.pdcReminders says them (today's shop day; `not_yet` only within lead_days). Read from the
 *   same rows as `cheques`, no second query.
 * ⭐ T3-P1-MONEY: + asOf (the shop's day the states were judged on) and remind: { on, lead_days, from: 'shop'|null, may_set, why_not } — the OWNER's switch,
 *   read from the shop's stored terms (lib/finance-terms pdcRemind: books_setting.terms.pdc_remind, set through POST /terms); absent = on, 7 days ahead, as
 *   before. `on` false → pdc_reminders is [] (the engine answers null). One more statement in the SAME transaction (shopTerms), only once b298 has run.
 */
// @does Optionally all in -> we read the cheques received and issued with their status and reminders for post-dated ones -> the cheque list.
router.get('/cheques', auth, moneyReader, on, ...checked('GET /cheques'), async (req, res) => {
  try {
    const e = ctx(req),
      all = textOf(req.query.all, { trim: false }) === '1',
      terms = require('../lib/finance-terms'),
      ownerMay = isOwner(req),
      paging = pageLimit.firstPageOf(req.query, 200, 200); /* nothing asked = ONE page of 200 (the server maximum), as the list always was; the answer says total, page, limit, next */
    const migrated = await terms.migrated();
    const out = await withEntity(e, async (handle) => {
      const read = await Store.chequesPage(handle, e, all, paging.limit, null, paging.offset),
        rows = read.rows;
      const remind = terms.pdcRemind(migrated ? await terms.shopTerms(handle, e) : {});
      const { list, pdc } = await require('../lib/books-cheques-list').chequeListOf(handle, e, rows, { remind, day: today(req) }); /* the rows of the page: names, the engine's next steps, the post-dated reminders */
      return { list, pdc, remind, day: today(req), total: read.total };
    });
    res.json(await forBooksDoor(req, e, 'cheques', {
      currency: curOf(req),
      asOf: out.day,
      cheques: out.list,
      ...pageLimit.pageOut('cheques', out.list, paging, out.total), /* total · page · limit (+ capped when ?limit was past the maximum) beside the list; `next` is the ?page= that follows */
      next: paging.offset + out.list.length < out.total ? paging.page + 1 : null,
      pdc_reminders: out.pdc,
      remind: {
        on: out.remind.on,
        lead_days: out.remind.lead_days,
        from: out.remind.from,
        may_set: ownerMay,
        why_not: ownerMay ? null : 'Only the owner may set the reminder.'
      }
    }));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/**
 * POST /cheques/:id/status { status: deposited|cleared|bounced, date? } — :id is the cheque's payment_id.
 *   deposited → { ok, status: 'deposited', items: 1 }
 *   cleared   → { ok, status: 'cleared', items: 2, posted: { ok, entry_id, entry_no, posting_date, doc_date, moved, lines, items, note } }  (the entry posts NOW)
 *   bounced   → { ok, status: 'bounced', items: 1 }  (a cheque that never cleared never counted: no entry)
 * Out of order (received → deposited → cleared | bounced) → 422 with the engine's sentence; not a cheque → 404.
 */
// @does A cheque id and deposited, cleared or bounced in -> we move the cheque on in order and post it when it clears -> the new status (editors).
router.post('/cheques/:id/status', auth, editor, on, ...checked('POST /cheques/:id/status'), async (req, res) => {
  try {
    const e = ctx(req),
      id = String(req.params.id),
      body = req.body || {};
    if (!UUID.test(id)) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const to = ['deposited', 'cleared', 'bounced'].indexOf(body.status) >= 0 ? body.status : null;
    if (!to) return refuse(req, res, 400, 'BOOKS_BAD_REQUEST', 'Deposited, cleared or bounced?', 'Deposited, cleared or bounced?');
    const out = await BooksLib.postEntry(null, e, { type: 'cheque_step', payment_id: id, to, date: dateQ(body.date, today(req)), strict_date: true, by: byOf(req), acknowledge: body.acknowledge });
    res.json({ ok: out.ok, off: out.off, status: out.status, items: out.items, posted: out.posted, reversed: out.reversed });
  } catch (err) {
    if (err && err.code === 'ALREADY_PAID') return alreadyPaid(res, err); /* a doubled bill: the same question as a payment's */
    problem(req, res, refusalOf(err, req));
  }
});
/**
 * the books' one word for a held bill, as the row says it (R106: "Hold this bill" on ANY supplier reuses this status — the engine knows
 * disputed / undisputed and no `held`; a screen paints these words, never its own)
 */
const STATUS_WORDS = require('../lib/books-payables').STATUS_WORDS;
/** the party_status event of a dispute (or its release): which bill, which side, the words, the shop's money and who */
function disputeEvent(req, id, body, status) {
  return {
    type: 'party_status',
    party: id,
    side: body.side === 'supplier' ? 'supplier' : 'customer',
    against_ref: String(body.against_ref),
    status,
    note: body.note ? String(body.note).slice(0, 300) : null,
    currency: curOf(req),
    by: byOf(req)
  };
}
/** the answer of a dispute: the status the books wrote and its words, which ride only on a status they wrote */
function disputeAnswer(posted, body, status) {
const said = posted.ok && !posted.off ? { words: STATUS_WORDS[status], against_ref: String(posted.against_ref || body.against_ref) } : {}; /* the words ride only on a status the books wrote */
  return { ok: posted.ok, off: posted.off, status: posted.status, words: said.words, against_ref: said.against_ref };
}

/**
 * POST /parties/:id/dispute { against_ref, disputed: true|false, side, note } → { ok, status: disputed|undisputed, words, against_ref }
 * — a disputed bill cannot take a payment (C4); Payables and cash-flow leave it out until it is released
 */
// @does A party, a bill and disputed true or false in -> we mark or release that bill as disputed so it takes no payment -> the updated bill state (editors).
router.post('/parties/:id/dispute', auth, editor, on, ...checked('POST /parties/:id/dispute'), async (req, res) => {
  try {
    const e = ctx(req),
      id = String(req.params.id),
      body = req.body || {};
    if (!UUID.test(id) || !body.against_ref) return refuse(req, res, 400, 'BOOKS_BAD_REQUEST', 'Which bill?', 'Which bill?');
    const status = body.disputed === false ? 'undisputed' : 'disputed';
    const posted = await BooksLib.postEntry(null, e, disputeEvent(req, id, body, status));
    res.json(disputeAnswer(posted, body, status));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/* ── the "＋ Entry" door: the grid, the preview, the everyday events ───────────────────────────────────────────── */
const manualBook = () => require('../lib/books-manual');
/** GET /events → { events: [{ kind, words, icon, band, voucher, fields, ledger_group, preview, post | route }], picks, pending, golden } — the grid; the screen holds no rules */
// @does Nothing in -> we list the kinds of manual entry the shop can post and their fields -> the grid of events.
router.get('/events', auth, noKey, on, ...checked('GET /events'), async (req, res) => {
  try {
    const grid = await require('../lib/books-manual-bill-tax').gridWithShopDefault(manualBook().catalogue(req.books), ctx(req), require('../db').query); /* ACC-514: the tax a new form starts on (one reader, fails open; the db query binds the read to the shop) */
    res.json({ events: await require('../lib/books-line-note').marked(grid.events), picks: grid.picks, pending: grid.pending, golden: grid.golden, may: { post: postVerdict(req) } });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/**
 * POST /preview { event: { kind, …fields } } (or { event: 'kind', …fields }) → { ok, voucher: { series, type }, lines: [{ code, ledger, dr_minor, cr_minor, type, rule }], balanced, refusals, … }
 * Composed by lib/books.js composeEntry — the writer's own function. Writes nothing, takes no counter. A co-assist who may not post is told so and reads nothing (SEC-220).
 */
// @does A manual event and its fields in -> we compose the journal as it would post, posting nothing -> the lines, totals and whether it balances.
router.post('/preview', auth, noKey, on, ...checked('POST /preview'), require('../lib/pay-run-people').seatGate(isOwner), async (req, res) => {
  try {
    const out = await manualBook().preview(ctx(req), req.books, req.body || {}, { owner: isOwner(req) || isInHouseAccountant(req) /* W25: the same seats POST /events lets post, so the first step tells the truth */, reads: isOwner(req) || isInHouseAccountant(req) || !!req.acting_for_grant /* SEC-220 */, by: byOf(req), firm: !!req.acting_for_grant, reader: await billReader(req), auditor: !!req.acting_for_grant && req.identity.acting_preset === 'auditor' });
    res.json({ ok: out.ok, kind: out.kind, voucher: out.voucher, date: out.date, lines: out.lines, balanced: out.balanced, totals: out.totals, credit: out.credit, bill: out.bill, line_totals: out.line_totals || undefined /* the engine's total of each typed line, for the form to show */, place_of_supply: out.place_of_supply, payee_id: out.payee_id, flags: out.flags, refusals: out.refusals, code: out.code, needs: out.needs || null, duplicate: out.duplicate, owed_minor: out.owed_minor /* PPL-54c: beside a staff_payment refusal, absent otherwise */ });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /events { event: kind, …fields, client_ref } → the entry (MJ/<fy>/<n>, its voucher type kept). The owner and the shop's Bookkeeper; the same client_ref answers the first entry, duplicate: true. SHOPBK-B: when the shop asked the owner to approve (policy_flags.books_owner_approves), the BOOKKEEPER's press answers 202 with the held action (nothing is posted; the owner accepts it in the queue); the owner's own post and the setting off are unchanged. */
/** what this caller may be told of a supplier's open bill (a clearing journal) */
const billReader = (req) => require('../lib/books-suspense').readerOf(req, ctx(req));
// @does A manual event with its fields and a client_ref in -> we post it once as a journal entry -> the entry number (owner only).
router.post('/events', auth, noKey, ownerOrAccountant, on, ...checked('POST /events'), require('../lib/books-approval').grantProposeGate(refusalOf), require('../lib/pay-run-people').seatGate(isOwner), require('../lib/books-approval').heldGate('event', refusalOf), async (req, res) => {
  try {
    const paper = await require('../lib/books-evidence-attach').paperOf(req, ctx(req)); if (paper && paper.refuse) return problem(req, res, paper.refuse); /* a paper sent with the entry is checked before anything is posted */
    const out = await manualBook().post(ctx(req), req.books, req.body || {}, byOf(req), { reader: (req.body || {}).clears_suspense ? await billReader(req) : null }); const lost = paper ? await paper.keep(out) : null;
    const kept = await require('../lib/books-tax-invoice-mark').recordHeld(req, [{ word: (req.body || {}).tax_invoice, out }]); /* W-42: the owner's word that the tax invoice is held is kept (who, when); said in the note when it is not */
    res.json({ kind: out.kind, ok: out.ok, off: out.off, duplicate: out.duplicate, entry_id: out.entry_id, entry_no: out.entry_no, posting_date: out.posting_date, doc_date: out.doc_date, moved: out.moved, lines: out.lines, items: out.items, place_of_supply: out.place_of_supply, payee_id: out.payee_id, note: [out.note, kept.said, lost].filter(Boolean).join(' ') || out.note, warnings: out.warnings });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/* ── owner writes: manual entry, reversal, write-off, opening, months ────────────────────────────────────────── */
const givenLines = (list, currency) => require('../lib/books-manual').givenLines(list, currency); /* ONE reader of a typed journal's lines — the ＋ Entry builder uses it too */
// @does Typed journal lines in -> we post them as a manual journal entry -> the entry (owner only).
router.post('/entries', auth, ownerOrAccountant, on, ...checked('POST /entries'), require('../lib/books-approval').heldGate('journal', refusalOf), async (req, res) => {
  try {
    const entryBody = req.body || {};
    /* against_ref (F4): the bill this journal settles — postEntry sets the party line against it (itemsFor → confirmItems), as a write-off does.
       CB Finance · Payables sends the early-pay discount this way: Dr the supplier against the bill · Cr Discount received (books-payables.view `record`). */
    const entity = ctx(req);
    const ref = clientRef(entryBody.client_ref);
    const event = {
      type: 'manual',
      owner: true,
      narration: require('../lib/books-input').narration(entryBody.narration) || undefined,
      date: dateQ(entryBody.date, today(req)),
      currency: curOf(req),
      strict_date: true,
      lines: await require('../lib/books-manual-tax-ledger').checkedLines(entity, req.books, givenLines(entryBody.lines, curOf(req))), /* NW-L-02: a free journal never writes to a tax ledger of a shop that said it is not registered */
      ref: entryBody.ref || null,
      source_ref: require('../lib/bank-source-ref').sourceRefOf('manual', ref),
      by: byOf(req),
      against_ref: entryBody.against_ref ? String(entryBody.against_ref).slice(0, 120) : null
    };
    Object.assign(event, require('../lib/bank-statement-undo').fileIdOf(entryBody)); /* b942: the statement file this journal was posted from */
    /* R12a, GOR-03: the same client_ref with ANOTHER journal is 409 EVENT_REF_REUSED naming the entry_no (the one compare, books-event-guard.onSeen, under the ref's lock); the same journal replays */
    const reader = entryBody.clears_suspense ? await billReader(req) : null;
    const door = require('../lib/books-suspense').doorFor(entity, req.books, entryBody, event, require('../lib/books-event-guard').guardOf(entity, event), !reader /* no cost sight: no figure of the item in a refusal */); /* SUSPENSE: clears_suspense links a clear to its park; a free-hand 2900 line is refused */ const out = await BooksLib.postEntry(null, entity, event, door.opts);
    /* the writer's answer, key for key (a replay has duplicate and no doc_date; a switched-off ledger has off): named so the allow-list reads them */
    res.json({ ok: out.ok, off: out.off, duplicate: out.duplicate, entry_id: out.entry_id, entry_no: out.entry_no, posting_date: out.posting_date, doc_date: out.doc_date, moved: out.moved, lines: out.lines, items: out.items, note: [out.note, door.note(reader)].filter(Boolean).join(' ') || null || undefined });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /entries/:id/reverse { reason } → the mirror entry (never an edit) and, in the SAME transaction, the party rows that reopen the bills it had settled:
 *  { ok, entry_id, entry_no, posting_date, moved, reverses, reverses_entry_id, items, reopened: [{ against_ref, bill_no }], words }.
 *  M29: an entry already reversed answers 409 ALREADY_REVERSED naming the reversal (a second Reverse is not a replay — it would be a second correction). */
// @does An entry id and a reason in -> we post its reversal and reopen the bills it settled, refusing a second reversal -> the reversal entry (the owner and the shop's Bookkeeper; held for the owner's OK when the shop asked).
router.post('/entries/:id/reverse', auth, ownerOrAccountant, on, ...checked('POST /entries/:id/reverse'), LiveBill.refuseLiveBill, require('../lib/books-approval').heldGate('reverse', refusalOf), async (req, res) => {
  try {
    if (!UUID.test(String(req.params.id))) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const reversed = await BooksLib.reverseEntry(null, ctx(req), String(req.params.id), { by: byOf(req), reason: (req.body || {}).reason, before: require('../lib/books-suspense').reverseGuard(ctx(req), String(req.params.id)), bank_ref: (req.body || {}).bank_ref, date: (req.body || {}).date ? dateQ(req.body.date, today(req)) : undefined /* BB-P1-1: the day the bank returned a cheque; none = the original's month, as before */ });
    if (reversed && reversed.duplicate) {
      const already = 'This entry was already reversed by ' + reversed.entry_no + '.';
      return problem(req, res, { status: 409, code: 'ALREADY_REVERSED', detail: already, legacy: { error: 'Already reversed', message: already, entry_no: reversed.entry_no, entry_id: reversed.entry_id, posting_date: reversed.posting_date || null } });
    }
    res.json({ ok: reversed.ok, off: reversed.off, entry_id: reversed.entry_id, entry_no: reversed.entry_no, posting_date: reversed.posting_date, moved: reversed.moved, reverses: reversed.reverses, reverses_entry_id: reversed.reverses_entry_id, items: reversed.items, reopened: reversed.reopened, words: reversed.words });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** the write_off event: the owner's, the amount in the shop's money, the day, the bill named and the refs that make a second press one entry */
function writeOffEvent(req, body, party, ref, writeOffMinor) {
  return {
    type: 'write_off',
    owner: true,
    party,
    amount: cashflow().fromMinor(writeOffMinor, curOf(req)) /* ACC-179: was / 100 — a ¥500 write-off posted ¥5 */,
    reason: body.reason,
    currency: curOf(req),
    strict_date: true,
    date: dateQ(body.date, today(req)),
    against_ref: body.against_ref ? String(body.against_ref) : null,
    source_ref: ref ? 'wo:' + ref : null,
    doc_ref: 'wo:' + party + ':' + (ref || CLOCK.nowMs()),
    by: byOf(req)
  };
}

// @does A customer and an amount in -> we post a bad-debt write-off once per client_ref -> the entry (owner only).
router.post('/write-off', auth, owner, on, ...checked('POST /write-off'), async (req, res) => {
  try {
    const body = req.body || {};
    const party = String(body.party_id || body.party || '');
    if (!UUID.test(party)) return refuse(req, res, 400, 'BOOKS_BAD_REQUEST', 'Which customer?', 'Which customer?');
    /* ⭐ client_ref → source_ref: the same write-off pressed twice is ONE entry (it was two — critic M11); the second answers
       200 with the first entry and duplicate: true. Its party document carries the same ref, so it too is one. */
    const ref = clientRef(body.client_ref);
    const writeOffMinor = minorOf(body, curOf(req)); /* a plain 400 "How much?" when it is not a whole number above nothing (the write-off posts nothing for 0 either) */
    if (!(writeOffMinor > 0)) return refuse(req, res, 400, 'BOOKS_BAD_REQUEST', 'How much?', 'How much?'); /* AX-F-08: 0 is the same question as -5 and "abc", not ledger words */
    const entity = ctx(req);
    const writeOff = writeOffEvent(req, body, party, ref, writeOffMinor);
    const found = await require('../lib/books-bad-debt').adjusted(entity, writeOff), out = await BooksLib.postEntry(null, entity, found.event, require('../lib/books-event-guard').guardOf(entity, found.event)); /* ACC-418: the invoice's own GST (adjusted); AX-F-02: a reused ref with another amount is 409 EVENT_REF_REUSED */
    res.json({ ok: out.ok, off: out.off, duplicate: out.duplicate, entry_id: out.entry_id, entry_no: out.entry_no, posting_date: out.posting_date, doc_date: out.doc_date, moved: out.moved, lines: out.lines, items: out.items, note: [out.note, found.note].filter(Boolean).join(' ') || out.note });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/**
 * POST /opening { date?, rows: [{ code, party_no?, dr_minor, cr_minor, bill_ref?, due_date? }] } → { entry_no, suspense_minor, lines }
 * ONE entry, period 0 (is_opening). A party row names its bill (bill_ref) so dues are bill-wise from day one; any
 * difference goes to Suspense 2900, which must be nil before the year can close (Tally, ERPNext opening entry).
 */
// @does Opening balance rows in -> we post the opening entry, with any difference going to Suspense -> the entry (owner only).
router.post('/opening', auth, ownerOrAccountant, openingGate, on, ...checked('POST /opening'), async (req, res) => {
  try {
    const e = ctx(req),
      body = req.body || {},
      currency = curOf(req);
    const rows = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) return refuse(req, res, 400, 'BOOKS_BAD_REQUEST', 'No rows.', 'No rows.');
    require('../lib/books-input').openingRows(rows); /* AS-F-07: 100.5 paise is refused in words, never rounded to 101 */
    const badRows = rows.map((item, index) => (Number(item.dr_minor) > 0 === Number(item.cr_minor) > 0 ? index + 1 : 0)).filter(Boolean);
    if (badRows.length)
      return refuse(req, res, 400, 'BOOKS_BAD_REQUEST', 'Row ' + badRows.join(', ') + ': one amount — a debit or a credit, not both.', 'Row ' + badRows.join(', ') + ': one amount — a debit or a credit, not both.');
    /* ⭐ IM1: the entry itself is lib/books postOpening — the move-in importer posts a trial balance and the open bills through the same door */
    const opening = { rows, date: dateQ(body.date, fyStart(req, today(req))), currency: currency, client_ref: body.client_ref, by: byOf(req) };
    const out = await withEntity(e, (handle) => (body.require_balanced === true ? require('../lib/books-opening').postTyped(handle, e, opening) : BooksLib.postOpening(handle, e, opening))); /* l16: the page's save checks its bills and refuses a difference */
    res.json({ ok: out.ok, off: out.off, duplicate: out.duplicate, entry_id: out.entry_id, entry_no: out.entry_no, posting_date: out.posting_date, doc_date: out.doc_date, moved: out.moved, lines: out.lines, items: out.items, note: out.note, suspense_minor: out.suspense_minor });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/* ── MOVE IN FROM XERO / QUICKBOOKS (IM1) — three doors, owner only, the ledger on: the columns guessed, the dry run, the import (lib/move-in) ── */
const MoveIn = require('../lib/move-in');
const { linksModeOf, moveInBody, moveInPlan, moveInReady, moveInLower } = require('../lib/books-movein'); // the move-in doors' shared reads and the plan
/** POST /move-in/preflight { kind, source, csv | xlsx, sheet?, header_row? } → { kind, source, headers, fields, guess: [{ incoming, field, how, confidence, why }], missing, ready, rows_total, sample, sheet, sheets, header_row } — reads nothing of the shop; nothing is written */
// @does A customer, supplier or item file from another package in -> we read its columns and guess which field each is -> the headers, guesses and sample rows (owner only).
router.post('/move-in/preflight', auth, owner, on, ...checked('POST /move-in/preflight'), async (req, res) => {
  try {
    const { kind, source, parsed } = moveInBody(req);
    const guessed = MoveIn.guess(kind, parsed.headers);
    res.json({
      kind,
      source,
      headers: parsed.headers,
      fields: guessed.fields,
      guess: guessed.guess,
      missing: guessed.missing,
      ...moveInReady(req, kind, guessed.ready), // AR-F-07: ready and refusal, from the SAME shop-side gate the import asks
      rows_total: parsed.rows.length,
      sample: parsed.rows.slice(0, 5),
      sheet: parsed.sheet || null,
      sheets: parsed.sheets || null,
      header_row: parsed.headerRow || 1,
      header_hint: MoveIn.headerHint(kind, req.body, parsed) /* AP-F-03: { row, why } when the headings sit under title rows, else null */
    });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /move-in/preview { kind, source, source_country, source_company?, csv | xlsx, decisions: [{ incoming, field }], side?, as_at? } → { kind, source, side, as_at, counts: { add, merge, skip, hold }, rows: [{ line, what, action, why, data, code? }], refusal, notes, country: { shop, source, how }, company_id, tax_codes? } — the DRY RUN; nothing is written. A country refusal: 422 { code: MOVE_IN_COUNTRY · _UNSTATED · _WORD · MOVE_IN_FOREIGN · MOVE_IN_COMPANY } */
// @does The file and the owner's column choices in -> we plan the move-in without writing anything -> what would be added, merged, skipped or held (owner only).
router.post('/move-in/preview', auth, owner, on, bulkTurn, declaresStatuses([503]), ...checked('POST /move-in/preview'), async (req, res) => {
  try {
    const e = ctx(req);
    const { m: moveMeta, pl: movePlan } = await withEntity(e, async (handle) => {
      const done = await moveInPlan(req, handle);
      /* AI-F-03: what Suspense will hold is the posting engine's own dry run, never the plan's sum (lib/move-in previewSuspense) */
      const said = await MoveIn.previewSuspense(handle, e, done.pl, { world: done.w, as_at: done.m.as_at, currency: curOf(req), client_ref: done.m.client_ref, by: byOf(req) });
      done.pl.notes = (done.pl.notes || []).concat(said);
      return done;
    });
    res.json(Object.assign({ kind: moveMeta.kind, source: moveMeta.source, side: moveMeta.side, as_at: moveMeta.as_at }, movePlan));
  } catch (err) {
    problem(req, res, require('../lib/move-in-not-loaded').previewFailure(err, req));
  }
});
/** POST /move-in/import { …as preview, confirm: true } → { kind, source, side, as_at, added, merged, skipped, held, rows: [the skipped and the held, with why (+ code)], notes, entry?,
 *  source_code_written?, proof, proof_stored, import_id } — ONE transaction; a refusal writes nothing (422 with the code and the sentence) */
// @does The same file with confirm true in -> we add and merge the parties or items in one transaction and keep a match proof -> the counts and the proof (owner only).
router.post('/move-in/import', auth, owner, on, bulkTurn, declaresStatuses([409, 503]), ...checked('POST /move-in/import'), async (req, res) => {
  try {
    if ((req.body || {}).confirm !== true) return refuse(req, res, 400, 'BOOKS_BAD_REQUEST', 'Not confirmed', 'Nothing was imported — this needs an explicit confirmation.');
    const entity = ctx(req), links = linksModeOf(req.body, MoveIn.kindOf((req.body || {}).kind)); /* when the assumed links are planned (ORDER-1220) */
    if (links.bad) return refuse(req, res, 400, 'BOOKS_BAD_REQUEST', 'Not understood', links.bad);
    const startMoved = await moveInLower(req); /* MOVEIN-PAST-YEAR-1: "books start on", on its OWN transaction before the journals' */
    const out = await withEntity(entity, async (handle) => {
      const { m: meta, pl: planned, w: world } = await moveInPlan(req, handle);
      const result = await MoveIn.apply(handle, entity, planned, { world, setting: req.books, by: byOf(req), as_at: meta.as_at, currency: curOf(req), client_ref: meta.client_ref, links_mode: links.mode });
      return Object.assign({ side: meta.side, as_at: meta.as_at }, result, startMoved);
    });
    MoveIn.afterCommit(entity, out); /* committed: only now the items are metered (a refusal above threw, so a rolled-back move-in meters nothing) */
    res.json(out);
  } catch (failure) {
    problem(req, res, require('../lib/move-in-not-loaded').importFailure(failure, req)); /* a file that did not load says so (MOVE_IN_NOT_LOADED), never a bare 500 */
  }
});
/** GET /move-in/imports → { ready, why, imports: [{ import_id, source, company_id, source_country, country_how, kind, side, as_at, counts, proof, created_at }] } —
 *  the latest 20 imports with their MATCH PROOF (W1.10, b765), read back. Owner only. Before b765: ready false with the sentence. One transaction. */
// @does Nothing in -> we read the latest 20 move-in imports with their match proof -> the list of imports (owner only).
router.get('/move-in/imports', auth, owner, on, ...checked('GET /move-in/imports'), async (req, res) => {
  try {
    const e = ctx(req);
    const proofs = await withEntity(e, (conn) => require('../lib/move-in-proof').list(conn, e));
    res.json({ ready: proofs.ready, why: proofs.why, imports: proofs.imports, sources: MoveIn.sourcesFor(req.books && req.books.country) });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/* ── PARALLEL RUN (PR1) — an auditor's Tally / Xero / QBO period beside ours, line by line (lib/parallel-run). Their figures are a SNAPSHOT: read from export
   files, kept insert-only (b309 books_compare_part), NEVER posted. Who may: the money readers (moneyReader: the owner, the shop's accountant or bookkeeper, a live grant, the shop's auditor); the server answers may + why, the screen greys with the sentence. ── */
const ParallelRun = require('../lib/parallel-run');
const COMPARE_NOT_READY = waiting('The books comparison', false, 'It was not run and nothing was posted.');
/* compare and the returns read behind the ONE money-reader gate (moneyReader: owner, the shop's accountant or bookkeeper, a live grant, the auditor): READ_MONEY_WORDS is the sentence it answers with */
const notMigrated = () => {
  const refusal = new Error(COMPARE_NOT_READY);
  refusal.code = 'BOOKS_NOT_MIGRATED';
  return refusal;
};
/** GET /compare → { currency, ready, why, may: { load: { may, why } }, snapshots: [{ snapshot_id, label, source, period_from, period_to, currency, parts, lines, created_at }] } — one transaction */
// @does Nothing in -> we list the parallel-run snapshots loaded from the old package -> the snapshots and whether the caller may load more.
router.get('/compare', auth, noKey, on, moneyReader, ...checked('GET /compare'), async (req, res) => {
  try {
    const e = ctx(req);
    const out = await withEntity(e, async (handle) => {
      const ready = await Store.compareReady();
      return { ready, snapshots: ready ? await Store.compareSnapshots(handle, e) : [] };
    });
    res.json({
      currency: curOf(req),
      ready: out.ready,
      why: out.ready ? null : COMPARE_NOT_READY,
      may: { load: { may: out.ready, why: out.ready ? null : COMPARE_NOT_READY } },
      parts: ParallelRun.PARTS.map((item) => ({ part: item, label: ParallelRun.PART_WORD[item] })),
      sources: ParallelRun.SOURCES.map((item) => ({ source: item, label: ParallelRun.SOURCE_WORD[item] })),
      snapshots: out.snapshots
    });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /compare/preflight { part, source, csv | xlsx | xml, sheet?, header_row? } → { part, source, format: table | tally_xml, headers, fields, guess, missing, ready, rows_total, sample } — nothing is read of the shop, nothing written */
// @does A report file (CSV, Excel or Tally XML) from the old package in -> we read its columns and guess the fields -> the headers and guesses.
router.post('/compare/preflight', auth, noKey, on, moneyReader, ...checked('POST /compare/preflight'), async (req, res) => {
  try {
    const body = req.body || {},
      part = ParallelRun.partOf(body.part),
      source = ParallelRun.sourceOf(body.source);
    if (body.xml && source !== 'tally')
      throw Object.assign(new Error('Only a Tally export comes as XML — export ' + ParallelRun.SOURCE_WORD[source] + "'s report as CSV or Excel."), {
        code: 'BOOKS_BAD_REQUEST'
      });
    const guessed = ParallelRun.preflight(body, part, curOf(req)); /* a Tally XML carries no sheet, sheets or header_row (undefined, as before) */
    res.json({ part, source, format: guessed.format, headers: guessed.headers, fields: guessed.fields, guess: guessed.guess, missing: guessed.missing, ready: guessed.ready, rows_total: guessed.rows_total, sample: guessed.sample, sheet: guessed.sheet, sheets: guessed.sheets, header_row: guessed.header_row });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /compare/snapshots { snapshot_id?, label, source, part, period_from?, period_to, file_name?, csv | xlsx | xml, decisions? } → { snapshot_id, part, label, source, period_from, period_to, rows, skipped }
 *  A new snapshot with its first part, or one more part on a snapshot (its label, source and period are kept). Insert-only: a part it already has → 409. One transaction. */
// @does A report file with its label, part and period in -> we store it as a snapshot part for the parallel run, insert-only -> the snapshot id and its lines.
router.post('/compare/snapshots', auth, noKey, on, moneyReader, ...checked('POST /compare/snapshots'), async (req, res) => {
  try {
    const body = req.body || {},
      e = ctx(req),
      part = ParallelRun.partOf(body.part),
      currency = curOf(req);
    const out = await withEntity(e, async (db) => {
      if (!(await Store.compareReady())) throw notMigrated();
      const head = body.snapshot_id ? await existingSnapshotHead(db, e, body, part) : newSnapshotHead(req, body);
      if (body.xml && head.source !== 'tally') throw Object.assign(new Error('Only a Tally export comes as XML.'), { code: 'BOOKS_BAD_REQUEST' });
      const parallelRead = ParallelRun.read(body, part, currency);
      if (!parallelRead.rows.length) throw Object.assign(new Error('Nothing to compare in that file — every row was skipped or blank.'), { refused: true });
      const id = await Store.insertComparePart(
        db,
        e,
        Object.assign({}, head, { part, currency: currency, file_name: body.file_name ? String(body.file_name).slice(0, 120) : null, rows: parallelRead.rows, by: byOf(req) })
      );
      if (!id) throw Object.assign(new Error('This snapshot already has their ' + ParallelRun.PART_WORD[part].toLowerCase() + '.'), { status: 409 });
      return Object.assign({}, head, { part, rows: parallelRead.rows.length, skipped: parallelRead.skipped });
    });
    res.json({ snapshot_id: out.snapshot_id, label: out.label, source: out.source, period_from: out.period_from, period_to: out.period_to, part: out.part, rows: out.rows, skipped: out.skipped });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** a part added to a snapshot that is already here: its head (id, label, source, period), or the refusal in words (no such snapshot; their part is already in it) */
async function existingSnapshotHead(db, e, body, part) {
  if (!UUID.test(String(body.snapshot_id))) throw Object.assign(new Error('Which snapshot?'), { code: 'BOOKS_BAD_REQUEST' });
  const have = await Store.compareParts(db, e, String(body.snapshot_id));
  if (!have.length) {
    const x = new Error('That snapshot is not here.');
    x.code = 'BOOKS_NOT_FOUND';
    throw x;
  }
  if (have.some((item) => item.part === part))
    throw Object.assign(new Error('This snapshot already has their ' + ParallelRun.PART_WORD[part].toLowerCase() + ' — start a new snapshot for a fresh file.'), {
      status: 409
    });
  return {
    snapshot_id: String(body.snapshot_id),
    label: have[0].label,
    source: have[0].source,
    period_from: have[0].period_from,
    period_to: have[0].period_to
  };
}
/** the first part of a NEW snapshot: its head from the request (last day of their period, the name), or the refusal in words */
function newSnapshotHead(req, body) {
  const to = dateQ(body.period_to, null),
    from = dateQ(body.period_from, null);
  if (!to) throw Object.assign(new Error('Pick the last day of their period.'), { code: 'BOOKS_BAD_REQUEST' });
  if (from && from > to) throw Object.assign(new Error('The period starts after it ends.'), { code: 'BOOKS_BAD_REQUEST' });
  const label = String(body.label || '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 80);
  if (!label) throw Object.assign(new Error('Give the snapshot a name.'), { code: 'BOOKS_BAD_REQUEST' });
  return { snapshot_id: require('crypto').randomUUID(), label, source: ParallelRun.sourceOf(body.source), period_from: from || fyStart(req, to), period_to: to };
}
/** India's own GSTR-3B for the month of `to`, read from the rail (lib/tax-copy ledgerFor); a month it cannot read whole comes back as a refused Error that the compare says on that part, never a short month compared */
async function indiaReturnFromRail(entity, to) {
  try {
    const taxCopy = require('../lib/tax-copy'),
      taxLines = require('../lib/tax-lines'),
      ledgerCopy = await taxCopy.ledgerFor(entity, to.slice(0, 7), { carriedItc: true });
    if ((ledgerCopy.dropped || []).length) throw new Error('ACC-266 C5: ' + ledgerCopy.dropped.length + ' bill(s) could not be read — a short month is not compared');
    return Object.assign(ParallelRun.gstr3bBoxes(taxLines.gstr3b(ledgerCopy.ledger, ledgerCopy.me, ledgerCopy.bounds.period)), { short: 'GSTR-3B' });
  } catch (err) {
    const unread = new Error('Our GSTR-3B for ' + to.slice(0, 7) + ' could not be read from the rail.');
    unread.refused = true;
    return unread;
  }
}
/** the snapshot's parts and OUR figures for its period, read in ONE transaction; each of our parts an engine refuses is the refusal itself, said on that part → { parts, chart, lines, ours, from, to } */
async function compareFetch(req, entity, id, pack) {
  return withEntity(entity, async (db) => {
    if (!(await Store.compareReady())) throw notMigrated();
    const parts = await Store.compareParts(db, entity, id);
    if (!parts.length) {
      const x = new Error('That snapshot is not here.');
      x.code = 'BOOKS_NOT_FOUND';
      throw x;
    }
    const to = parts[0].period_to,
      from = parts[0].period_from || fyStart(req, to),
      hasPart = (part) => parts.some((item) => item.part === part),
      ours = {};
    /* an engine's refusal (a P&L across two years, a return period not known) is said on that part; a database error is not swallowed */
    const partOrRefusal = async (fn) => {
      try {
        return await fn();
      } catch (err) {
        if (err && /^[0-9A-Z]{5}$/.test(String(err.code || '')) && !err.refused) throw err;
        return err instanceof Error ? err : new Error(String(err));
      }
    };
    const chart = await Store.accounts(db, entity),
      lines = await Store.entryLines(db, entity, from, to, null, null);
    if (hasPart('tb')) ours.tb = await partOrRefusal(() => BooksLib.trialBalance(db, entity, to));
    if (hasPart('pl')) ours.pl = await partOrRefusal(() => BooksLib.profitAndLoss(db, entity, from, to));
    if (hasPart('bs')) ours.bs = await partOrRefusal(() => BooksLib.balanceSheet(db, entity, to, BooksLib.entityBasisOf(req.books)));
    if (hasPart('ret') && pack.id !== 'IN') {
      const returnPart = parts.find((item) => item.part === 'ret'),
        full = (returnPart.rows || []).some((item) => /^G(2|3|10|11)\b/i.test(String(item.name)));
      ours.ret = await partOrRefusal(() => Period().taxReturn(entity, req.books, { on: to, simpler: full ? '0' : undefined }, db));
    }
    return { parts, chart, lines, ours, from, to };
  });
}
/** the compare for one snapshot: its parts and our figures for its period in ONE transaction (chart · the period's entry lines · TB / P&L / BS · the BAS / VAT201);
 *  India's GSTR-3B is the rail's own read (lib/tax-copy ledgerFor) after it — the one second read. Each of our parts that cannot be read is said, not thrown. */
async function compareRead(req) {
  const e = ctx(req),
    id = String(req.params.id);
  if (!UUID.test(id)) {
    const x = new Error('Not found');
    x.code = 'BOOKS_NOT_FOUND';
    throw x;
  }
  const pack = BooksLib.packOf(req.books),
    currency = curOf(req);
  const fetched = await compareFetch(req, e, id, pack);
  if (fetched.parts.some((item) => item.part === 'ret') && pack.id === 'IN') fetched.ours.ret = await indiaReturnFromRail(e, fetched.to);
  const comparison = ParallelRun.compare({ parts: fetched.parts, chart: fetched.chart, ours: fetched.ours, lines: fetched.lines, currency: currency, from: fetched.from, to: fetched.to });
  const firstPart = fetched.parts[0];
  return Object.assign(
    {
      currency,
      snapshot: {
        snapshot_id: firstPart.snapshot_id,
        label: firstPart.label,
        source: firstPart.source,
        source_word: ParallelRun.SOURCE_WORD[firstPart.source],
        period_from: fetched.from,
        period_to: fetched.to,
        parts: fetched.parts.map((item) => item.part)
      }
    },
    comparison
  );
}
/** GET /compare/:id → { currency, snapshot, parts: { tb|pl|bs|ret: { part, title, from, to, file_name, lines: [{ key, status, name, their_name, their_code, their_line, our_codes, theirs_minor,
 *  ours_minor, diff_minor, cause, why, entries: [{ entry_id, entry_no, date, amount_minor, chit_id, ref, kind, rail }], entries_n, open }], counts, error } }, counts, effort } — differences first */
// @does A snapshot id in -> we compare each line of the old package's report with our books and name the cause of each difference -> the comparison.
router.get('/compare/:id', auth, noKey, on, moneyReader, ...checked('GET /compare/:id'), async (req, res) => {
  try {
    if (await costBlindStops(req, res, ctx(req), REPORT_COST_BLIND_SAY)) return; /* ONEP-4/F1: the compare holds our TB / P&L / BS, refused like /pl, before the snapshot is even looked up */
    res.json(await compareRead(req));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** GET /compare/:id/csv → the same compare as a .csv for the auditor's file */
// @does A snapshot id in -> we make the same comparison as above -> a CSV file for the auditor.
router.get('/compare/:id/csv', auth, noKey, on, moneyReader, ...checked('GET /compare/:id/csv'), async (req, res) => {
  try {
    if (await costBlindStops(req, res, ctx(req), REPORT_COST_BLIND_SAY)) return; /* ONEP-4/F1: the compare holds our TB / P&L / BS, refused like /pl, before the snapshot is even looked up */
    const compared = await compareRead(req);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="parallel-run-' + compared.snapshot.period_to + '.csv"');
    res.send(ParallelRun.csv(compared, compared.currency));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
const reopenLimiter = require('../lib/rate-limit').namedLimiter({ name: 'books-reopen', perMin: 10, env: 'BOOKS_REOPEN_PER_MIN', by: 'business', message: 'Open a month or a year again in a minute.' }); /* column rate_limited: a reopen moves the lock date back, so it has its own small budget */
/** POST /periods/:fy/:p/reopen { reason } → { ok, fiscal_year, period, status } — the owner opens the LAST hard-locked month again (a month a year close locked opens with its year) */
// @does A hard-locked month and a reason in -> we open it again if it is the last locked month, and log it -> the month (owner only).
router.post('/periods/:fy/:p/reopen', auth, owner, on, ...checked('POST /periods/:fy/:p/reopen'), reopenLimiter, async (req, res) => {
  try {
    if (!/^\d{4}(-\d{2})?$/.test(req.params.fy) || !/^\d{1,2}$/.test(req.params.p)) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const month = await BooksLib.reopenMonth(null, ctx(req), req.params.fy, Number(req.params.p), byOf(req), (req.body || {}).reason);
    res.json({ ok: month.ok, fiscal_year: month.fiscal_year, period: month.period, status: month.status });
  } catch (err) { problem(req, res, refusalOf(err, req)); }
});
/** POST /periods/:fy/:p/lock { reason, hard } · /unlock { reason } → { period: { fiscal_year, period, status } } */
// @does A year, a month and lock or unlock in -> we lock (soft or hard) or reopen that month with a reason -> the month's status (owner only).
router.post('/periods/:fy/:p/:act', auth, owner, on, ...checked('POST /periods/:fy/:p/:act'), async (req, res) => {
  try {
    const { fy: fiscalYear, p: part, act: action } = req.params;
    if (!/^\d{4}(-\d{2})?$/.test(fiscalYear) || !/^\d{1,2}$/.test(part) || ['lock', 'unlock'].indexOf(action) < 0) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const body = req.body || {};
    const status = action === 'unlock' ? 'open' : body.hard === true ? 'hard_locked' : 'soft_locked';
    const updated = await BooksLib.setPeriod(null, ctx(req), fiscalYear, Number(part), status, byOf(req), body.reason, { amendTax: action === 'unlock' && body.amend_tax === true });
    res.json({ ok: true, period: { fiscal_year: updated.fiscal_year, period: updated.period, status: updated.status } });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /year/:fy/close { returns_lodged?: true — the owner says this year's returns were lodged outside the books, so none is re-prepared (PAST-YEARS; recorded on every month and in the change log) } → { ok, fiscal_year, next, locked, opening, warnings: [{ name, count, why }] — waiting actions · bank not reconciled · the auditor's open queries: named, never a gate } · refused (422) with { refusals: [{ name, why }] } in plain words · a closed year answers { ok, duplicate: true } */
// @does A financial year in -> we close the year, carry the opening balances forward and lock it, or refuse with plain reasons -> the result (owner only).
router.post('/year/:fy/close', auth, owner, on, ...checked('POST /year/:fy/close'), async (req, res) => {
  try {
    if (!/^\d{4}(-\d{2})?$/.test(req.params.fy)) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const closed = await BooksLib.closeYear(null, ctx(req), req.params.fy, byOf(req), { returnsLodged: (req.body || {}).returns_lodged === true, req });
    if (closed.ok) return res.json({ ok: closed.ok, duplicate: closed.duplicate, declared: closed.declared, returns_lodged: closed.returns_lodged, fiscal_year: closed.fiscal_year, next: closed.next, locked: closed.locked, opening: closed.opening, warnings: closed.warnings || [] });
    const message = closed.refusals.map((x) => x.why).join(' '),
      legacy = { ok: false, fiscal_year: closed.fiscal_year, error: message, message, refusals: closed.refusals };
    /* ACC-204: a tax period of the year not closed yet names the answer (the screen opens Tax close on the code); every other refusal stays YEAR_CLOSE_REFUSED */
    if (closed.refusals.some((x) => x.name === 'return_open')) return problem(req, res, { status: 422, code: 'PERIOD_RETURN_OPEN', detail: message, legacy });
    problem(req, res, { status: 422, code: 'YEAR_CLOSE_REFUSED', detail: message, legacy });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /year/:fy/reopen { reason } → { ok, fiscal_year, reopened } — the owner opens the NEWEST closed year again (logged; posting opens; close again as before) */
// @does A closed year and a reason in -> we open that year again if it is the newest closed one, and log it -> the year (owner only).
router.post('/year/:fy/reopen', auth, owner, on, ...checked('POST /year/:fy/reopen'), reopenLimiter, async (req, res) => {
  try {
    if (!/^\d{4}(-\d{2})?$/.test(req.params.fy)) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const year = await BooksLib.reopenYear(null, ctx(req), req.params.fy, byOf(req), (req.body || {}).reason);
    res.json({ ok: year.ok, fiscal_year: year.fiscal_year, reopened: year.reopened });
  } catch (err) { problem(req, res, refusalOf(err, req)); }
});
/** GET /year/:fy/status → { fiscal_year, closed, closed_with? { at, by, by_name, how, profit_minor? } (a closed year's evidence), can_close, can_close_if_lodged, reclosing, refusals, warnings, months, next } — what a close would say, nothing written */
// @does A financial year in -> we read what a close would say, writing nothing -> closed, can_close, the refusals and the months.
router.get('/year/:fy/status', auth, moneyReader, on, ...checked('GET /year/:fy/status'), async (req, res) => {
  try {
    if (await costBlindStops(req, res, ctx(req), REPORT_COST_BLIND_SAY)) return; /* ACC-292: a report holding costs is refused whole, before anything is looked up or built */
    if (!/^\d{4}(-\d{2})?$/.test(req.params.fy)) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const e = ctx(req);
    const { yearState, closedEvent } = await withEntity(e, async (handle) => {
      const state = await BooksLib.yearState(handle, e, req.params.fy, { warn: true, req });
      return { yearState: state, closedEvent: state.closed ? await Store.yearCloseEvent(handle, e, state.fiscal_year) : null };
    });
    res.json(require('../lib/books-year-past').statusAnswer(req, yearState, closedEvent, curOf(req)));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
// @does Optionally a year in -> we read each month's lock state, figures (sales_minor is ex-tax, the P&L's income, since 15 Nov 2026), tax return state and change trail -> the periods.
router.get('/periods', auth, periodsReader, on, ...checked('GET /periods'), async (req, res) => {
  try {
    const e = ctx(req);
    const yearAsked = req.query.fy ? String(req.query.fy) : null;
    const { parts, marks } = await withEntity(e, async (handle) => {
      const parts = await MonthsRead.read(handle, e, yearAsked), all = parts.rows, figures = parts.figures;
      /* REP-69 A: the months are chosen by entries, not by an SV sum: a bank-fed client has income and no SV entry. ONE-FIGURE: a month's "sales" is the profit and loss's income for that month (its total_income_minor: the sales ledgers, before tax) — the entry totals the store sums carry the tax in them, so they only count the entries */
      const byMonth = new Map(all.map((item) => [item.fiscal_year + '|' + Number(item.period), item]));
      const withSales = !req.reads_money ? [] : figures.filter((x) => x.entries > 0 && byMonth.get(x.fiscal_year + '|' + x.period) && Number(x.period) >= 1);
      const monthlyPl = await BooksLib.profitAndLossMonths(handle, e, withSales.map((x) => { const month = byMonth.get(x.fiscal_year + '|' + x.period); return { from: booksEngines.ymd(month.start_date), to: booksEngines.ymd(month.end_date) }; })); /* ONE read of the lines for every month, the P&L engine once per month */
      withSales.forEach((item, n) => { item.sales_minor = Number(monthlyPl[n].total_income_minor || 0); item.profit_minor = Number(monthlyPl[n].profit_minor || 0); /* C-F-01: income less expenses, before tax, from the same P&L read: a month of rent and fees is a loss, not "no income" */ });
      const marks = req.query.marks ? await require('../db').trySavepoint(handle, () => require('../lib/books-period-choices').checkedByMonth(handle, e, all, figures), null) : null; /* a read that fails inside the transaction is rolled back to its savepoint: the picker then names no count. ?marks=1: each month's checked n of m (review-mark's rule, one read) */
      return { parts, marks };
    });
    const figures = parts.figures, setting = parts.setting,
      periodChoices = require('../lib/books-period-choices'),
      { dated, shopDay, lockLine, beginDay, advised } = MonthsRead.advise(parts, { owner: isOwner(req), why: require('../lib/access').canEdit(req.identity) ? SAID.ownerOnly : 'View-only: you can read the books, not change them.' });
    /* the year under review ({ fy, from, to }) is the server's, from the months as stored: every view of a firm opens on it (W15 / W17) */
    const shown = stripFigures(req, req.query.marks ? periodChoices.withChecked(advised, marks) : advised); /* STAFF-BOOKS: the months without their figures for a seat that may not read them */
    const whole = (Object.assign({ return_name: require('../lib/pack-words').wordsFor(BooksLib.packOf(setting)).returnShort /* RW3-16: the client's own return word (BAS · VAT return), so a page with no pack registry names its tab; null = no word */, under_review: periodChoices.underReview(BooksLib.markBeforeBooks(dated, beginDay), shopDay), years: periodChoices.yearsOf(shown, shopDay), months_to_lock: BooksLib.monthsNotLocked(BooksLib.markBeforeBooks(shown, beginDay), shopDay) /* W4-13: the ONE count of months to lock (the practice read's own function), so Months and Month lock say what the year box says */, periods: shown.filter((item) => !yearAsked || item.fiscal_year === yearAsked) }, lockLine)); /* W22: books_start · lock_date · gaps, the one lock line */
    res.json(req.reads_money ? await forBooksDoor(req, e, 'periods', whole) : whole); /* ACC-292: a month's profit is cost money */
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

/* ── packs ──────────────────────────────────────────────────────────────────────────────────────────────────── */
function manifestView(manifest) {
  const shown = manifest || {};
  return Object.assign({}, shown, {
    files: (shown.files || []).map((item) => ({
      name: item.file || item.name,
      file: item.file || item.name,
      sha256: item.sha256,
      bytes: item.bytes,
      rows: item.rows
    })),
    controls: { counts: shown.counts || null, totals: shown.totals || null, checks: shown.checks || null }
  });
}
// @does Nothing in -> we list the accountant packs built for this shop -> the packs (owner only).
router.get('/packs', auth, ownerOrAccountant, on, ...checked('GET /packs'), async (req, res) => {
  try {
    const e = ctx(req);
    const rows = await withEntity(e, (handle) => Store.packs(handle, e));
    res.json({
      packs: rows.map((item) => ({
        pack_id: item.pack_id,
        kind: item.kind,
        fiscal_year: item.fiscal_year,
        period: item.period,
        created_at: item.created_at,
        sha256: item.sha256,
        stored: !!item.storage_path,
        has_file: !!item.storage_path,
        acknowledged_at: item.acknowledged_at || null,
        delete_after: booksEngines.ymd(item.delete_after)
      }))
    });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
// @does A pack kind, year and period in -> we build the accountant's pack and store its file -> the pack id, checksum and manifest (owner only).
router.post('/packs', auth, ownerOrAccountant, on, ...checked('POST /packs'), async (req, res) => {
  try {
    if (await costBlindStops(req, res, ctx(req), REPORT_COST_BLIND_SAY)) return; /* ACC-292: a report holding costs is refused whole, before anything is looked up or built */
    const b = req.body || {};
    const r = await require('../lib/books-pack').build(ctx(req), { kind: b.kind, fiscal_year: b.fiscal_year, period: b.period, by: byOf(req) });
    res.json({ ok: true, pack: { pack_id: r.pack_id, sha256: r.sha256, stored: r.stored, bytes: r.bytes }, manifest: manifestView(r.manifest) });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/**
 * GET /packs/:id → JSON: { pack, manifest: { files: [{ name, sha256, bytes }], controls }, has_file, file, download }
 *   has_file  boolean — is there a stored zip to download (false: built while storage was not connected)
 *   file      '/api/books/packs/:id/file' — where the ZIP ITSELF is (this route is the manifest, never the pack; critic M10:
 *             the web saved this JSON as "the pack" and then acknowledged it)
 *   download  the same path, or null when has_file is false (kept for the first web build)
 */
// @does A pack id in -> we read its manifest and whether it has a file and was confirmed -> the pack (owner only).
router.get('/packs/:id', auth, ownerOrAccountant, on, ...checked('GET /packs/:id'), async (req, res) => {
  try {
    if (await costBlindStops(req, res, ctx(req), REPORT_COST_BLIND_SAY)) return; /* ACC-292: a report holding costs is refused whole, before anything is looked up or built */
    const e = ctx(req),
      id = String(req.params.id);
    if (!UUID.test(id)) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const pack = await withEntity(e, (handle) => Store.pack(handle, e, id));
    if (!pack) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    res.json({
      pack: {
        pack_id: pack.pack_id,
        kind: pack.kind,
        fiscal_year: pack.fiscal_year,
        period: pack.period,
        created_at: pack.created_at,
        sha256: pack.sha256,
        prev_sha256: pack.prev_sha256,
        stored: !!pack.storage_path,
        acknowledged_at: pack.acknowledged_at,
        delete_after: booksEngines.ymd(pack.delete_after)
      },
      manifest: manifestView(pack.manifest),
      has_file: !!pack.storage_path,
      file: '/api/books/packs/' + id + '/file',
      download: pack.storage_path ? '/api/books/packs/' + id + '/file' : null
    });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
// @does A pack id in -> we fetch the stored zip of that pack -> the zip file to download (owner only).
router.get('/packs/:id/file', auth, ownerOrAccountant, on, ...checked('GET /packs/:id/file'), async (req, res) => {
  try {
    if (await costBlindStops(req, res, ctx(req), REPORT_COST_BLIND_SAY)) return; /* ACC-292: a report holding costs is refused whole, before anything is looked up or built */
    if (!UUID.test(String(req.params.id))) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const downloaded = await require('../lib/books-pack').download(ctx(req), String(req.params.id));
    if (!downloaded.found) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    if (!downloaded.stored)
      return problem(req, res, { status: 409, code: 'PACK_NO_FILE', detail: PACK_NO_FILE_BUILT, legacy: { error: PACK_NO_FILE_BUILT, message: PACK_NO_FILE_BUILT } });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="ledger-pack-' +
        (downloaded.pack.kind || 'pack') +
        '-' +
        (downloaded.pack.fiscal_year || '') +
        (downloaded.pack.period != null ? '-' + downloaded.pack.period : '') +
        '.zip"'
    );
    res.setHeader('X-Pack-SHA256', downloaded.pack.sha256);
    res.end(downloaded.bytes);
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/**
 * POST /packs/:id/ack → { ok, acknowledged_at } — "we have it": the fact that later licenses summarising detail away.
 * ⚠️⚠️ REFUSED FOR A PACK WITH NO STORED FILE (critic M10): 409 { code: 'PACK_NO_FILE', error } — there is nothing the shop
 *   could have downloaded, so there is nothing to acknowledge. Build it again once storage is connected.
 */
const PACK_NO_FILE_BUILT = 'This pack was built while storage was not connected — build it again to download it.';
const PACK_NO_FILE = 'This pack has no file to download, so there is nothing to confirm yet. Build it again, download it, then confirm.';
// @does A pack id in -> we record that the owner downloaded and confirmed the pack, and log it -> the pack (owner only).
router.post('/packs/:id/ack', auth, owner, on, ...checked('POST /packs/:id/ack'), async (req, res) => {
  try {
    const e = ctx(req);
    if (!UUID.test(String(req.params.id))) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const result = await withEntity(e, async (handle) => {
      const p = await Store.pack(handle, e, String(req.params.id));
      if (!p) return null;
      if (!p.storage_path) return { no_file: true };
      const x = await Store.ackPack(handle, e, String(req.params.id), byOf(req));
      if (x) await Store.logChange(handle, e, { by: byOf(req), table_name: 'books_pack', row_id: req.params.id, field: 'acknowledged', new: 'yes' });
      return x;
    });
    if (!result) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    if (result.no_file) return problem(req, res, { status: 409, code: 'PACK_NO_FILE', detail: PACK_NO_FILE, legacy: { error: PACK_NO_FILE, message: PACK_NO_FILE } });
    res.json({ ok: true, acknowledged_at: result.acknowledged_at });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

/* ── recurring entries (b281, DRAFT) and the To-do ─────────────────────────────────────────────────────────── */
const Recurring = () => require('../lib/books-recurring');
const RECURRING_PAGE = 200,
  RECURRING_PAGE_MAX = 500; /* PG-3: a shop's templates are a handful; the page is the ceiling, `more` says when it was reached */
/** GET /recurring?page=&limit= → { recurring: [{ recurring_id, name, event, frequency, next_on, end_on, auto, active, last_done_on, due }], more, next, page, limit } · ONE page (default 200, at most 500; PG-3): follow `next` while `more` · 503 BOOKS_NOT_MIGRATED until b281 runs */
// @does Nothing in -> we list the recurring entries with their next date and whether one is due -> the list (owner only).
router.get('/recurring', auth, owner, on, ...checked('GET /recurring'), async (req, res) => {
  try {
    const paging = pageLimit.firstPageOf(req.query, RECURRING_PAGE, RECURRING_PAGE_MAX),
      asked = await Recurring().list(ctx(req), { limit: paging.limit + 1, offset: paging.offset }); /* one row more than the page says whether another follows (the till's peek) */
    const page = pageLimit.peek(asked, paging.limit, () => paging.page + 1);
    res.json({ recurring: page.rows, more: page.more, next: page.next, page: paging.page, limit: paging.limit });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /recurring { name, event: { kind, …fields as POST /events, no date }, frequency: monthly|quarterly|yearly, next_on, end_on?, auto? } */
// @does A name, an event, a frequency and a next date in -> we save a recurring entry template -> the template (owner only).
router.post('/recurring', auth, owner, on, ...checked('POST /recurring'), async (req, res) => {
  try {
    const template = await Recurring().create(ctx(req), req.books, req.body || {}, byOf(req));
    /* entity first: the web contract reads it on the row (docs/contracts/web-api.json); absent when the store's COLS do not select it */
    res.json({ entity: template.entity, recurring_id: template.recurring_id, name: template.name, event: template.event, frequency: template.frequency, next_on: template.next_on, anchor_day: template.anchor_day, end_on: template.end_on, auto: template.auto, active: template.active, last_done_on: template.last_done_on, created_by: template.created_by, created_at: template.created_at, updated_at: template.updated_at, due: template.due });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** PATCH /recurring/:id — a merge-patch: only the fields sent change */
// @does A template id and the fields to change in -> we change only those fields -> the template (owner only).
router.patch('/recurring/:id', auth, owner, on, ...checked('PATCH /recurring/:id'), async (req, res) => {
  try {
    if (!UUID.test(String(req.params.id))) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const template = await Recurring().patch(ctx(req), req.books, String(req.params.id), req.body || {}, byOf(req));
    res.json({ entity: template.entity, recurring_id: template.recurring_id, name: template.name, event: template.event, frequency: template.frequency, next_on: template.next_on, anchor_day: template.anchor_day, end_on: template.end_on, auto: template.auto, active: template.active, last_done_on: template.last_done_on, created_by: template.created_by, created_at: template.created_at, updated_at: template.updated_at, due: template.due });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** DELETE /recurring/:id — stops it (active: false); nothing is deleted, and what it posted stays */
// @does A template id in -> we stop it, deleting nothing that it posted -> the stopped template (owner only).
router.delete('/recurring/:id', auth, owner, on, ...checked('DELETE /recurring/:id'), async (req, res) => {
  try {
    if (!UUID.test(String(req.params.id))) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const template = await Recurring().stop(ctx(req), String(req.params.id));
    res.json({ entity: template.entity, recurring_id: template.recurring_id, name: template.name, event: template.event, frequency: template.frequency, next_on: template.next_on, anchor_day: template.anchor_day, end_on: template.end_on, auto: template.auto, active: template.active, last_done_on: template.last_done_on, created_by: template.created_by, created_at: template.created_at, updated_at: template.updated_at, due: template.due, stopped: template.stopped });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /recurring/:id/post — accept the proposal: posts the due day as an MJ entry (client_ref = template + date) and moves it on · POST /recurring/:id/skip — let it pass */
// @does A template id in -> we post the due day as a journal entry once and move the template on -> what was posted (owner only).
router.post('/recurring/:id/post', auth, owner, on, ...checked('POST /recurring/:id/post'), async (req, res) => {
  try {
    if (!UUID.test(String(req.params.id))) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const out = await Recurring().accept(ctx(req), req.books, String(req.params.id), byOf(req));
    res.json({ posted: out.posted, template: out.template, date: out.date });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
// @does A template id in -> we skip the due day without posting and move the template on -> the skipped day (owner only).
router.post('/recurring/:id/skip', auth, owner, on, ...checked('POST /recurring/:id/skip'), async (req, res) => {
  try {
    if (!UUID.test(String(req.params.id))) return refuse(req, res, 404, 'NOT_FOUND', 'Not found');
    const out = await Recurring().skip(ctx(req), String(req.params.id));
    res.json({ skipped: out.skipped, template: out.template });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** GET /todo → [{ kind, count, words, action: { label, screen, call }, items? }] — CB Accounts' home; only what needs doing is listed. Kinds: bills_to_accept · suppliers_to_add · bills_unrated (F5 A1: a bill with an unrated line, listed never changed) · months_not_locked · closing_stock_missing · gst_due · recurring_due · accrual_reversals_due · year_close_possible */
// @does Nothing in -> we read what needs doing in the books and the action for each -> a list of to-do kinds with counts.
router.get('/todo', auth, noKey, on, ...checked('GET /todo'), async (req, res) => {
  try {
    res.json(req.query.count === '1' ? await require('../lib/books-needs').todoCountFor(ctx(req), req, req.books) : await forBooksDoor(req, ctx(req), 'todo', await require('../lib/books-needs').todoRowsFor(ctx(req), req, req.books))); /* ?count=1: Home's card asks the count alone (same todo() call, no list) */
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

module.exports = router;
/* ── the period-end routes (engines v1.14–v1.16; lib/books-period.js builds each event THROUGH THE ENGINE) ─────────────
   Owner-only, switch on, idempotent (client_ref, or the entry's natural key), refused in a locked month (PERIOD_LOCKED, 409).
   The asset ones answer 503 BOOKS_NOT_MIGRATED until b280 (DRAFT) is run. */
const Period = () => require('../lib/books-period');
const route = (method, p, fn, gates) =>
  router[method](p, auth, owner, ...(gates || []), on, ...checked(method.toUpperCase() + ' ' + p), async (req, res) => {
    try {
      res.json(await fn(req, ctx(req), req.books, req.body || {}, byOf(req)));
    } catch (err) {
      problem(req, res, refusalOf(err, req));
    }
  });
/** GET /assets?asOf → { currency, asOf, assets: [{ asset_id, name, asset_class, cost_minor, put_to_use, accumulated_minor, wdv_minor, disposed_on }], net_block: [per class, with the ledger's figure beside], total_wdv_minor } */
// @does An as-at date in -> we read the fixed-asset register with depreciation and written-down value -> the assets and the net block per class (owner only).
router.get('/assets', auth, owner, on, ...checked('GET /assets'), async (req, res) => {
  try {
    const assetBook = await Period().listAssets(ctx(req), req.books, dateQ(req.query.asOf, today(req)));
    res.json({ currency: assetBook.currency, asOf: assetBook.asOf, sale_tax: assetBook.sale_tax, assets: assetBook.assets, net_block: assetBook.net_block, total_wdv_minor: assetBook.total_wdv_minor });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /assets { name, class, cost | bill, date, put_to_use?, how | party_id, client_ref } → the purchase entry (MJ) and the register row · { existing: true, name, class, cost, accumulated?, date (before the books began), put_to_use? } → an opening entry and the row */
// @does An asset's name, class, cost and date in -> we post the purchase and add it to the register -> the entry and register row (owner only).
route('post', '/assets', (req, e, setting, body, by) => Period().addAsset(e, setting, body, by));
const assetIdOf = (req) => { /* the asset id of the path, or a plain 404 for something that is not an id */ if (!UUID.test(String(req.params.id))) throw Object.assign(new Error('Not found'), { code: 'BOOKS_NOT_FOUND' }); return String(req.params.id); };
// @does An asset id in -> we work out each missed year from the method the person chose, oldest first -> the years and what each would charge (nothing posted).
router.get('/assets/:id/missed-years', auth, owner, on, ...checked('GET /assets/:id/missed-years'), async (req, res) => { try { res.json(await Period().previewMissedYears(ctx(req), req.books, assetIdOf(req))); } catch (err) { problem(req, res, refusalOf(err, req)); } });
// @does An asset id and the years the preview showed in -> we post each missed year as its own entry and add it to the register -> the entries (owner or accountant seat only).
route('post', '/assets/:id/missed-years', (req, shopId, setting, body, by) => Period().postMissedYears(shopId, setting, assetIdOf(req), body, by));
// @does An asset id and a method in -> we keep the person's choice on that asset while nothing is posted for it -> the asset and its method (owner or accountant seat only).
route('post', '/assets/:id/method', (req, shopId, setting, body) => Period().setAssetMethod(shopId, setting, assetIdOf(req), body));
/** POST /assets/:id/dispose { date, proceeds?, into?, client_ref } */
// @does An asset id with a date and proceeds in -> we post the disposal and close its register row -> the entry (owner only).
route('post', '/assets/:id/dispose', (req, shopId, setting, body, by) => Period().disposeAsset(shopId, setting, assetIdOf(req), body, by));
/** GET /depreciation/schedule?fy&through → { currency, fy, through, entity_basis, basis_assumed, basis_rule, assets: [{ asset_id, name, asset_class, put_to_use, cost_minor, rate_pct, ytd_minor, posted_minor, due_minor, wdv_after_minor }], by_class: [{ class, due_minor }], total_due_minor } — the depreciation to a day, posting nothing */
// @does A financial year and a day in -> we work out each asset's depreciation to that day and what is still to post -> the schedule, nothing posted (owner only).
router.get('/depreciation/schedule', auth, owner, on, ...checked('GET /depreciation/schedule'), async (req, res) => {
  try {
    res.json(await Period().depreciationSchedule(ctx(req), req.books, { fy: req.query.fy, through: req.query.through }));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /depreciation/run { fy, through? } → one entry dated `through` (a month end; the year end when left out) with what the earlier runs of the year have not charged; says which entity basis it used */
// @does A financial year and an optional day in -> we post the depreciation to that day from the register in one entry, once per day -> the entry (owner only).
route('post', '/depreciation/run', (req, e, setting, body, by) => Period().runDepreciation(e, setting, body, by));
/** POST /closing-stock { date, value_minor?, nrv_minor?, method: 'manual' | 'automatic' (valued from the stock ledger — T1-INV) } */
// @does A date and a stock value, typed or valued from the stock ledger, in -> we post the closing stock entry -> the entry (owner only).
route('post', '/closing-stock', (req, e, setting, body, by) => Period().closingStock(e, setting, body, by));
/** POST /gst/close { fy, period } → { utilised, payable_minor, carried_minor, pay_total_minor, entry_no } · POST /gst/pay { fy, period, amounts, bank, challan_no } */
// @does A year and tax period in -> we set the month's input tax against output tax and post what is payable or carried -> the amounts and entry number (owner only).
route('post', '/gst/close', (req, e, setting, body, by) => Period().gstClose(e, setting, body, by));
// @does A period, the amounts, the bank and a challan number in -> we post the tax payment once per attempt -> the entry (owner only).
route('post', '/gst/pay', (req, e, setting, body, by) => Period().gstPay(e, setting, body, by), [onceOnly]); /* FIN-63: a tax payment is a money write — one key per attempt */
/** AC-F-02: a document a locked month moved into (or out of) the period of this return, said in the entry's own words → the note lines (none when the form has no period span) */
async function movedByLockNotes(owner, form) {
  const span = form && ((form.periods || []).find((item) => item.period === form.period) || (form.period && form.period.start ? form.period : null));
  if (!span) return [];
  const inSpan = (day) => day >= span.start && day <= span.end;
  const moved = (await withEntity(owner, (handle) => Store.movedByLock(handle, owner))).filter((entry) => inSpan(entry.posting_date) || inSpan(entry.doc_date));
  return moved.map((entry) => entry.entry_no + ' · ' + entry.words);
}
/** TOUR-FIX1: the 200 answer of a return that is made from the rail, not the ledgers (India: GSTR-1 / 3B) */
function returnFromRailAnswer(err) {
  const pack = err.pack || null;
  const why = pack === 'IN' ? "Your GSTR-1 and GSTR-3B are made from your bills, not from these books. Close and pay the month's GST here." : err.message;
  return { form: null, pack, code: err.code, why, rail: pack === 'IN' ? '/api/tax/gstr' : null };
}
/** GET /returns?period&frequency&simpler&stagger&emirate — BAS1: the shop's OWN return (AU BAS · AE VAT201) READ from the posted books for one period, with the pack's period
 *  table and due dates; every box names the ledgers it counts (lib/books-period.taxReturn → engines gst-returns.returnFor). Owner, or the shop's auditor (ACC-229: whole-entity + can_see_costs, 403 BOOKS_RETURN_READ_NOT_ALLOWED). Prepared, never lodged.
 *  India → 200 { form: null, code: RETURN_FROM_RAIL, why, rail } (GSTR-1 / 3B come from the rail: GET /api/tax/gstr). One transaction, no per-row query. */
/* TOUR-FIX1: a shop whose return is not read from the ledgers (India: the GSTR from the rail) is an ANSWER, not a refusal — 200 with `form: null`,
   the code and the sentence the GST page shows above its close & pay (the 422 was swallowed by the page, 42 failed requests a visit on the tour) */
// @does A tax period in -> we read the shop's own return (BAS or VAT201) from the posted books, India answering from the rail instead -> the return, for the owner or the shop's auditor.
// @does The shop's own return for one period read from its posted books, with the tax credit waiting for a tax invoice when the country pack holds one -> the return answer.
router.get('/returns', auth, moneyReader, on, ...checked('GET /returns'), async (req, res) => {
  try {
    if (await costBlindStops(req, res, ctx(req), REPORT_COST_BLIND_SAY)) return; /* ACC-292: a report holding costs is refused whole, before anything is looked up or built */
    const form = await Period().taxReturn(ctx(req), req.books, req.query || {});
    const movedNotes = await movedByLockNotes(ctx(req), form); /* AC-F-02 */
    if (movedNotes.length) form.notes = (form.notes || []).concat(movedNotes);
    const reply = require('../lib/books-box-rows').returnReply(form); /* the pack's return, every key it can carry named (S34) */
    if (req.query.count) reply.by_period = await require('../lib/books-returns-periods').columnsOf(ctx(req), req.books, req.query, form, today(req)); /* requirement 17: the last N returns, each as it reads alone */
    res.json(reply);
  } catch (err) {
    if (err && err.code === 'RETURN_FROM_RAIL') return res.json(returnFromRailAnswer(err));
    problem(req, res, refusalOf(err, req));
  }
});
/** GET /loans?page&limit → { loans: [{ ref, lender, opening_minor, outstanding_minor, currency, taken_on }], total, page, limit } — the bank line's loan picker; owner, a live grant or the shop's auditor (moneyReader, DEC-268); under the global limiter (api-global) */
// @does Optionally a page and a limit in -> we read each loan's opening and what is still owed from the posted journal -> the loans, a page at a time.
router.get('/loans', auth, moneyReader, on, ...checked('GET /loans'), async (req, res) => {
  try {
    res.json(await Period().listLoans(ctx(req), req.books, req.query));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** GET /gst/lodged → { currency, periods: [{ period, net_minor, closed_at, source }], note } — the net each tax close carried, for the periods of a year the owner declared lodged; closed_at is the CLOSE date, never a lodgement date; owner, a live grant or the shop's auditor (moneyReader) */
// @does Nothing in -> we read the stored tax close of each period of a year declared lodged -> the period, the net it carried and the close date.
router.get('/gst/lodged', auth, moneyReader, on, ...checked('GET /gst/lodged'), async (req, res) => {
  try {
    if (await costBlindStops(req, res, ctx(req), REPORT_COST_BLIND_SAY)) return; /* ACC-292: a report holding costs is refused whole, before anything is looked up or built */
    res.json(await Period().lodgedPeriods(ctx(req), req.books));
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /loans { ref, lender, amount, into, rate?, kind? } · POST /loans/:ref/emi { principal, interest, from?, date, client_ref } */
// @does A lender, an amount and the account it landed in -> we post the loan taken -> the entry (owner only).
route('post', '/loans', (req, e, setting, body, by) => Period().takeLoan(e, setting, body, by));
// @does A loan reference with principal, interest and a date in -> we post the instalment split between them -> the entry (owner only).
route('post', '/loans/:ref/emi', (req, e, setting, body, by) => Period().loanEmi(e, setting, String(req.params.ref).slice(0, 60), body, by));
/** POST /accruals { ref, kind, class, amount, date } → reverses_on · POST /accruals/:ref/reverse (due from reverses_on) */
// @does A reference, kind, class, amount and date in -> we post an accrual and schedule its reversal -> the entry (owner only).
route('post', '/accruals', (req, e, setting, body, by) => Period().accrue(e, setting, body, by));
// @does An accrual reference in -> we post the reversal of that accrual -> the entry (owner only).
route('post', '/accruals/:ref/reverse', (req, e, setting, body, by) => Period().reverseAccrual(e, setting, String(req.params.ref).slice(0, 60), body, by));
/** POST /contra { from, to, amount, date, client_ref } — cash ↔ bank ↔ UPI */
// @does A from account, a to account, an amount and a date in -> we post the transfer between cash, bank and UPI -> the entry (owner only).
route('post', '/contra', (req, e, setting, body, by) => Period().contra(e, setting, body, by));

/* ── FX1 · EXCHANGE RATES AND FOREIGN BALANCES (lib/fx-rates; b391 fx_rate, b392 journal_line txn_currency). A rate is evidence the OWNER types or imports —
   never fetched, never assumed. Everyone who may read the books may read the rates (an auditor checks them); only the owner adds one or revalues. ── */
const FxRates = require('../lib/fx-rates');
const FX_NOT_READY = FxRates.WAITS.rates;
const FX_PAGE = 500,
  FX_PAGE_MAX = 500; /* PG-3: the same 500 rows a read always answered, now a page with `more` */
/** the rates of ONE page, newest first: the statement reads one row more than the page, so `more` says whether another follows (the till's peek) */
async function fxPageOf(entity, query, paging, ready) {
  if (!ready) return pageLimit.peek([], paging.limit);
  const asked = await withEntity(entity, (handle) => FxRates.list(handle, entity, { from: query.from, limit: paging.limit + 1, offset: paging.offset }));
  return pageLimit.peek(asked, paging.limit, () => paging.page + 1);
}
/** ⭐ ACC-377 (d): ?from=AUD&suggest_for=2026-11-01 — a day with no rate gets the newest earlier one (within 7 days) as a SUGGESTION the owner confirms by adding it; never applied by itself */
async function fxSuggestionOf(entity, req, ready) {
  if (!ready || !req.query.from || !req.query.suggest_for) return null;
  return withEntity(entity, (handle) => FxRates.suggest(handle, entity, textOf(req.query.from).toUpperCase(), curOf(req), textOf(req.query.suggest_for)));
}
/** the country pack's FX rule as the screen reads it: the standard, the tax-rate rule and the official source's name (null where the pack names none) */
const { fxRuleOf } = require('../lib/screen-words'); /* W-50: the one door; a research note in a pack never reaches the rule line */
const FX_OWNER_ONLY = 'Only the owner or the shop’s own accountant may add a rate.'; /* UX-222: DECISIONS 22 Nov item 5 — the manager-hat accountant sets FX rates (POST /fx-rates is ownerOrAccountant) */
function fxMay(req, ready) {
  if (!ready) return { may: false, why: FX_NOT_READY };
  return require('../lib/seat-abilities').mayDo('fx_rates', req) ? { may: true, why: null } : { may: false, why: FX_OWNER_ONLY };
}
/** GET /fx-rates?from=USD&page=&limit= → { currency, ready, why, may: { add }, sources, rule: { standard, tax_rate_rule, official_name }, rates: [{ rate_id, date, from, to, rate, source, source_ref, created_at }], more, next, page, limit } — newest day first, ONE page (default 500, at most 500; PG-3): follow `next` while `more` · one transaction */
// @does Optionally a currency in -> we read the exchange rates the owner typed or imported -> the rates and whether the caller may add one.
router.get('/fx-rates', auth, noKey, on, ...checked('GET /fx-rates'), async (req, res) => {
  try {
    const e = ctx(req),
      ready = await FxRates.ready(),
      packFx = BooksLib.packOf(req.books).fx || {};
    const paging = pageLimit.firstPageOf(req.query, FX_PAGE, FX_PAGE_MAX),
      page = await fxPageOf(e, req.query, paging, ready);
    const suggestion = await fxSuggestionOf(e, req, ready);
    res.json({
      ...(req.query.suggest_for ? { suggestion } : {}),
      currency: curOf(req),
      ready,
      why: ready ? null : FX_NOT_READY,
      may: { add: fxMay(req, ready) },
      sources: FxRates.SOURCES,
      rule: fxRuleOf(packFx),
      rates: page.rows,
      more: page.more,
      next: page.next,
      page: paging.page,
      limit: paging.limit
    });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /fx-rates { date, currency, rate, source?, source_ref? } → { rate } — owner; insert-only (a correction is a newer row for the same day). One transaction. */
// @does A date, a currency and a rate in -> we add the rate, insert-only, so a correction is a newer row -> the rate (owner only).
router.post('/fx-rates', auth, noKey, on, ownerOrAccountant, ...checked('POST /fx-rates'), async (req, res) => {
  try {
    const e = ctx(req);
    res.status(201).json({ rate: await withEntity(e, (handle) => FxRates.add(handle, e, req.books, req.body || {}, byOf(req))) });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /fx-rates/import { csv, file_name? } → { added, refused: [{ line, why }], rates } — owner; the good rows in ONE insert, source 'import'. One transaction. */
// @does A CSV of rates in -> we add the good rows and list the refused ones with why -> the count added, the refused lines and the rates (owner only).
router.post('/fx-rates/import', auth, noKey, on, ownerOrAccountant, ...checked('POST /fx-rates/import'), async (req, res) => {
  try {
    const e = ctx(req),
      b = req.body || {};
    const out = await withEntity(e, (handle) => FxRates.importCsv(handle, e, req.books, b.csv, b.file_name ? String(b.file_name).slice(0, 120) : null, byOf(req)));
    res.json({ added: out.added, refused: out.refused, rates: out.rates });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** the financial year and month a revaluation names, or a 400 that says which month */
const fxPeriod = (source) => {
  const fiscalYear = String(source.fiscal_year || ''),
    period = Number(source.period);
  if (!/^\d{4}(-\d{2})?$/.test(fiscalYear) || !Number.isInteger(period) || period < 1 || period > 12)
    throw Object.assign(new Error('Which month? A financial year and a month 1 to 12.'), { code: 'BOOKS_BAD_REQUEST' });
  return { fy: fiscalYear, p: period };
};
/** GET /fx-revalue?fiscal_year&period → { ready, why, may: { post }, date, reverses_on, functional, rows, missing, gain_minor, posted } — Month lock's foreign-balances line. Owner (it shows what parties owe). One transaction. */
// @does A year and month in -> we work out the gain or loss on foreign balances without posting -> the revaluation preview (owner only).
router.get('/fx-revalue', auth, noKey, on, owner, ...checked('GET /fx-revalue'), async (req, res) => {
  try {
    const e = ctx(req),
      { fy: fiscalYear, p: part } = fxPeriod(req.query || {});
    const revaluation = await withEntity(e, (handle) => FxRates.revaluation(handle, e, req.books, fiscalYear, part));
    const whyNot = !revaluation.ready
      ? FxRates.WAITS.balancesView
      : revaluation.posted
        ? 'Revalued — ' + revaluation.posted.entry_no + '.'
        : revaluation.missing[0] || (revaluation.event ? null : 'Nothing to revalue.');
    res.json({
      ready: revaluation.ready,
      why: whyNot,
      may: { post: { may: !!(revaluation.ready && !revaluation.posted && !revaluation.missing.length && revaluation.event), why: whyNot } },
      date: revaluation.date,
      reverses_on: revaluation.reverses_on,
      functional: revaluation.functional,
      rows: revaluation.rows,
      missing: revaluation.missing,
      gain_minor: revaluation.gain_minor,
      posted: revaluation.posted
    });
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});
/** POST /fx-revalue { fiscal_year, period } → { ok, entry_no, reversal_no, gain_minor, date, reverses_on } — owner; the revaluation and its reversal in ONE transaction; idempotent */
// @does A year and month in -> we post the revaluation of foreign balances and its reversal once -> the entry numbers and the gain (owner only).
router.post('/fx-revalue', auth, noKey, on, owner, ...checked('POST /fx-revalue'), async (req, res) => {
  try {
    const e = ctx(req),
      { fy, p } = fxPeriod(req.body || {});
    const out = await withEntity(e, (handle) => FxRates.revalue(handle, e, req.books, fy, p, byOf(req)));
    res.json({ ok: out.ok, duplicate: out.duplicate, entry_no: out.entry_no, reversal_no: out.reversal_no, gain_minor: out.gain_minor, date: out.date, reverses_on: out.reverses_on }); /* a month already revalued answers duplicate, no reversal or dates */
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

router.openapi = { paths: pathsOf(), schemas: {} };
module.exports = router;
module.exports._test = { isOwner, minorOf, flat, manifestView, sourceOf };
/* the books' refusals answered the same way from another door (routes/chits.js POST /:chit_id/payment — drift D1) */
module.exports.fail = fail;
/* the gates every ledger route sits behind, for a sibling router that must keep the ledger's rules (routes/books-money.js) */
module.exports.gates = { reportStop: (req, res) => costBlindStops(req, res, ctx(req), REPORT_COST_BLIND_SAY), noKey, editor, on, owner, moneyReader, basReader, mayReadMoney, ownerOrAccountant, checked, refuse, bankWriter, bankRecordReader, costBlindStops, statementFail, stampOfReq, ctx }; /* mayReadMoney: routes/crm hides dues from the seat this refuses (Y-F-05); the Home finance card the same (AF-F-03) */
module.exports.alreadyPaid = alreadyPaid;
