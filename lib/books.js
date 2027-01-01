// @stage tested
// @stage-note [BOOKS v2] postEntry — THE ONE WRITER of journal_entry / journal_line / account_balance / party_item, in one
// @stage-note transaction; reversals, cheques, allocations and status rows through it too. Off unless the shop enabled it.
'use strict';
/**
 * lib/books.js — A RECORD KEPT BY DOUBLE-ENTRY PRINCIPLE (SPEC-books-v2 §3, §6).
 *
 * OWNS       postEntry — the one writer of journal · lines · balances · party items; the period-open rule (postingDateFor); the allocation lock (lockedItems).
 * CALLED BY  lib/books-hooks (chits → entries) · lib/books-period · lib/books-recurring · routes/books.js
 * FLOW       postEntry → ensureYear (months FOR SHARE) → postingDateFor → plan lines → insert (party rows read under lib/xact-lock) → balances
 * CARD 16-finance/books-posting
 *
 * ⚠️⚠️ Never called "accounting" or "books of account" on any screen (the owner, standing). Screens say Ledger, Day book,
 *   Dues, Statement, Trial balance.
 *
 * ⭐⭐⭐ postEntry(db, entity, event) IS THE ONLY WRITER of the journal, the monthly balances and the party items. It
 *   writes the lines, the monthly balance rows for EVERY line at both grains (account, and account+party — CBLedger's
 *   balanceAsAt reads a complete month from its row alone, so a row that missed a line would be silently wrong), the
 *   party items and the gap-free entry number, in ONE transaction: a failure anywhere rolls all of it back, the number
 *   included, so the series has no gap. tests/books-writer.test.cjs fails if anything else writes those tables.
 * ⭐ THE RULES ARE THE ENGINES': the lines are CBPosting.post's, the balance rows CBLedger.accumulate's, the party items
 *   CBReceivables' (itemsOfBill, itemsOfPayment, confirmItems, statusItem, itemsOfCheque, reverseItems). This file
 *   decides only WHERE and WHEN: which of the shop's ledgers a code is, which month is open, which number comes next.
 * ⭐ OFF IS A NO-OP. With books_setting.enabled false (or the tables not created yet) postEntry returns
 *   { ok: false, off: true } and says so once per shop in the log — never an error a chit could fail on.
 * ⭐ A LOCKED MONTH MOVES THE DATE, NEVER THE DOCUMENT: an entry aimed at a locked month posts on the first open date
 *   after it, doc_date kept (research §6.4; the fix for ERPNext #30547).
 */
const { waiting } = require('./not-migrated');
const CLOCK = require('./shop-clock');
const log = require('./logger');
const engines = require('./books-engines'); const ChartRows = require('./books-chart-rows'); const classAt = require('./books-class-as-at'); const moneyOps = require('./books-money-ops');
/** an entry's party items + the party's CRM activity, one door (BW-01/02/07): every write of party items in this file goes through here */
async function putItems(handle, entity, rows) { await booksStore.insertItems(handle, entity, rows); await require('./crm-books-activity').touched(handle, entity, rows); }
const booksStore = require('./books-store');
const yearPast = require('./books-year-past'); const billDays = require('./books-bill-days'); /* the year close's words · the bill references of a posting line */
const { swappedLines } = require('./books-reversal-date'); /* MK-C: the reversal's swapped lines, offer tag kept, sit with the reversal's other rule */
const { balanceRows } = require('./books-balance-rows'); /* moved out: this file's size row may not grow */
const { journalHead } = require('./books-journal-head'); /* moved out: this file's size row may not grow */
const { MODE_WORDS, dateWords, adviceMay, adviceState, adviceBody, adviceFor, money, decimalPlaces, partyItems } = require('./books-payment-advice');
const { isLockedStatus, monthIsOver, monthsNotLocked, markBeforeBooks, booksLockLine, periodAdvice } = require('./books-month-advice');
const { replayOf } = require('./books-replay'); /* FIN-63 step 2: a repeated confirm answers duplicate */
const { BILL_KIND, CREDIT_KIND } = require('./books-doc-kinds'); /* moved out: this file's size row may not grow */
const countrySetup = require('./country-setup'); /* WX-R2R: enable() opens the ledger on the Country setup's country · currency · year start */

const offSaid = new Set();
const fxRates = () => require('./fx-rates'); /* FX1: lazy — fx-rates reads this module */
const fxPayment = () => require('./books-fx-payment'); /* ACC-377: lazy — it reads this module */
/** minor → major in the currency's own decimals: the api's ONE (books-cashflow.fromMinor), lazy — that module reads this one (ACC-179) */
const fromMinor = (minor, currency) => require('./books-cashflow').fromMinor(minor, currency);
/** a refusal as an Error: the words for the person, a code (BOOKS_REFUSED unless named) and refused: true — thrown, never a 500 */
function refuse(reason, code) {
  const e = new Error(reason);
  e.code = code || 'BOOKS_REFUSED';
  e.refused = true;
  return e;
}
const { fyMonthOf, enableMonthOf } = require('./books-fy-month'); /* ACC-468: the ONE month resolver (setting, else registration, else pack) */
const isoDay = engines.ymd;
const addDays = engines.addDays; /* books-engines addDays */
const stated = countrySetup.currencyStated; /* T2-NATDEF: the stated currency or null — never INR by name */
/** an engine refusal (status 409/422 on the Error) is a refusal here too — named, never a 500 */
function engineRefusal(e) {
  if (e && (e.status === 409 || e.status === 422) && !e.code) {
    e.code = 'BOOKS_REFUSED';
    e.refused = true;
  }
  return e;
}

/** the handle: the caller's (inside its transaction) or our own withEntity */
function onDb(db, entity, fn) {
  return db ? fn(db) : require('../db').withEntity(entity, fn);
}

/**
 * the shop's switch — in a savepoint, so the transaction lives.
 * ⚠️⚠️ null means ONE thing: the table is not there (42P01, b272 not run). A shop that simply has no row yet is OFF —
 *   { entity_id, enabled: false } — never null: enable() read null as "not migrated", nothing else ever inserts the row,
 *   so no shop could be switched on (critic M1, 2026-09-30; every test had seeded a row first).
 */
async function settingOf(db, entity) {
  await db.query('SAVEPOINT books_setting_read');
  try {
    const settingRow = await booksStore.setting(db, entity);
    await db.query('RELEASE SAVEPOINT books_setting_read');
    return settingRow || { entity_id: entity, enabled: false };
  } catch (e) {
    await db.query('ROLLBACK TO SAVEPOINT books_setting_read').catch(log.orElse('books settingOf: the read failed — carried on without it'));
    if (e && e.code === '42P01') return null;
    throw e;
  }
}
const settingFor = (db, entity, opts) => (opts && opts.setting ? opts.setting : settingOf(db, entity)); /* the setting a post or a preview works under: opts.setting when the door hands the row its books gate read for THIS request (a batch of lines reads it once, not once a line; never kept across requests), else read here */
/** ⭐ THE ONE ANSWER to "are this shop's books on" (the books gate routes/books.js on() reads the same settingOf row; GET /me's ledger_on asks here). A shop with no setting row is off; a failed read THROWS — the caller says "unknown", never "off". */
async function ledgerOn(db, entity) {
  const settingRow = await settingOf(db, entity);
  return !!(settingRow && settingRow.enabled);
}
/** the SAME answer as ledgerOn, with no handle: ONE readBatch trip (withEntity's four trips and the SAVEPOINT pair are not needed for one SELECT). Same row (S.SETTING_SQL), same meaning: no row = false, a missing table (42P01) = false as settingOf has it, any other failure THROWS (unknown). GET /me asks here. */
async function ledgerOnBatch(entity) {
  try {
    const [res] = await require('../db').readBatch(entity, null, [{ text: booksStore.SETTING_SQL, params: [entity] }]);
    const settingRow = res && res.rows && res.rows[0];
    return !!(settingRow && settingRow.enabled);
  } catch (e) {
    if (e && e.code === '42P01') return false;
    throw e;
  }
}
/** the country pack a books setting runs on, with the setting's own year start and money laid over it */
function packOf(setting, day) {
  const countryPack = require('./books-pack-pin').packAt(setting, day); /* pack pinning: the version in force on that day (none = today's stamp, else the latest); GOV-AU1: a books setting always holds its country (b272 NOT NULL; enable refuses none) — no 'IN' here */
  return Object.assign({}, countryPack, { fy_start_month: fyMonthOf({ setting, pack: countryPack }), currency: (setting && setting.functional_currency) || countryPack.currency });
}
/** CX2 (A3): the ledger's money — the setting's, else its country pack's; never 'INR' typed (a books route runs only for a shop with a country: countrySetup.gate) */
function curOf(setting) {
  return packOf(setting).currency;
}
const sideOfRole = (role) => (role === 'creditors' ? 'payable' : 'receivable');
const roleOfSide = (side) => (side === 'payable' || side === 'supplier' ? 'creditors' : 'debtors');
/** ⭐ paySide — which control a payment touches, THE one reader (FIN-146; decided in lib/books-pay-side.paySideOf). opts: { side } decided already · { payment_id } read from its own pay:<id> rows · none: record time */
const paySide = (handle, entity, party, direction, opts) => require('./books-pay-side').paySideOf({ S: booksStore, E: engines, controlOf, partyItems }, handle, entity, party, direction, opts);

/* ═══ periods ══════════════════════════════════════════════════════════════════════════════════════════════════ */

/** the year's months exist (created open, the first time an entry lands in that year) */
async function ensureYear(db, entity, fiscalYear, pack, readOnly) {
  const have = await booksStore.periods(db, entity, fiscalYear, !readOnly); /* M1: a posting holds the months FOR SHARE until it commits */
  if (have.length >= 13) return have;
  const packs = engines.packs();
  const yearRange = packs.fyRange(fiscalYear, pack);
  /* ⭐ A PREVIEW WRITES NOTHING: a year not yet started is read as all open — the months it would create are created open — and nothing is inserted */
  if (readOnly) {
    const row = (period, range) =>
      have.find((x) => Number(x.period) === period) || { fiscal_year: fiscalYear, period, start_date: range.start, end_date: range.end, status: 'open' };
    const rows = [row(0, { start: yearRange.start, end: yearRange.start })];
    for (let count = 1; count <= 12; count++) rows.push(row(count, packs.periodRange(fiscalYear, count, pack)));
    return rows;
  }
  await booksStore.insertPeriod(db, entity, { fiscal_year: fiscalYear, period: 0, start_date: yearRange.start, end_date: yearRange.start });
  for (let count = 1; count <= 12; count++) {
    const range = packs.periodRange(fiscalYear, count, pack);
    await booksStore.insertPeriod(db, entity, { fiscal_year: fiscalYear, period: count, start_date: range.start, end_date: range.end });
  }
  return booksStore.periods(db, entity, fiscalYear);
}
/**
 * ⭐ THE LEDGER'S FIRST DAY: the start of the financial year it was switched on in (books_setting.enabled_at, read as the
 * shop's day). Nothing posts before it — what was owed before then comes in as opening balances. null = not known.
 */
function ledgerStart(setting, pack) {
  if (!setting || !setting.enabled_at) return null;
  const ledgerDay = require('./books-hooks').dayOf(setting.enabled_at, setting);
  const packs = engines.packs(),
    fiscalYear = ledgerDay ? packs.fiscalYearOf(ledgerDay, pack) : null;
  return fiscalYear ? isoDay(packs.fyRange(fiscalYear, pack).start) : null;
}
/**
 * ⚠️⚠️ A DATE A PERSON TYPED MUST BE ONE THE LEDGER CAN HOLD (critic M9, 2026-09-30): POST /payments with received_at
 * '2020-01-01' posted, and financial year 2019-20 then EXISTED — every later report carried forward from it. Refused in
 * words: before the ledger's first day (any typed date, and opening balances), or later than tomorrow (the shop's day).
 */
function typedDate(setting, pack, date, opening) {
  const typedDay = isoDay(date);
  beforeStartGate(setting, pack, typedDay);
  if (opening) return;
  futureGate(setting, typedDay);
}
/** ⭐ ONE before-the-start rule (ACC-246): a typed day before the ledger's first day is refused in words — typedDate and a NEW opening (the move-in preview too) end here */
function beforeStartGate(setting, pack, typedDay) {
  const first = ledgerStart(setting, pack);
  if (first && typedDay < first) throw refuse('That date is before this ledger began (' + first + '). What was owed before then goes in as an opening balance.');
}
/** ⭐ ONE future rule: a typed day later than tomorrow (the shop's day) is refused in words — typedDate and a NEW opening (ACC-329) both end here */
function futureGate(setting, typedDay) {
  const today = require('./books-hooks').dayOf(CLOCK.now(), setting);
  if (today && typedDay > addDays(today, 1)) throw refuse('That date is in the future.');
}
/**
 * ⭐ ACC-329: A NEW OPENING MAY NOT BE DATED IN THE FUTURE (it created that future year, and the move-in preview said nothing). Only a NEW opening is gated:
 * writeReversal re-enters postingDateFor with the stored opening's own date and must still be able to undo one already posted, so typedDate does not hold it.
 * ACC-246: and not before the ledger began (the import refused it with 422 while the preview said nothing). Called by postOpening and by the move-in preview (routes/books moveInPlan) — one rule, one sentence.
 */
function openingDateGate(setting, date) {
  const typedDay = isoDay(date);
  if (!typedDay) return;
  beforeStartGate(setting, packOf(setting), typedDay);
  futureGate(setting, typedDay);
}
/** the month rows of the two financial years after `fiscalYear` (oldest first): where a locked month's entry can move on to */
async function yearsAhead(db, entity, fiscalYear, pack, readOnly) {
  const packs = engines.packs();
  const ahead = [];
  for (let index = 1, y = fiscalYear; index <= 2; index++) {
    y = packs.fiscalYearOf(addDays(packs.fyRange(y, pack).end, 1), pack);
    ahead.push(await booksStore.periods(db, entity, y, !readOnly));
  }
  return ahead;
}
/** a date before the ledger's first day posts on that first day (early: true, its own date kept by the caller); any other date stays */
function clampToStart(setting, pack, entryDay) {
  const first = ledgerStart(setting, pack);
  return first && entryDay < first ? { entryDay: first, early: true } : { entryDay, early: false };
}
/**
 * the date an entry dated `date` posts on: itself when its month is open, else the first day of the first open month
 * after it (this year or the next two). Opening entries (period 0) never move: a locked period 0 refuses them.
 * ⭐ THE YEARS BEFORE THE LEDGER BEGAN ARE CLOSED, by the same rule as a locked month: a CHIT dated before the ledger's
 *   first day (a counter whose clock is wrong, a supplier's old invoice) posts on that first day, its own date kept
 *   (moved: true) — it never creates an old financial year. A date a person typed is refused instead (typedDate).
 */
async function postingDateFor(db, entity, date, pack, opening, strict, setting, readOnly) {
  const packs = engines.packs();
  const { entryDay, early } = entryDayOf(date, pack, { opening, strict, setting });
  date = entryDay;
  const fiscalYear = packs.fiscalYearOf(date, pack);
  const rows = await ensureYear(db, entity, fiscalYear, pack, readOnly);
  if (opening) {
    const openingPeriod = rows.find((item) => Number(item.period) === 0);
    if (openingPeriod && openingPeriod.status !== 'open') throw refuse('The opening balances of ' + fiscalYear + ' are locked.');
    return { date: isoDay(date), fy: fiscalYear, period: 0, moved: false };
  }
  const verdict = await periodVerdictFor(db, entity, { date, fiscalYear, pack, strict, readOnly, rows });
  return { date: verdict.date, fy: verdict.fiscal_year, period: verdict.period, moved: verdict.moved || early, lock_moved: !!verdict.moved }; /* AF-F-02: the LOCK moved it */
}
/** the day a posting is for: a typed date (strict) or an opening entry is judged as typed; any other is clamped to the ledger's first day (early = it was moved up to it) */
function entryDayOf(date, pack, { opening, strict, setting }) {
  const day = isoDay(date);
  if (!day || !engines.packs().fiscalYearOf(day, pack)) throw refuse('The entry has no date.');
  if (strict || opening) {
    typedDate(setting, pack, day, opening);
    return { entryDay: day, early: false };
  }
  return clampToStart(setting, pack, day);
}
/**
 * ⭐ ONE RULE (engines v1.20.0 period.postingDate): where an entry lands, or why not. This function only READS the months the shop
 * stores (this year's, and the next two for an automatic entry that has to move on) and WRITES the year it lands in.
 */
async function periodVerdictFor(db, entity, { date, fiscalYear, pack, strict, readOnly, rows }) {
  const askEngine = (groups) => engines.period().postingDate({ type: 'posting', date }, periodsOf(groups), { strict: !!strict, pack });
  let verdict = askEngine([rows]);
  if (!(verdict.ok && !verdict.moved)) {
    /* the month is locked: the next months may sit in the next years, whose rows are read now */
    verdict = askEngine([rows].concat(await yearsAhead(db, entity, fiscalYear, pack, readOnly)));
  }
  if (!verdict.ok) {
    if (strict) throw refuse(verdict.why, verdict.code);
    throw refuse('Every month from ' + isoDay(date) + ' on is locked — nothing can be posted until one is opened.');
  }
  if (verdict.fiscal_year !== fiscalYear) await ensureYear(db, entity, verdict.fiscal_year, pack, readOnly);
  return verdict;
}
/**
 * the months the shop stores → the shape the period engine reads: only the locked ones, `locked` (soft or hard). A year whose twelve months are all
 * hard-locked is a CLOSED year (POST /year/:fy/close writes exactly that) and reads `closed`, so a typed date in it is refused as YEAR_CLOSED.
 */
function periodsOf(groups) {
  const out = [];
  for (const rows of groups) {
    const months = (rows || []).filter((item) => Number(item.period) >= 1);
    const closed = months.length >= 12 && months.every((item) => item.status === 'hard_locked');
    for (const r of rows || []) {
      if (Number(r.period) < 1 || r.status === 'open') continue;
      out.push({ fiscal_year: r.fiscal_year, period: Number(r.period), status: closed ? 'closed' : 'locked' });
    }
  }
  return out;
}

/* ═══ the one writer ══════════════════════════════════════════════════════════════════════════════════════════ */

/** the shop's books are switched off (or its tables not made): said once in the log → { ok: false, off: true }; else null */
function offAnswer(entity, setting) {
  if (setting && setting.enabled) return null;
  if (!offSaid.has(String(entity))) {
    offSaid.add(String(entity));
    require('./logger').info('books.off', { entity_id: entity, why: setting ? 'switched off' : 'tables not created' });
  }
  return { ok: false, off: true };
}
/**
 * the entry already posted under this event's source_ref → the "duplicate" answer, or null. R12a: the lock first, then the read — a racer with another body meets the COMMITTED winner here
 * and the caller's onSeen (books-event-guard) refuses it.
 */
async function duplicateAnswer(handle, entity, entryEvent, opts) {
  await require('./books-event-guard').holdLine(handle, entity, entryEvent); if (!entryEvent.source_ref) return null; /* FIN-207: the source's lock and the bank line's, asked BEFORE the replay */
  const seen = await booksStore.entryBySource(handle, entity, entryEvent.source_ref);
  return seen ? require('./books-duplicate').replayOf(handle, seen, entryEvent, opts, isoDay(seen.posting_date)) : null; /* BA-F-01: says when the entry was since reversed · b947: a reversed bank line posts again */
}
/**
 * ⭐⭐⭐ postEntry(db, entity, event) → { ok, entry_id?, entry_no?, posting_date?, moved?, duplicate?, off? }
 *
 * A JOURNAL event is CBPosting's ({ type, ref, date, currency, … }) plus:
 *   source_ref       the idempotency key — a source posts once, ever (partial unique index)
 *   source_chit_id   the chit behind it          against_ref   a return / write-off / payment: the bill it settles
 *   due_date         a bill's own due date (else date + the party's credit days)
 *   doc_ref          the party-item document id (default: source_chit_id → source_ref → ref)
 *   counter          the counter's id, on every line          by   who
 *   source_chit_ids  the chits a SUMMARY entry covers (a walk-in day names its bills; one it does not name posts late)
 * PARTY-ITEM-ONLY events (no journal; still here, so nothing else writes party_item):
 *   { type: 'allocation', party, side, credit_ref, allocations: [{ against_ref, amount_minor }] }   — confirm (D1)
 *   { type: 'party_status', party, side, against_ref, status }                                       — dispute (C4)
 *   { type: 'cheque_received', party, side, payment_id, amount_minor, date, cheque }                — a status row (C3)
 *   { type: 'cheque_step', payment_id, to: deposited|cleared|bounced, date }                        — cleared posts, bounce reverses
 *   { type: 'reversal', reverses: entry_id, reason }                                                — the correction
 * Refused (thrown, code BOOKS_REFUSED / BOOKS_ENGINE): the engine refuses, a code has no ledger, no month is open. The
 * hooks queue a refused event and name it — a chit never fails on it.
 */
async function postEntry(db, entity, event, opts) {
  return onDb(db, entity, async (handle) => {
    const setting = await settingFor(handle, entity, opts);
    const offState = offAnswer(entity, setting);
    if (offState) return offState;
    const entryEvent = event || {};
    const already = await duplicateAnswer(handle, entity, entryEvent, opts);
    if (already) return already; await require('./books-event-guard').ownCheckBefore(handle, opts);
    /* ⭐ ACC-266 C3: the write runs in a savepoint so that LOSING a race on journal_entry_src_uq (the inline post and the reconciler, or two api
       instances, both passed the read above) leaves the transaction alive to read the winner's entry — it is the same source posting once, which is
       "duplicate", not an error to park and show the shopkeeper. The unique index is the guarantee; this only answers it in its own words. */
    const guarded = !!entryEvent.source_ref;
    if (guarded) await handle.query('SAVEPOINT books_post_src');
    let written;
    try {
      written = await require('./books-event-guard').claimed(handle, entity, entryEvent, await writeEvent(handle, entity, setting, entryEvent)); /* FIN-207: b971 */
      if (guarded) await handle.query('RELEASE SAVEPOINT books_post_src');
    } catch (failure) {
      return answerFailedWrite(handle, entity, entryEvent, guarded, failure);
    }
    await require('./books-event-guard').ownRecordAfter(handle, written, opts);
    return written;
  });
}
/** a write that failed inside its savepoint: roll back to it, then answer a lost source race as the winner's entry (duplicate: true); anything else is the engine's refusal */
async function answerFailedWrite(handle, entity, entryEvent, guarded, failure) {
  if (guarded) await handle.query('ROLLBACK TO SAVEPOINT books_post_src');
  const winner = guarded && isSourceRace(failure) ? await booksStore.entryBySource(handle, entity, entryEvent.source_ref) : null;
  if (winner) return { ok: true, duplicate: true, entry_id: winner.entry_id, entry_no: winner.entry_no, posting_date: isoDay(winner.posting_date) };
  throw engineRefusal(failure);
}
/** the one dispatch of an event to its writer */
function writeEvent(handle, entity, setting, entryEvent) {
  if (entryEvent.type === 'allocation') return writeAllocation(handle, entity, setting, entryEvent);
  if (entryEvent.type === 'party_status') return writeStatus(handle, entity, setting, entryEvent);
  if (entryEvent.type === 'cheque_received') return writeChequeReceived(handle, entity, entryEvent);
  if (entryEvent.type === 'cheque_step') return writeChequeStep(handle, entity, setting, entryEvent);
  if (entryEvent.type === 'reversal') return writeReversal(handle, entity, setting, entryEvent, true);
  return writeJournal(handle, entity, setting, entryEvent, true);
}
/** a unique-violation on the ledger's one-source-one-entry index (journal_entry_src_uq) — another poster of the same source won */
function isSourceRace(e) {
  return !!e && e.code === '23505' && /journal_entry_src_uq/.test(String(e.constraint || e.message || ''));
}

/** the chart, twice indexed */
async function chartOf(handle, entity) {
  const chart = await booksStore.accounts(handle, entity);
  const byRole = new Map(),
    byCode = new Map(),
    byId = new Map();
  chart.forEach((item) => {
    if (item.role) byRole.set(item.role, item);
    byCode.set(String(item.code), item);
    byId.set(String(item.account_id), item);
  });
  return { chart, byRole, byCode, byId };
}

/**
 * ⭐ VOUCHER SERIES BY TYPE (engines v1.16.0; DECISIONS "Voucher numbering follows the standard", Athi 2026-10-02): an event takes the series of its
 * voucher type (SV · PV · RV · PY · CV · CN · DN · JV); an entry a PERSON made (the owner's door: manual entry, reversal, write-off) takes the single
 * series MJ and keeps its voucher type beside it. Issued JV/ numbers are never renumbered. The type is the engine's voucherTypeOf, never a table here.
 */
const JOURNAL_VOUCHER = { type: 'Journal', series: 'JV', manual: false };
/** the voucher (type and series) an event takes; an entry a person made (manual) takes the single MJ series. CTRY-94: it reads the SHOP'S pack, handed in — the engine no longer defaults to India */
function voucherOf(entryEvent, manual, pack) {
  const voucher = engines.posting().voucherTypeOf(entryEvent, { manual: !!manual, pack });
  return voucher || (manual ? { type: 'Journal', series: engines.packs().MANUAL_SERIES, manual: true } : JOURNAL_VOUCHER);
}
/**
 * the voucher type of a STORED entry. journal_entry has no voucher_type column until b279 is run (DRAFT), so it is derived: the column when present,
 * else the series prefix (SV → Sales …), else — an MJ entry — the type of its event (a manual entry is a Journal, a typed write-off a Journal).
 */
function voucherTypeOfEntry(row, pack) {
  const storedEntry = row || {},
    seriesByType = engines.packs().VOUCHER_SERIES;
  if (storedEntry.voucher_type) return storedEntry.voucher_type;
  const prefix = String(storedEntry.series || String(storedEntry.entry_no || '').split('/')[0] || 'JV');
  const typeName = Object.keys(seriesByType).find((item) => seriesByType[item] === prefix);
  if (typeName) return typeName;
  /* CTRY-94: the stored entry names no country — the caller hands the shop's pack; without one a manual entry is a Journal, as its comment above says */
  const voucher = pack ? engines.posting().voucherTypeOf({ type: storedEntry.event_type }, { manual: true, pack }) : null;
  return voucher ? voucher.type : 'Journal';
}
/**
 * ⭐ DEADLOCK GUARD: take several series counters for one transaction in ALPHABETICAL series order (one fiscal year), never in the order asked.
 * Two transactions that each need SV and PV would otherwise lock them SV→PV and PV→SV and wait on each other. Today an entry needs ONE counter
 * (and no path writes two entries in one transaction); this is the only door to counters, so a path that ever does inherits the order. → { SERIES: n }
 */
async function nextNosInOrder(handle, entity, seriesList, fiscalYear) {
  const out = {};
  for (const setting of Array.from(new Set(seriesList.map(String))).sort()) out[setting] = await booksStore.nextNo(handle, entity, setting, fiscalYear);
  return out;
}
/** lines → header, lines, the balance rows of every line (both grains), in this transaction */
async function writeLines(handle, entity, head, lines, fiscalYear, period, voucher) {
  const activeVoucher = voucher || JOURNAL_VOUCHER;
  /* ONE counter per entry, taken inside this transaction. Were an entry ever to need two, nextNosInOrder takes them in alphabetical order (no cross-wait). */
  const no = (await nextNosInOrder(handle, entity, [activeVoucher.series], fiscalYear))[activeVoucher.series];
  const entry_no = engines.packs().voucherNo(activeVoucher.series, fiscalYear, no);
  const row = await booksStore.insertEntry(handle, entity, Object.assign({}, head, { entry_no, series: activeVoucher.series, voucher_type: activeVoucher.type, fiscal_year: fiscalYear, period }));
  await booksStore.insertLines(handle, entity, row.entry_id, lines);
  await booksStore.addBalances(handle, entity, balanceRows(lines, fiscalYear, period));
  return { entry_id: row.entry_id, entry_no, voucher: { type: activeVoucher.type, series: activeVoucher.series, manual: !!activeVoucher.manual } };
}

/**
 * ⭐ A LEDGER ADDED ON FIRST USE (M158): a posting that needs a ledger the shop's chart lacks (a chart seeded before the template grew, or a used-only
 * ledger) takes it from the country pack's template — the row chartRows would have seeded — never a refusal. Read-only (a preview) answers the
 * ledger without writing it. Null only when the template itself has no such ledger.
 */
async function ledgerOnFirstUse(handle, entity, setting, chartIndex, line, readOnly) {
  const row = engines.chartRows(require('./books-pack-clear').clear(packOf(setting), chartIndex.chart)).find(
    (item) => !item.is_group && ((line.code && String(item.code) === String(line.code)) || (!line.code && line.account && item.role === line.account))
  );
  if (!row) return null;
  const id = readOnly ? null : await insertFirstUseLedger(handle, entity, { setting, chartIndex, row, line });
  const account = { account_id: id, code: row.code, name: row.name, role: row.role, is_group: false, nature: row.nature };
  chartIndex.byCode.set(String(account.code), account);
  if (account.role) chartIndex.byRole.set(account.role, account);
  return account;
}
/** writes the template ledger a posting needed (under its pack group), and logs it → its new account id */
async function insertFirstUseLedger(handle, entity, { setting, chartIndex, row, line }) {
  const parent = row.parent ? chartIndex.chart.find((item) => item.is_group && item.code === groupCodeOfKey(packOf(setting), row.parent)) : null;
  await require('./books-moved-role').free(handle, entity, packOf(setting)); /* F-66: a pack-retired ledger hands its role to the new code first */
  const id = await booksStore.insertAccount(handle, entity, {
    code: row.code,
    name: row.name,
    parent_id: parent ? parent.account_id : null,
    is_group: false,
    nature: row.nature,
    role: row.role,
    pack_code: (setting && setting.country) || null,
    pack_version: (setting && setting.pack_version) || null,
    tally_group: row.tally_group,
    sch3_line: row.sch3_line,
    saft_grouping: row.saft_grouping,
    by: line.by || null
  });
  await booksStore.logChange(handle, entity, { by: line.by || null, table_name: 'ledger_account', row_id: id, field: 'created', new: row.code + ' ' + row.name + ' (first use)' });
  return id;
}
/** the ledger code of a pack group, found by its key; null when the pack has no such group */
const groupCodeOfKey = (pack, key) => {
  const group = (pack.groups || []).find((x) => x.code === key);
  return group ? engines.groupCode(group) : null;
};

/**
 * ⭐⭐⭐ composeEntry — THE ONE COMPOSITION of a journal event into its lines (the "＋ Entry" preview and the writer call THIS, never a copy):
 * the chart, the date it posts on (a locked month refuses a typed date), CBPosting.post's lines mapped onto the shop's ledgers, and the voucher.
 * It writes nothing and takes no counter: with { readOnly: true } even a financial year not yet started is read, not created.
 * → { C, pack, docDate, when, posted, lines, voucher }
 */
async function composeEntry(handle, entity, setting, entryEvent, opt) {
  const readOnly = !!(opt && opt.readOnly);
  await mustBeShopParties(handle, entity, entryEvent); await require('./books-rcm-note').settle(handle, entity, setting, entryEvent); /* ACC-628 */
  const chartIndex = await chartOf(handle, entity);
  const pack = engines.packWith(packOf(setting), await require('./books-account-rename').marked(handle, entity, packOf(setting), chartIndex.chart));
  const docDate = isoDay(entryEvent.date);
  /* AV-F-03: a COMPARISON (opt.ignoreLock, a replay meeting its first entry) needs the journal, not where it would land: a locked month's refusal is not
     the answer to "is this the same entry", so the lines are composed on the entry's own day, read-only, and never posted. */
  const placed = () => postingDateFor(handle, entity, docDate, pack, entryEvent.type === 'opening', !!entryEvent.strict_date, setting, readOnly);
  const when = opt && opt.ignoreLock && docDate ? await placed().catch((error) => { if (!(error && error.refused)) throw error; return { date: docDate, fy: null, period: null, moved: false }; }) : await placed();
  /* FX1: an event in another currency posts at the rate of its day (lib/fx-rates, b391) — a payment in one settles at what the books carry (fx_settlement) */
  const fxPosting = await fxRates().forEvent(handle, entity, entryEvent, pack.currency, docDate, chartIndex);
  const posted = engines.posting().post(Object.assign({}, fxPosting ? fxPosting.ev : entryEvent, { date: when.date }), { pack, functional: pack.currency });
  if (!posted || !posted.ok) throw refuse(posted && posted.why ? posted.why : 'The posting rules refused the entry.');
  /* W15-85a · AC-F-02 · W-F-02: a line moved out of a locked month says so in the same breath, never silently: ONE wording (lib/books-lock-note), every door */
  require('./books-lock-note').applyToPosted(posted, entryEvent, when, docDate);
  const lines = await composeLines(handle, entity, setting, chartIndex, posted, fxPosting, entryEvent, readOnly);
  return {
    C: chartIndex,
    pack,
    docDate,
    when,
    posted,
    lines,
    voucher: voucherOf(entryEvent, entryEvent.owner === true, pack),
    fx: fxFiguresOf(fxPosting, posted, lines)
  }; /* owner: true = the owner-made door (manual entry, typed write-off) → MJ */
}
/** the ledger one posted line lands on: its code in the chart, else the role's holder, else opened on first use; a group or a missing ledger is refused in words */
async function accountOfLine(handle, entity, setting, chartIndex, l, readOnly) {
  const account = (l.code ? chartIndex.byCode.get(String(l.code)) : null) || require('./books-moved-role').holderOf(packOf(setting), chartIndex, l) || (await ledgerOnFirstUse(handle, entity, setting, chartIndex, l, readOnly));
  if (!account) throw refuse('The shop\'s chart has no ledger for "' + (l.account || '') + '"' + (l.code ? ' (' + l.code + ')' : '') + '.');
  if (account.is_group) throw refuse('"' + account.name + '" is a group — an entry posts to a ledger under it.');
  return account;
}
/** the rate an entry in another currency was posted at, with its settlement figures; null for an entry in the shop's own currency */
const fxFiguresOf = (fxPosting, posted, lines) =>
  fxPosting ? Object.assign({ rate: fxPosting.stamp.rate, source: fxPosting.stamp.source, date: fxPosting.stamp.date, book_rate: fxPosting.book ? fxPosting.book.rate : null }, fxPayment().settlementFigures(fxPosting, posted, lines)) : null;
/** CBPosting's lines mapped onto the shop's ledgers (a missing ledger is added on first use; a group is refused), each stamped with its foreign-currency fields */
async function composeLines(handle, entity, setting, chartIndex, posted, fxPosting, entryEvent, readOnly) {
  const lines = [];
  for (const [i, l] of posted.lines.entries()) {
    const account = await accountOfLine(handle, entity, setting, chartIndex, l, readOnly);
    lines.push({
      line_no: i + 1,
      account_id: account.account_id,
      code: String(account.code),
      role: account.role,
      party_id: l.party || null,
      dr_minor: l.dr_minor,
      cr_minor: l.cr_minor,
      currency: l.currency,
      amount_txn_minor: l.amount_txn_minor,
      fx_rate: l.fx_rate,
      counter_id: entryEvent.counter || null,
      tax_rate: require('./books-line-rate').rateOf(l, entryEvent), /* IN-new-5: a bank income's income line carries the rate the door asked for */
      offer_id: l.offer || null /* MK-C: the trace tag the engine put on a sales line */, note: require('./books-line-note').ofEvent(entryEvent, i)
    });
    fxRates().stampLine(Object.assign(lines[lines.length - 1], { txn_currency: l.txn_currency || l.currency }), posted, fxPosting, entryEvent.fx_stamps);
  }
  return lines;
}
/** the entry an event WOULD post — composeEntry, read-only — or { ok: false, off: true } while the ledger is off. A refusal is thrown, as postEntry throws it. */
async function previewEntry(db, entity, event, opts) {
  return onDb(db, entity, async (handle) => {
    const setting = await settingFor(handle, entity, opts);
    if (!setting || !setting.enabled) return { ok: false, off: true };
    const entryEvent = event || {};
    const seen = entryEvent.source_ref ? await booksStore.entryBySource(handle, entity, entryEvent.source_ref) : null;
    try {
      const composed = await composeEntry(handle, entity, setting, entryEvent, { readOnly: true, ignoreLock: !!(opts && opts.ignoreLock) });
      const held = !!seen && !(await require('./books-source-gen').released(seen, entryEvent.source_ref)); /* a reversed bank line no longer holds its reference: the preview says what Save will do */
      return Object.assign({ ok: true, duplicate: held ? { entry_id: seen.entry_id, entry_no: seen.entry_no } : null }, composed);
    } catch (failure) {
      throw engineRefusal(failure);
    }
  });
}

/** write a journal entry: compose it, decide the party documents, write the lines + balances, then the party items */
async function writeJournal(handle, entity, setting, entryEvent, withItems) {
  const { docDate, when, posted, lines, voucher, fx: foreign } = await composeEntry(handle, entity, setting, entryEvent);
  /* ⚠️ the party documents are decided (and a bill named for two parties refused) BEFORE the first row is written */
  const plan = withItems ? await planItems(handle, entity, entryEvent, lines, docDate) : null;
  if (entryEvent.type === 'write_off') await refuseWriteOffAboveDue(handle, entity, lines, posted.currency); /* FIN-78: before the first row, inside this transaction */
  const out = await writeLines(handle, entity, journalHead(entryEvent, posted, docDate, when), lines, when.fy, when.period, voucher);
  await require('./pay-run-staff').store(handle, entity, out.entry_id, entryEvent, posted.currency); /* PPL-52: the people of a pay run, same transaction */
  await require('./payee-memo').store(handle, entity, out.entry_id, entryEvent); /* FIN-128: the payee of a bank line booked straight to an account, same transaction, no money */
  await require('./place-of-supply-tag').store(handle, entity, out.entry_id, entryEvent); /* L1-INV-POS: the place of supply the entry was posted under (assumed or not), same transaction */
  const { rows: items, note } = await writeItems(handle, entity, entryEvent, { plan, entryId: out.entry_id, docDate, withItems });
  return writtenAnswer({ out, when, docDate, lines, items, note: [entryEvent.said, note, plan && plan.said].filter(Boolean).join(' ') || null, foreign });
}
/** the party items of a written entry (none when the event makes none) → { rows, note }; written in the entry's own transaction */
async function writeItems(handle, entity, entryEvent, { plan, entryId, docDate, withItems }) {
  if (!withItems) return { rows: [], note: null };
  const made = await itemsFor(handle, entity, entryEvent, plan, entryId, docDate);
  await putItems(handle, entity, made.rows);
  return { rows: made.rows, note: made.note };
}
/** the answer of a written journal entry: its number and date, the counts of lines and party items, and the foreign-currency settlement when one was carried */
function writtenAnswer({ out, when, docDate, lines, items, note, foreign }) {
  const settlement = foreign && foreign.carried_minor != null ? { fx_settlement: { carried_minor: foreign.carried_minor, bank_minor: foreign.bank_minor, gain_minor: foreign.gain_minor, rate: foreign.rate, fn: foreign.fn } } : {};
  return { ok: true, entry_id: out.entry_id, entry_no: out.entry_no, posting_date: when.date, doc_date: docDate, moved: when.moved, lines: lines.length, items: items.length, note, ...settlement };
}
/**
 * ⭐ FIN-78 · a write-off never takes a due below zero. The party's carried balance (CBReceivables.outstanding by_party: bills less what was
 * paid, allowed and written off — the figure /dues shows) is read UNDER THE PARTY'S LOCK, in the transaction that is about to write, so two
 * write-offs at once judge one after the other (the second reads the first as written off). Nothing is recomputed: the carried balance is
 * compared with the amount. Refused as 409 BOOKS_CONFLICT before any row, in one sentence naming what is still owed and the currency; a book
 * held in another currency refuses too (money is a value type). The same client_ref never gets here — postEntry answers it as a replay first.
 */
async function refuseWriteOffAboveDue(handle, entity, lines, currency) {
  const credit = lines.find((line) => line.role === 'debtors' && line.cr_minor > 0);
  if (!credit) return;
  const items = await lockedItems(handle, entity, credit.party_id, credit.account_id);
  const carried = items.length ? engines.receivables().outstanding(items) : { currency: null, by_party: Object.create(null) };
  if (carried.currency && carried.currency !== currency) throw conflict("That customer's books are in " + carried.currency + ', not ' + currency + ' - a write-off must be in the same currency.');
  const owed = Math.max(0, Number(carried.by_party[credit.party_id]) || 0);
  if (moneyOps.signMinor(moneyOps.diffMinor(credit.cr_minor, owed, currency)) > 0) throw conflict('Only ' + named(owed, currency) + ' is still owed, so ' + named(credit.cr_minor, currency) + ' cannot be written off.');
}
/** an amount in the shop's money words with its currency named once: symbol OR code, never both (A$5.00 · AED 5.00 · $5.00 USD) - lib/money-words.moneyNamed is the one rule */
const named = (minor, currency) => require('./money-words').moneyNamed(minor, currency);
/** a refusal the owner can fix in words, answered 409 BOOKS_CONFLICT (the books refuse the write as it stands) */
const conflict = (words) => Object.assign(new Error(words), { code: 'BOOKS_CONFLICT', status: 409 });

/**
 * the party items a journal entry makes, one document per debtors / creditors line that names a party (CBReceivables):
 *   + on the party's side (a sale, a purchase, credit given, an opening bill) → itemsOfBill: +amount against itself, due date
 *   − (a payment, a return, a write-off)                                       → itemsOfPayment: −amount against itself …
 *     … and, when the event names the bill it settles, confirmItems() moves it onto that bill at once (a return against its
 *     own bill). A refusal there (the bill disputed, or already settled) leaves it on account — said in `note`, not failed.
 */
async function planItems(handle, entity, entryEvent, lines, date) {
  const base = billDays.baseRefOf(entryEvent);
  const plan = lines.map((line) => planLineOf(entryEvent, line)).filter(Boolean);
  const several = new Set(plan.map((item) => String(item.l.party_id))).size > 1;
  for (const p of plan) if (!p.named && several) p.own_doc = true;
  const docOf = (planned) => planned.named || (base == null ? null : base + (planned.own_doc ? ':' + planned.l.party_id : ''));
  refuseSharedBills(plan);
  await giveHeldDocsTheirOwn(handle, entity, plan, docOf);
  const said = await require('./books-bill-twins').place(handle, entity, entryEvent, plan, { docOf, date }); /* a supplier's number used twice stays two bills (p.twin) */
  return { base, rows: plan, said };
}
/** one debtors / creditors line that names a party → its plan row { l, signed, own, named, own_doc }; null for any other line or one that moves nothing */
function planLineOf(entryEvent, l) {
  if (!l.party_id || (l.role !== 'debtors' && l.role !== 'creditors')) return null;
  const [plus, minus] = l.role === 'debtors' ? [l.dr_minor, l.cr_minor] : [l.cr_minor, l.dr_minor];
  const signed = moneyOps.diffMinor(plus, minus, l.currency);
  if (!signed) return null;
  const ownBill = billDays.ownBillOf(entryEvent, l);
  return { l, signed, own: ownBill, named: billDays.namedBillOf(entryEvent, ownBill, signed), own_doc: false };
}
/** the refusal, in words, for a bill reference one person named for two parties */
const twoPartiesRefusal = (ref) => refuse('Bill ' + ref + ' is given for two parties — a bill reference belongs to one party. Give each its own.');
/**
 * ⚠️⚠️ A DOCUMENT BELONGS TO ONE PARTY (critic M2, 2026-09-30). CBReceivables.outstanding() refuses a document stamped
 * with two parties, and Dues reads the whole control account — so ONE such row broke Dues, every balance and every
 * proposal for the whole shop, and the rows are insert-only: it could not be repaired. So, before anything is a row:
 *   · an entry that names several parties gives each its OWN default document (<id>:<party>);
 *   · a default id another party already holds on that account (two entries typed with one reference) gets the same;
 *   · a bill reference a PERSON named for two parties is refused in words — a bill is one party's (this function).
 */
function refuseSharedBills(plan) {
  const holder = new Map(); /* account|doc → the party this entry gives it to */
  for (const p of plan) {
    if (!p.named) continue;
    const docKey = p.l.account_id + '|' + p.named,
      heldBy = holder.get(docKey);
    if (heldBy !== undefined && heldBy !== String(p.l.party_id)) throw twoPartiesRefusal(p.named);
    holder.set(docKey, String(p.l.party_id));
  }
}
/** the second rule: a default id another party already holds on the account gives this line its OWN document (a NAMED bill held by another party is refused) */
async function giveHeldDocsTheirOwn(handle, entity, plan, docOf) {
  for (const account_id of new Set(plan.map((item) => item.l.account_id))) {
    const mine = plan.filter((item) => item.l.account_id === account_id);
    const docs = Array.from(new Set(mine.map(docOf).filter(Boolean)));
    const held = docs.length ? await booksStore.itemOwners(handle, entity, account_id, docs) : [];
    for (const p of mine) {
      if (!held.some((x) => String(x.ref) === docOf(p) && String(x.party_id) !== String(p.l.party_id))) continue;
      if (p.named) throw twoPartiesRefusal(p.named);
      p.own_doc = true;
    }
  }
}
/** the event's one-line word on its own documents (R106: "₹250 short against their ₹2,940" rides the bill's party_item.note, which Payables lists) */
const noteOf = (event) => (event.note ? String(event.note).slice(0, 300) : null);
/** the party items of a written entry: for each planned document line, a bill (itemsOfBill) or a payment (itemsOfPayment, set against its bill at once when it names one) */
async function itemsFor(handle, entity, entryEvent, plan, entry_id, docDate) {
  const receivables = engines.receivables(),
    rows = [],
    notes = [];
  const base = plan.base == null ? String(entry_id) : plan.base;
  for (const p of plan.rows) {
    const line = p.l,
      signed = p.signed,
      id = p.twin || p.named || base + (p.own_doc ? ':' + line.party_id : '');
    const side = sideOfRole(line.role);
    const extra = { entry_id, payment_id: entryEvent.payment_id || null, by: entryEvent.by, currency: line.currency, date: docDate, note: noteOf(entryEvent) };
    const documentLine = { receivables, line, signed, id, side, extra, docDate };
    if (signed > 0) rows.push(...(await billItemRows(handle, entity, entryEvent, p.own, documentLine)));
    else {
      const settled = await paymentItemRows(handle, entity, entryEvent, documentLine);
      rows.push(...settled.rows);
      if (settled.note) notes.push(settled.note);
    }
  }
  return { rows, note: notes.join(' ') || null };
}
/** a + line (a sale, a purchase, credit given, an opening bill) → the bill's party items, due on its own date, else the party's credit days */
async function billItemRows(handle, entity, entryEvent, ownBill, { receivables, line, signed, id, side, extra, docDate }) {
  const docId = id;
  const dueDate = require('./books-bill-days').ownDueDate(ownBill, entryEvent);
  const days = dueDate ? null : await require('./books-bill-days').creditDaysAtPosting(booksStore, handle, entity, line.party_id, side === 'payable' ? 'supplier' : 'customer');
  return receivables
    .itemsOfBill(
      {
        id: docId,
        party: line.party_id,
        side,
        kind: BILL_KIND[entryEvent.type] || 'debit_note',
        date: (ownBill && ownBill.bill_date) || docDate,
        due: dueDate || undefined,
        amount_minor: signed,
        currency: line.currency
      },
      { credit_days: days != null ? Number(days) : 0 }
    )
    .map((billRow) => engines.itemRow(billRow, line.account_id, extra));
}
/** a credit that names another document to settle (a payment is allocated by its own door, never here) */
const namesOtherDocument = (entryEvent, id) => !!entryEvent.against_ref && String(entryEvent.against_ref) !== id && entryEvent.type !== 'payment_received' && entryEvent.type !== 'payment_made';
/** the kind a − line is filed under; CON-203: a moved-in payment journal (type manual, credit_kind payment) is a PAYMENT to the cash-basis return */
const creditKindOf = (entryEvent) => (entryEvent.type === 'manual' && entryEvent.credit_kind === 'payment' ? 'payment' : CREDIT_KIND[entryEvent.type]) || 'credit_note';
/** a − line (a payment, a return, a write-off) → its party items and, when the event names the bill it settles, that bill's confirmation (or the note saying it was left on account) */
async function paymentItemRows(handle, entity, entryEvent, { receivables, line, signed, id, extra, docDate }) {
  const made = receivables.itemsOfPayment({
    id,
    party: line.party_id,
    side: sideOfRole(line.role),
    kind: creditKindOf(entryEvent),
    date: docDate,
    amount_minor: -signed,
    currency: line.currency
  });
  const rows = made.map((item) => engines.itemRow(item, line.account_id, extra));
  if (!namesOtherDocument(entryEvent, id)) return { rows, note: null };
  return { rows, note: await settleOnNamedBill(handle, entity, entryEvent, { receivables, line, signed, id, extra, docDate, made, rows }) };
}
/** a − line that names another bill: set against it (confirmItems, its rows pushed on `rows`), or left on account → the note saying so (null when it was set) */
async function settleOnNamedBill(handle, entity, entryEvent, { receivables, line, signed, id, extra, docDate, made, rows }) {
  const have = (await lockedItems(handle, entity, line.party_id, line.account_id)).concat(made); /* C3: judged under the party's lock */
  const open = require('./books-debit-check').openOf(have, String(entryEvent.against_ref), receivables); /* unpaid3: a note above what the bill owes is set against the open part; the excess stays on the account as supplier credit */
  const applied = open === null ? -signed : Math.min(-signed, Math.max(0, open));
  if (applied === 0 && entryEvent.type === 'purchase_return') await require('./books-refund-link').keep(booksStore, handle, entity, { table: 'purchase_return', row_id: id, against: entryEvent.against_ref }); /* nothing is open on the bill it names (paid in full): the note lands on account, so the bill is kept beside it (books-refund-link: the ONE writer and reader) */
  const confirmation = applied > 0 ? receivables.confirmItems(have, [{ credit: id, debit: String(entryEvent.against_ref), amount: fromMinor(applied, line.currency) }], docDate) : { ok: true, rows: [] };
  if (confirmation.ok) {
    confirmation.rows.forEach((item) => rows.push(engines.itemRow(item, line.account_id, extra)));
    return null;
  }
  const shown = await require('./books-bill-ref').shownBill(handle, entity, have, String(entryEvent.against_ref));
  const reason = confirmation.why || 'refused';
  /* MONEY-01 A9: judged under the party's lock, so two notes at once cannot both pass the earlier read */
  if (entryEvent.owner === true && entryEvent.type === 'purchase_return') throw Object.assign(refuse('This debit note cannot be set against ' + shown + ': ' + reason + ' Nothing was posted.'), { code: 'DEBIT_NOTE_TOO_BIG' });
  return 'Left on account, not set against ' + shown + ': ' + reason;
}

/** a party's control account (debtors for a customer / receivable, creditors for a supplier / payable) */
async function controlOf(handle, entity, side) {
  const role = roleOfSide(side);
  const account = (await booksStore.accounts(handle, entity)).find((x) => x.role === role);
  if (!account) throw refuse("The shop's chart has no " + role + ' ledger.');
  return account;
}
/**
 * ⭐ C3 (PAY-FIX): the party's rows READ UNDER THE LOCK — every writer that judges a read before it writes (confirmItems,
 * itemsOfCheque, reverseItems) comes here, so two payments recorded at once settle a bill ONCE: the second waits for the
 * first to commit and then reads the bill as settled. S.lockParty = pg_advisory_xact_lock(hashtext(entity|party|account)).
 */
async function lockedItems(handle, entity, party, account_id) {
  await booksStore.lockParty(handle, entity, party, account_id);
  return partyItems(handle, entity, party, account_id);
}

/* ── M26 · the one proposal, the duplicate rule, the bills settled with the payment, the outcome in words ───────── */
/** the minor units the suggestion applies to each bill: { bill ref → minor } */
function appliedMinor(suggestion, currency) {
  const apply = Object.create(null);
  (suggestion.allocations || []).forEach((item) => {
    apply[item.debit] = (apply[item.debit] || 0) + moneyOps.majorToMinor(item.amount, currency);
  });
  return apply;
}
/** what CBReceivables suggests for this payment: nothing open (all on account), a named credit's own proposal, or a stand-in credit of the amount, each against the bills in `given.order` */
function suggestionFor(receivables, items, question, given) {
  if (!items.length) return { ok: true, allocations: [], on_account: given.amount, skipped: [] };
  if (question.credit_ref) return receivables.proposeItems(items, question.credit_ref, given.order);
  const split = receivables.fromItems(items);
  const stand = { id: 'preview', kind: 'payment', party: String(question.party), date: CLOCK.today(), amount: given.amount, currency: given.currency };
  return receivables.propose(split.debits, stand, { credits: split.credits, allocations: split.allocations, against: given.order.against });
}
/** one row of the proposal: the open bill, its number (null when nothing names it), what a payment may still settle, the net due Remind asks for, and what this payment applies */
const proposalRow = (item, number, netted, apply) => ({
  against_ref: item.ref,
  bill_no: number,
  due_date: item.due_date || null,
  open_minor: item.outstanding_minor,
  due_minor: netted[item.ref] ? netted[item.ref].outstanding_minor : item.outstanding_minor,
  apply_minor: item.disputed ? 0 : apply[item.ref] || 0,
  disputed: !!item.disputed
});
/**
 * ⭐⭐ proposeFor(h, entity, question) — THE ONE PROPOSAL (M26, SPEC-payments §4.1): which open bills a payment settles, oldest due
 * first, and what stays on account. Preview (a payment not yet recorded), the one-call record (allocate: 'oldest_first') and
 * POST /payments/:id/propose all come here — the suggestion itself is CBReceivables.propose; nothing here is a second rule.
 *   question: { party, direction: in|out, amount_minor, currency, credit_ref? } — credit_ref ('pay:<id>') once the payment is among the
 *      party's rows; without it a stand-in credit of amount_minor is proposed against the same bills.
 * → { currency, account_id, items, outstanding, open_minor (every open bill, disputed included), payable_minor + held (books-pay-held: the bills NOT held — W1/W2 read it — and the held part, named),
 *     proposal: [{ against_ref, bill_no, due_date, open_minor, due_minor (net of the party's receipts on account — Remind's figure), apply_minor, disputed }],
 *     apply_minor, on_account_minor, skipped: [{ against_ref, why }], why }
 */
async function proposeFor(handle, entity, question) {
  const acct = await controlOf(handle, entity, await paySide(handle, entity, question.party, question.direction, { side: question.side, payment_id: String(question.credit_ref || '').replace(/^pay:/, '') || undefined }));
  const items = await partyItems(handle, entity, question.party, acct.account_id);
  const currency = stated(question.currency, items[0] && items[0].currency);
  const receivables = engines.receivables(),
    amount_minor = Math.round(Number(question.amount_minor) || 0);
  const outstanding = items.length ? receivables.outstanding(items) : { by_ref: Object.create(null), by_party: Object.create(null) };
  const openBills = Object.keys(outstanding.by_ref)
    .map((item) => outstanding.by_ref[item])
    .filter((item) => item.kind === 'bill' && item.outstanding_minor > 0);
  const billNumbers = await booksStore.billNos(handle, entity, openBills.map((item) => item.ref));
  /* ⭐ AC-F-09 (walk AC): oldest first means due date, then bill date, then the bill's NUMBER on the paper — never the chit id, which is arbitrary.
     The engine pours in the order of `against`, so the same order is handed to it (one allocator, one order). */
  const bills = openBills.sort(require('./books-bill-order').oldestFirst(billNumbers));
  const order = { against: bills.filter((item) => !item.disputed).map((item) => item.ref) };
  const suggestion = suggestionFor(receivables, items, question, { order, amount: fromMinor(amount_minor, currency), currency });
  const apply = appliedMinor(suggestion, currency);
  /* ⭐ due_minor — THE ONE DUE FIGURE (R73): the bill net of the party's receipts on account too (books-engines.netOpen), what Remind asks for;
     open_minor stays the amount a payment may still be allocated to (the Pay unit's figure) */
  const netted = items.length ? engines.netOpen(items).by_ref : Object.create(null);
  const shown = await require('./books-bill-ref').shownRefs(handle, entity, [], bills.map((item) => item.ref), billNumbers); /* FIN-173: a typed or keyed bill has no chit; the ONE reader names it (no entry read here) */
  const proposal = bills.map((item) => proposalRow(item, billNumbers[item.ref] || shown[String(item.ref)] || null, netted, apply));
  return {
    currency: currency,
    bills_currency: moneyOps.sharedCurrency(items.filter((item) => bills.some((bill) => bill.ref === item.ref))), /* the open bills' OWN currency (CUR-1 D0), null when none or mixed */
    account_id: acct.account_id,
    items,
    outstanding: outstanding,
    open_minor: moneyOps.sumMinor(bills, currency, (item) => item.outstanding_minor),
    proposal, ...require('./books-pay-held').partOf(proposal, currency, question.direction),
    apply_minor: moneyOps.sumMinor(proposal, currency, (item) => item.apply_minor),
    on_account_minor: moneyOps.majorToMinor(suggestion.on_account, currency),
    skipped: (suggestion.skipped || []).map((item) => ({ against_ref: item.debit, why: item.why })),
    why: whyNoSuggestion(suggestion)
  };
}
/** the engine's own words when it could not suggest an allocation; null when it could */
const whyNoSuggestion = (suggestion) => (suggestion.ok === false ? suggestion.why || null : null);
/** the party's standing, in words (T59: never a minus) — + is "they owe you" on both sides, as /dues signs it */
function owesWords(balance_minor, currency) {
  if (!balance_minor) return 'settled';
  return balance_minor > 0 ? 'they owe you ' + money(balance_minor, currency) : 'you owe ' + money(-balance_minor, currency);
}
/** "₹3,720.12 settles 4 bills · ₹1,279.88 stays with Tally Test as an advance" — the line under the bills table */
function previewWords(prop, name, direction) {
  const settledCount = prop.proposal.filter((item) => item.apply_minor > 0).length,
    currency = prop.currency,
    parts = [];
  if (settledCount) parts.push(money(prop.apply_minor, currency) + ' settles ' + settledCount + (settledCount === 1 ? ' bill' : ' bills'));
  if (prop.on_account_minor > 0)
    parts.push(money(prop.on_account_minor, currency) + (direction === 'out' ? ' stays with ' + name + ' as an advance' : ' is kept as an advance from ' + name));
  if (!parts.length) parts.push(prop.why || 'Nothing to settle');
  return parts.join(' · ');
}
const DAY_MS = 86400000;
/** 'today' or 'yesterday' in the country's own day — the wording of the duplicate warnings */
const whenWords = (at, now, country) => {
  const dayOf = require('./books-hooks').dayOf;
  return dayOf(new Date(at), country) === dayOf(new Date(now), country) ? 'today' : 'yesterday';
};
/** W1 / W2 carry the amount OVER (over_minor, and over_words in the shop's own money words) so a screen names it in its confirm without composing (FIN-53) */
function overWarning(code, over_minor, currency, words) {
  return { code, over_minor, over_words: money(over_minor, currency), words };
}
/**
 * what "open" means to W1/W2 (critic on FIN-53, point 1): when the question names bills (allocations), the open of THOSE bills — a
 * Mark-paid on bill s asks against s, not against everything the party owes; otherwise the party's open; for the Pay sheet's own request (question.sheet) the open on the bills NOT held (payhold-1224: a held bill takes no payment, so money above the rest is asked about)
 */
function openFor(question, prop) {
  if (!Array.isArray(question.allocations) || !question.allocations.length) return question.sheet !== true || prop.payable_minor == null ? prop.open_minor : prop.payable_minor;
  const byRef = (prop.outstanding && prop.outstanding.by_ref) || {};
  const openMinors = question.allocations.map((item) => {
    const bill = byRef[String(item.against_ref)];
    return bill && bill.kind === 'bill' ? Math.max(0, Number(bill.outstanding_minor) || 0) : 0;
  });
  return moneyOps.sumMinor(openMinors, prop.currency);
}
/** W2 excess: the amount is more than what is open — the rest would stay as an advance (out) or be kept as one (in) */
function excessWarning(amount_minor, open_minor, currency, direction, partyName, held, kept) {
  const over = moneyOps.diffMinor(amount_minor, open_minor, currency);
  const rest = direction === 'out' ? ' would stay with ' + partyName + ' as an advance.' : ' would be kept as an advance from ' + partyName + '.';
  return overWarning('excess', over, currency, money(amount_minor, currency) + ' is more than ' + require('./books-pay-held').openWords(open_minor, currency, held) + (kept ? '.' : ' — ' + money(over, currency) + rest));
}
/**
 * ⭐⭐ duplicateWarnings(handle, entity, question, prop, name) — PAY D5 AS WRITTEN (SPEC-payments §2.4, default kept: W1–W4, a 24-hour window):
 *   W1 nothing_owed  no open bill on that side — only when bills are being settled (allocations, or allocate: 'oldest_first')
 *                    W2 excess       the amount is more than what is open (not when allocate: 'none' was chosen, unless a dispute holds a bill: then both ask, the dispute named)
 *   W3 same_again    the same party · direction · amount recorded in the last 24 h, not reversed — its entry_no is named
 *   W4 just_settled  a bill now at 0 was settled by a payment in the last 24 h — its entry_no is named
 * → [{ code, words, entry_no?, payment_id? }]. The words are the shop's (the web never composes them); the codes are stable.
 * `prop` is proposeFor's answer for the same question; `question.now` (ms) is the clock, for tests.
 */
async function duplicateWarnings(handle, entity, question, prop, name) {
  const now = question.now || CLOCK.nowMs(),
    since = new Date(now - DAY_MS).toISOString(),
    currency = prop.currency,
    dir = question.direction === 'in' ? 'in' : 'out';
  const displayName = name || 'this party',
    amount_minor = Math.round(Number(question.amount_minor) || 0);
  const open_minor = openFor(question, prop);
  const list = overpaymentWarnings(question, open_minor, { amount_minor, currency, dir, displayName, held: require('./books-pay-held').heldFor(question, prop) });
  /* W3: the same amount, same way, within the window — a cheque still held counts (it is the same money promised twice) */
  /* E7 (Fable walk 2026-11-17): a duplicate is the same party, amount AND the shop's day — a seeded or imported receipt written moments ago but
     dated 25 Aug is not "today": only payments whose own received_at is the shop's today are judged, by both W3 and W4 */
  const today = require('./books-hooks').dayOf(new Date(now), question.country),
    recent = (await booksStore.paymentsSince(handle, entity, question.party, dir, since)).filter((p) => isoDay(p.received_at) === today);
  list.push(...(await require('./books-bill-twins').payWarnings(handle, entity, question, prop))); /* a bill entered twice is said before it is paid */
  const again = await sameAgainWarning(handle, entity, question, { dir, amount_minor, currency, displayName, now, recent });
  if (again) list.push(again);
  /* ⭐ AC-F-10 (walk AC): paying exactly what is open now is a new payment, not the settled bill again — W4 compares with the OPEN amount, not the original */
  if (!(open_minor > 0 && moneyOps.diffMinor(amount_minor, open_minor, currency) === 0)) {
    list.push(...(await justSettledWarnings(handle, entity, question, prop, now, new Set(recent.map((p) => String(p.payment_id))))));
  }
  return list;
}
/** W1 nothing_owed / W2 excess: the warning when the payment is more than the party owes, or nothing is owed at all → a list of zero or one */
function overpaymentWarnings(question, open_minor, { amount_minor, currency, dir, displayName, held }) {
  /* W1 asks only when the payment means to settle bills (Athi, 2026-10-08: "W1 fires only when there is an allocation") */
  const asked = require('./books-pay-held').askedFor(question, held); /* payhold-1224: under a hold the Pay sheet's advance or cheque is asked too (question.sheet) */
  if (open_minor === 0) {
    return asked.nothing ? [overWarning('nothing_owed', amount_minor, currency, held ? require('./books-pay-held').nothingPayableWords(held, dir, displayName) : 'Nothing is owed ' + (dir === 'out' ? 'to ' : 'by ') + displayName + '.')] : [];
  }
  return asked.excess && moneyOps.diffMinor(amount_minor, open_minor, currency) > 0 ? [excessWarning(amount_minor, open_minor, currency, dir, displayName, held, asked.kept)] : [];
}
/** the code of the ledger the earlier money went to (the mode's own role first), or null when its entry is not there or names none */
async function settleCodeOf(handle, entity, postedEntry, dir, modeRole) {
  if (!postedEntry) return null;
  return ((await booksStore.entrySettleAccount(handle, entity, postedEntry.entry_id, dir, modeRole)) || {}).code || null;
}
/** the sentence of a same_again warning: what the earlier payment was, with whom, when, and the entry that holds it (or the held cheque) */
function sameAgainWords(earlier, postedEntry, { dir, currency, displayName, now, country }) {
  const way = dir === 'out' ? ' was paid to ' : ' was received from ';
  const where = postedEntry ? postedEntry.entry_no : 'cheque ' + (earlier.cheque_no || 'held');
  return 'The same ' + money(earlier.amount_minor, currency) + way + displayName + ' ' + whenWords(earlier.created_at, now, country) + ' (' + where + ').';
}
/** W3 same_again: the first payment of the same party, direction and amount inside the window that was not reversed (a held cheque counts) → one warning, or null */
async function sameAgainWarning(handle, entity, question, { dir, amount_minor, currency, displayName, now, recent }) {
  const modes = packOf(await settingOf(handle, entity)).chart.paymentModes || {}; /* the pack's own mode → ledger role */
  for (const earlier of recent) {
    if (moneyOps.diffMinor(earlier.amount_minor, amount_minor, currency) !== 0) continue;
    const modeRole = modes[earlier.mode] || null;
    const postedEntry = await booksStore.entryBySource(handle, entity, 'pay:' + earlier.payment_id);
    if (postedEntry && (await booksStore.entryBySource(handle, entity, 'reverse:' + postedEntry.entry_id))) continue;
    return {
      code: 'same_again',
      entry_no: postedEntry ? postedEntry.entry_no : null,
      payment_id: earlier.payment_id,
      account_code: await settleCodeOf(handle, entity, postedEntry, dir, modeRole),
      mode: earlier.mode || null, /* how the earlier receipt was recorded (bank · cash · cheque · card): read only, so a page never calls a cash receipt "already in the bank" */
      words: sameAgainWords(earlier, postedEntry, { dir, currency, displayName, now, country: question.country })
    };
  }
  return null;
}
/** does this item settle a bill (the − half of an allocation, against a bill now at 0) inside the window? */
function settlesBillRecently(item, prop, now) {
  if (item.ref_kind !== 'allocation' || !item.payment_id || item.against_ref === item.ref || !item.created_at) return false;
  const bill = prop.outstanding.by_ref[item.against_ref];
  return !!bill && bill.kind === 'bill' && bill.outstanding_minor === 0 && new Date(item.created_at).getTime() >= now - DAY_MS;
}
/** W4 just_settled: bills now at 0 whose settling allocation (the − half, against the bill) was written inside the window, grouped by the payment that settled them → one warning each */
async function justSettledWarnings(handle, entity, question, prop, now, todaysPayments) {
  const list = [];
  const byPay = Object.create(null);
  prop.items.forEach((item) => {
    if (!settlesBillRecently(item, prop, now)) return;
    const paymentKey = String(item.payment_id);
    if (!todaysPayments.has(paymentKey)) return; /* settled on another day: not a duplicate */
    byPay[paymentKey] = byPay[paymentKey] || { refs: [], at: item.created_at };
    if (byPay[paymentKey].refs.indexOf(item.against_ref) < 0) byPay[paymentKey].refs.push(item.against_ref);
  });
  /* one sentence, not one per receipt ever made: only the latest settling payment is named (Fable walk E7) */
  const latest = Object.keys(byPay).sort((a, b) => new Date(byPay[b].at) - new Date(byPay[a].at)).slice(0, 1);
  for (const pid of latest) {
    const postedEntry = await booksStore.entryBySource(handle, entity, 'pay:' + pid),
      refs = byPay[pid].refs,
      billNumbers = await booksStore.billNos(handle, entity, refs);
    const named = refs.map((item) => billNumbers[item]).filter(Boolean);
    list.push({
      code: 'just_settled',
      entry_no: postedEntry ? postedEntry.entry_no : null,
      payment_id: pid,
      words:
        'The last ' +
        (refs.length === 1 ? 'bill' : refs.length + ' bills') +
        (named.length ? ' (' + named.join(', ') + ')' : '') +
        (refs.length === 1 ? ' was' : ' were') +
        ' settled by ' +
        (postedEntry ? postedEntry.entry_no : 'a payment') +
        ' ' +
        whenWords(byPay[pid].at, now, question.country) +
        '.'
    });
  }
  return list;
}
/**
 * the acknowledgements a body sends, one shape: [{ code, over_minor }] — a bare code (the Ledger's sheet, an older client) carries no figure;
 * { code, over_minor } (the Mark-paid popup) carries the figure the person SAW (critic on FIN-53, point 3)
 */
function acknowledgements(sent) {
  if (!Array.isArray(sent)) return [];
  return sent
    .map((item) => (item && typeof item === 'object' ? { code: String(item.code || ''), over_minor: item.over_minor == null ? null : Math.round(Number(item.over_minor)) } : { code: String(item), over_minor: null }))
    .filter((item) => item.code);
}
/** a warning is acknowledged by its code — and, when both carry a figure, by the SAME figure: a stale ask (a colleague recorded in between) is asked again */
function acknowledged(warning, sent) {
  return sent.some((item) => item.code === warning.code && (item.over_minor == null || warning.over_minor == null || item.over_minor === warning.over_minor));
}
/** the same money twice (W3 same_again · W4 just_settled) is in the list: the question is "Already paid?"; without them it is only "More than is owed" (FIN-53) */
function sameMoneyTwice(list) {
  return list.some((item) => item.code === 'same_again' || item.code === 'just_settled');
}
/** the 409's title, one of two: "Already paid?" (the same money twice) · "More than is owed" (W1/W2 alone) — the route's legacy `error` reads it */
function warningTitle(list) {
  if (sameMoneyTwice(list)) return 'Already paid?';
  return list.some((item) => item.over_minor != null) ? 'More than is owed' : 'Seems duplicated';
}
/**
 * the 409's one sentence (Athi, 2026-10-29, FIN-53 c):
 *   the same money twice → "Already paid? <each warning> Pay ₹5,000 again as an advance?"
 *   more than is owed only → "More than is owed by ₹3,820. <each warning> Keep ₹3,820 as an advance?" — the owner confirms once
 */
function warningWords(list, question, currency) {
  const over = list.find((item) => item.code === 'nothing_owed' || item.code === 'excess');
  const joined = list.map((item) => item.words).join(' ');
  if (sameMoneyTwice(list))
    return 'Already paid? ' + joined + (over ? ' ' + (question.direction === 'out' ? 'Pay ' : 'Receive ') + money(question.amount_minor, currency) + ' again as an advance?' : '');
  if (!over) return joined + (question.direction === 'out' ? ' Pay anyway?' : ' Receive anyway?'); /* seems_duplicated alone */
  const overWords = money(over.over_minor, currency);
  return 'More than is owed by ' + overWords + '. ' + joined + ' Keep ' + overWords + ' as an advance?';
}
/**
 * ⭐ settleBills(h, entity, p, payment_id) — the bills a just-recorded payment settles, in the SAME transaction as its entry (M26):
 * the list the caller chose, or the engine's own proposal (allocate: 'oldest_first'). Through postEntry's allocation event, so
 * confirmItems still judges it — and a refusal THROWS, which rolls the payment back with it: nothing half-recorded.
 * A held cheque settles nothing until it clears: a list sent with one is refused in words; 'oldest_first' is said in the outcome.
 */
async function settleBills(handle, entity, payment, payment_id) {
  const ref = 'pay:' + payment_id,
    given = Array.isArray(payment.allocations) && payment.allocations.length;
  if (payment.mode === 'cheque') {
    if (given) throw refuse('A cheque settles bills when it clears — record it now and choose the bills then.');
    return null;
  }
  let list = given
    ? payment.allocations
        .filter((item) => item && Number(item.amount_minor) > 0)
        .map((item) => ({ against_ref: String(item.against_ref || ''), amount_minor: Math.round(Number(item.amount_minor)) }))
    : null;
  if (!list && payment.allocate === 'oldest_first') {
    const prop = await proposeFor(handle, entity, {
      party: payment.party_id,
      direction: payment.direction,
      amount_minor: payment.amount_minor,
      currency: payment.currency,
      credit_ref: ref,
      side: payment.side
    });
    list = prop.proposal.filter((x) => x.apply_minor > 0).map((x) => ({ against_ref: x.against_ref, amount_minor: x.apply_minor }));
  }
  if (!list || !list.length) return null;
  const out = await postEntry(handle, entity, {
    type: 'allocation',
    party: payment.party_id,
    side: await paySide(handle, entity, payment.party_id, payment.direction, { side: payment.side, payment_id }),
    credit_ref: ref,
    payment_id,
    allocations: list,
    currency: payment.currency,
    date: payment.received_at,
    by: payment.by
  });
  return Object.assign({ settled: list }, out);
}
/**
 * ⭐ paymentOutcome(handle, entity, payment, payment_id, alloc, name) — what happened, in the shopkeeper's words (M26, SPEC-payments §1.1 step 4):
 *   "Paid ₹5,000 cash to Tally Test. Settled 4 bills (₹3,720.12). ₹1,279.88 left with Tally Test as an advance — they owe you this."
 * Read back from the rows just written (same transaction); the figures are the engine's (outstanding), the sentence is built here only.
 * → { words, settled: [{ against_ref, bill_no, amount_minor, open_after_minor }], applied_minor, on_account_minor, balance_minor, balance_words }
 */
async function paymentOutcome(handle, entity, payment, payment_id, alloc, name) {
  const currency = stated(payment.currency),
    displayName = name || 'the party',
    out = payment.direction === 'out';
  const side = await paySide(handle, entity, payment.party_id, payment.direction, { side: payment.side, payment_id });
  const acct = await controlOf(handle, entity, side);
  const items = await partyItems(handle, entity, payment.party_id, acct.account_id);
  const outstanding = items.length ? engines.receivables().outstanding(items) : { by_ref: Object.create(null), by_party: Object.create(null) };
  const refs = (alloc && alloc.settled) || [],
    billNumbers = await booksStore.billNos(
      handle,
      entity,
      refs.map((item) => item.against_ref)
    );
  const still = (ref) => (outstanding.by_ref[ref] ? Math.max(0, Number(outstanding.by_ref[ref].outstanding_minor) || 0) : 0); /* a bill paid over is not "still open" */ /* the one reader of open bills, on the rows just written */
  const settled = refs.map((item) => ({ against_ref: item.against_ref, bill_no: billNumbers[item.against_ref] || null, amount_minor: item.amount_minor, open_after_minor: still(item.against_ref) }));
  const applied = moneyOps.sumMinor(settled, currency, (item) => item.amount_minor),
    mine = outstanding.by_ref['pay:' + payment_id];
  const outcome = require('./books-payment-outcome');
  const on_account = outcome.onAccountOf(payment, mine, require('./books-pay-side').isRefund(side, payment.direction), applied);
  const words = outcome.outcomeWords(payment, currency, displayName, settled, applied, on_account);
  /* the sign /dues gives: + they owe you, on both sides (a supplier's open bill is −; an advance left with them is +) */
  const balance_minor = (side === 'supplier' ? -1 : 1) * Number(outstanding.by_party[String(payment.party_id)] || 0);
  return { words, settled, applied_minor: applied, on_account_minor: on_account, balance_minor, balance_words: owesWords(balance_minor, currency) };
}

/** ⭐ propose → the owner confirms → confirmItems() checks it (disputed frozen, uncleared cheque, never more than is left) */
async function writeAllocation(handle, entity, setting, entryEvent) {
  const acct = await controlOf(handle, entity, entryEvent.side);
  const items = await lockedItems(handle, entity, entryEvent.party, acct.account_id); /* C3: the lock BEFORE the read */
  /* FIN-63 step 2: the confirm door asks (replay: true) whether this is the latest live batch pressed again; settleBills never does */
  const again = entryEvent.replay ? replayOf(items, entryEvent.payment_id, (entryEvent.allocations || []).map((item) => [item.against_ref, item.amount_minor]), CLOCK.nowMs()) : null;
  if (again) return again;
  const currency = stated(entryEvent.currency, items[0] && items[0].currency);
  const confirmed = (entryEvent.allocations || [])
    .filter((item) => Number(item.amount_minor) > 0)
    .map((item) => ({ credit: String(entryEvent.credit_ref), debit: String(item.against_ref), amount: fromMinor(Number(item.amount_minor), currency) }));
  if (!confirmed.length) throw refuse('Nothing to allocate.');
  const confirmation = engines.receivables().confirmItems(items, confirmed, isoDay(entryEvent.date) || CLOCK.today(setting));
  if (!confirmation.ok) throw refuse(confirmation.why || 'The allocation was refused.');
  const rows = confirmation.rows.map((x) => engines.itemRow(x, acct.account_id, { payment_id: entryEvent.payment_id, by: entryEvent.by, currency: currency }));
  await putItems(handle, entity, rows);
  return { ok: true, items: rows.length, allocated_minor: moneyOps.sumMinor(rows.filter((item) => item.amount_minor < 0), currency, (item) => -item.amount_minor) };
}
/** is this id a party of the shop (a list, or its books)? the ONE stranger rule of the party reads and the status write (S35: a stranger is answered as a missing party) */
async function knownParty(handle, entity, party_id, opt) {
  if (!BODY_UUID.test(String(party_id))) return false; /* not an id at all: a stranger too (and never sent to a uuid column, 22P02) */
  const on = await booksStore.partyOn(handle, entity, party_id);
  /* ⭐ CRM-247: a WRITE (a journal line, a status) never names a deleted party — its history stays readable (opt.write unset), but no new money lands on it */
  if (opt && opt.write && on.removed) return false;
  return !!(on.customer || on.supplier || on.ledgered);
}
const BODY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * ACC-260: every party id an OWNER's door carries in its body (a manual entry's line parties, a write-off's, a dispose / purchase / expense / debit-note
 * party or supplier — all reach the writer as owner: true) must be a party of THIS shop, or the answer is the one an unknown id gets: 404 BOOKS_NOT_FOUND,
 * "No such party." (the words of writeStatus). Asked by composeEntry, so the preview and the writer agree. A system posting (chit hooks, tax set-off) is not an owner door.
 */
async function mustBeShopParties(handle, entity, entryEvent) {
  if (entryEvent.owner !== true) return;
  const named = [entryEvent.party, entryEvent.supplier].concat((entryEvent.lines || []).map((line) => line && line.party));
  for (const id of new Set(named.filter((x) => x != null && x !== '').map(String))) {
    if (!(await knownParty(handle, entity, id, { write: true }))) throw refuse('No such party.', 'BOOKS_NOT_FOUND');
  }
}
/** a status row (disputed · undisputed) — never an UPDATE */
async function writeStatus(handle, entity, setting, entryEvent) {
  if (!(await knownParty(handle, entity, entryEvent.party, { write: true }))) throw refuse('No such party.', 'BOOKS_NOT_FOUND');
  const acct = await controlOf(handle, entity, entryEvent.side);
  const x = engines.receivables().statusItem(
    { ref: await require('./books-bill-ref').heldBill(handle, entity, entryEvent, acct), party: entryEvent.party, side: sideOfRole(acct.role), currency: stated(entryEvent.currency) },
    entryEvent.status,
    isoDay(entryEvent.date) || CLOCK.today(setting)
  );
  await putItems(handle, entity, [engines.itemRow(x, acct.account_id, { by: entryEvent.by, note: entryEvent.note })]);
  await require('./books-bill-ref').refuseReleaseUnderDispute(handle, entity, entryEvent, acct, x.ref); /* a Release under an open rail dispute is refused and rolls back (the owner, 24 Dec 2026) */
  return { ok: true, status: entryEvent.status, against_ref: x.ref };
}
/** a cheque received / issued: only a status row holding the amount as pending, until it clears (C3) */
async function writeChequeReceived(handle, entity, entryEvent) {
  const acct = await controlOf(handle, entity, entryEvent.side);
  const rows = require('./books-pay-side').refundRows(entryEvent.side, (await booksStore.payment(handle, entity, entryEvent.payment_id)).direction, engines.receivables().itemsOfPayment({
    id: 'pay:' + entryEvent.payment_id,
    party: entryEvent.party,
    side: sideOfRole(acct.role),
    kind: 'payment',
    date: isoDay(entryEvent.date),
    amount_minor: entryEvent.amount_minor,
    currency: entryEvent.currency,
    cheque: Object.assign({ status: 'received' }, entryEvent.cheque || {})
  }));
  await putItems(
    handle,
    entity,
    rows.map((x) => engines.itemRow(x, acct.account_id, { payment_id: entryEvent.payment_id, by: entryEvent.by }))
  );
  return { ok: true, items: rows.length };
}
/**
 * a cheque's next step, from its own rows (itemsOfCheque enforces received → deposited → cleared | bounced). CLEARED
 * posts the payment's journal entry; BOUNCED after clearing reverses it — the party rows (the money row on clearing, the
 * reversal rows on a bounce) come from the engine, so the journal writes none of its own here.
 */
async function writeChequeStep(handle, entity, setting, entryEvent) {
  const payment = await booksStore.payment(handle, entity, entryEvent.payment_id);
  if (!payment || payment.mode !== 'cheque') throw refuse('No such cheque.', 'BOOKS_NOT_FOUND');
  const side = await paySide(handle, entity, payment.party_id, payment.direction, { payment_id: payment.payment_id }), acct = await controlOf(handle, entity, side);
  const ref = 'pay:' + payment.payment_id,
    on = isoDay(entryEvent.date) || CLOCK.today(setting);
  /* the step's date is typed by a person (POST /cheques/:id/status) — held to the typed-date rule BEFORE any row is written; a cheque stored before the payment-account guard is refused at clearing the same way */ await require('./books-pay-account').mustStillFit(handle, entity, payment.account_code, entryEvent.to);
  if (entryEvent.strict_date) typedDate(setting, packOf(setting), on, false);
  const items = await lockedItems(handle, entity, payment.party_id, acct.account_id); /* C3: clear and bounce at the same moment — one at a time */
  const rows = engines.receivables().itemsOfCheque(items, ref, entryEvent.to, on);
  await putItems(
    handle,
    entity,
    rows.map((x) => engines.itemRow(x, acct.account_id, { payment_id: payment.payment_id, by: entryEvent.by }))
  );
  const out = { ok: true, status: entryEvent.to, items: rows.length };
  if (entryEvent.to === 'cleared') {
    if (side === 'payable' || side === 'supplier') await require('./books-bill-twins').chequeAsk(handle, entity, { party: payment.party_id, ref, items, rows, acknowledge: entryEvent.acknowledge }); /* throws 409; the transaction takes the rows back */
    out.posted = await writeJournal(handle, entity, setting, require('./books-pay-side').journalOf(paymentEvent, side, payment, payment, packOf(setting), { mode: 'cheque', date: on, by: entryEvent.by }), false); /* FIN-146b: the one composition postPaymentEntry also uses */
  }
  if (entryEvent.to === 'bounced') {
    const reversed = await reverseBounced(handle, entity, setting, entryEvent, payment, ref);
    if (reversed) out.reversed = reversed;
  }
  return out;
}
/** a bounced cheque that had cleared: its journal entry is taken back, once → the reversal's answer; nothing when it never cleared or is taken back already */
async function reverseBounced(handle, entity, setting, entryEvent, payment, ref) {
  const done = await booksStore.entryBySource(handle, entity, ref);
  if (!done || (await booksStore.entryBySource(handle, entity, 'reverse:' + done.entry_id))) return null;
  return writeReversal(
    handle,
    entity,
    setting,
    { reverses: done.entry_id, reason: 'Cheque ' + (payment.cheque_no || '') + ' bounced', by: entryEvent.by, source_ref: 'reverse:' + done.entry_id },
    false
  );
}
/**
 * ⭐ recordPayment(h, entity, p) — THE ONE WAY A PAYMENT IS RECORDED (POST /api/books/payments, and the counter's
 * "money received" chit through lib/books-hooks): the payment row and its entry in the caller's ONE transaction, so a
 * refusal (a locked month) leaves nothing half-recorded. A cheque is HELD: a status row only, until it clears (C3).
 *   p: { party_id, direction: in|out, amount_minor, currency, mode, reference?, cheque_no?, cheque_bank?, cheque_date?,
 *        received_at: 'YYYY-MM-DD', client_ref? (a replay never records it twice), source_chit_id?, by?, strict_date? }
 * ⭐ IDEMPOTENT ON client_ref (unique per shop; critic M11): the same ref returns the FIRST result — that payment, its
 *   own status, its own entry, `duplicate: true` — before anything about the new body is looked at, and never posts again.
 * ⚠️⚠️ FOR EVERY CALLER (the route, and the counter's chit through the hook; critic M9): the party must be on the shop's
 *   customer or supplier list — money was paid OUT to any uuid; and a typed date must be one the ledger can hold (a cheque
 *   included: it posts nothing until it clears, so nothing else would have looked at its date).
 */
async function firstPayment(handle, entity, payment_id) {
  const existing = await booksStore.payment(handle, entity, payment_id);
  const seen = await booksStore.entryBySource(handle, entity, 'pay:' + payment_id);
  return {
    payment: { payment_id, status: existing && existing.mode === 'cheque' ? 'cheque_received' : 'recorded', duplicate: true },
    posted: seen
      ? { ok: true, duplicate: true, entry_id: seen.entry_id, entry_no: seen.entry_no, posting_date: isoDay(seen.posting_date) }
      : { ok: true, duplicate: true }
  };
}
/** THE STRANGER RULE, once (M9; FIN-55): money is recorded only for a party on the shop's customer or supplier list — recordPayment and the chit door both ask it, before anything waits or is written */
async function partyOnList(handle, entity, party_id) {
  const on = await booksStore.partyOn(handle, entity, party_id);
  if (!on || !(on.customer || on.supplier)) throw refuse("That party is not on this shop's customer or supplier list — add them first.");
}
/** the newest payment under this payment's client_ref, answered (or refused) by replayOrRefuse; null when it has no ref, none is recorded yet, or the newest one's entry is reversed (the line is released: sent.client_gen says which payment of the ref this one is) */
async function paymentReplay(handle, entity, sent) {
  const first = sent.client_ref ? await booksStore.paymentByRef(handle, entity, sent.client_ref) : null;
  if (!first) return null;
  const seen = await booksStore.entryBySource(handle, entity, 'pay:' + first.payment_id);
  if (!(await require('./books-source-gen').released(seen, null, sent.client_ref))) return replayOrRefuse(handle, entity, sent, first.payment_id);
  sent.client_gen = Number(first.tries) || 1;
  return null;
}
/** a payment is a whole amount of minor units above zero, with its day (YYYY-MM-DD): refused in words otherwise */
function refuseBadPayment(p) {
  if (!Number.isSafeInteger(p.amount_minor) || !(p.amount_minor > 0)) throw refuse('A payment is a whole amount of minor units, more than zero.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.received_at || ''))) throw refuse('A payment needs its date (YYYY-MM-DD).');
}
/** a payment already recorded under this client_ref: the same press is answered with the FIRST payment; another answer, or a line reversed since, is the refusal (books-event-guard.refuseOtherPayment, the one compare) */
async function replayOrRefuse(handle, entity, sent, payment_id) {
  await require('./books-event-guard').refuseOtherPayment(handle, entity, sent, await booksStore.payment(handle, entity, payment_id));
  return firstPayment(handle, entity, payment_id);
}
/**
 * ⭐ M26 · THE DUPLICATE RULE as recordPayment asks it (p.warn set): the party's rows are read to judge "same money twice / more than is owed", so the question is asked
 * UNDER the party's lock (FIN-77) — two requests at once judge one after the other. A warning not acknowledged throws ALREADY_PAID (409).
 * → null, or the FIRST payment when the same client_ref was recorded while this request waited for the lock (a replay).
 */
async function askDuplicateRule(handle, entity, payment) {
  /* ⭐ FIN-77: the question reads the party's rows, so it is asked UNDER the party's lock (the key lockedItems takes); two requests at once then judge one after the other */
  await booksStore.lockParty(handle, entity, payment.party_id, (await controlOf(handle, entity, payment.side || (await paySide(handle, entity, payment.party_id, payment.direction)))).account_id);
  /* a retry with the same client_ref that waited on the lock finds the first payment now: a replay, never a refusal */
  const again = await paymentReplay(handle, entity, payment);
  if (again) return again;
  const prop = await proposeFor(handle, entity, { party: payment.party_id, direction: payment.direction, amount_minor: payment.amount_minor, currency: payment.currency, side: payment.side });
  const list = await duplicateWarnings(
    handle,
    entity,
    {
      party: payment.party_id,
      direction: payment.direction, mode: payment.mode,
      amount_minor: payment.amount_minor,
      allocate: payment.allocate,
      allocations: payment.allocations,
      country: payment.warn.country,
      now: payment.warn.now, sheet: payment.warn.sheet
    },
    prop,
    payment.warn.name
  );
  const sentAcknowledgements = acknowledgements(payment.warn.acknowledge);
  if (list.some((item) => !acknowledged(item, sentAcknowledgements)))
    throw Object.assign(new Error(warningWords(list, payment, prop.currency)), { code: 'ALREADY_PAID', status: 409, warnings: list, title: warningTitle(list), direction: payment.direction });
}
/** record a payment and its entry in the caller's one transaction (see the block above firstPayment for the contract) */
async function recordPayment(handle, entity, payment) {
  const again = await paymentReplay(handle, entity, payment); /* AW-F-01: another body under the same ref is EVENT_REF_REUSED, as for an event */
  if (again) return again;
  refuseBadPayment(payment);
  await partyOnList(handle, entity, payment.party_id);
  payment = Object.assign({}, payment, { account_code: await require('./books-pay-account').settledIn(handle, entity, payment) }); /* BANK-SECOND-ACCOUNT-1: the ledger the payment names, checked; null = the pack's mode role */
  if (payment.strict_date) {
    const setting = await settingOf(handle, entity);
    typedDate(setting, packOf(setting), payment.received_at, false);
  }
  /* ⭐ ACC-377: a foreign payment states the bank's rate; a payment in the books' own currency says how much foreign bill it settles (or is refused when it would leave one open) */
  const fxPaid = await fxPayment().foreignPayment(handle, entity, payment);
  require('./books-pay-account').refuseForeign(payment, fxPaid); /* the exchange settlement posts by mode: a foreign payment that names a ledger is refused, never silently posted to the main bank */
  if (fxPaid) payment = Object.assign({}, payment, fxPaid, { warn: undefined }); /* the foreign path asks its own questions (no open bill · more than they owe), in forEvent */
  const waited = await require('./books-event-guard').takeBankLine(handle, entity, payment, paymentReplay); if (waited) return waited; /* FIN-207: the line's lock before the party's and any row */
  payment = Object.assign({}, payment, { side: await require('./books-pay-side').recordSide({ S: booksStore, controlOf, paySide }, handle, entity, payment) }); /* FIN-146: the side is decided ONCE, here; the lock, the question, the entry and the allocation all carry it */
  /* ⭐ M26 · THE DUPLICATE RULE (PAY D5), after the gates above and before anything is written — only when the caller ASKS
     (the route: p.warn = { acknowledge: [codes], country, name }); the counter's money chit (lib/books-hooks) never asks, a
     walk-in's payment has nothing "owed" and must not park. A warning not acknowledged throws ALREADY_PAID; the route says 409. */
  if (payment.warn) {
    const replay = await askDuplicateRule(handle, entity, payment);
    if (replay) return replay;
  }
  const stored = await booksStore.insertPayment(handle, entity, payment);
  const status = payment.mode === 'cheque' ? 'cheque_received' : 'recorded';
  if (stored.duplicate) return replayOrRefuse(handle, entity, payment, stored.payment_id); /* two requests at once: the index decided; the loser meets the same compare as any replay (a changed answer or a reversed line is the 409, never duplicate:true) */
  let row = Object.assign({}, payment, { payment_id: stored.payment_id });
  /* ⭐ M26: the bills it settles (p.allocations, or allocate: 'oldest_first') on the SAME handle — a refusal throws, and the
     caller's transaction takes the payment row and its entry back with it. No list, no allocate → as before. */
  const after = fxPayment().afterPosting(row, await postPaymentEntry(handle, entity, payment, row)); /* a foreign payment settles the bills in the books' OWN currency (lib/books-fx-payment) */
  row = after.row;
  const allocation = await settleBills(handle, entity, row, stored.payment_id);
  return Object.assign({ payment: { payment_id: stored.payment_id, status, duplicate: false }, posted: after.posted, allocation }, after.fx ? { fx: after.fx } : {});
}
/** the entry a recorded payment posts: a cheque is HELD (cheque_received), every other mode is the payment's journal event (the one composition — a foreign one settles at its rate) */
async function postPaymentEntry(handle, entity, payment, row) {
  const side = payment.side || (await paySide(handle, entity, payment.party_id, payment.direction)); const held = { type: 'cheque_received', party: payment.party_id, side, payment_id: row.payment_id, amount_minor: payment.amount_minor, currency: payment.currency, date: payment.received_at, cheque: { no: payment.cheque_no || null }, by: payment.by };
  if (payment.mode === 'cheque') return postEntry(handle, entity, held);
  const options = { strict_date: !!payment.strict_date, note_if_moved: !!payment.note_if_moved, source_chit_id: payment.source_chit_id || undefined };
  return postEntry(handle, entity, Object.assign(require('./books-pay-side').journalOf(paymentEvent, side, payment, row, packOf(await settingOf(handle, entity)), { by: payment.by, date: isoDay(payment.received_at) }), options)); /* B6-12 */
}
/** the payment's journal event (CBPosting payment_received / payment_made) */
function paymentEvent(payment, options) {
  const currency = stated(payment.currency);
  return {
    type: payment.direction === 'in' ? 'payment_received' : 'payment_made',
    party: payment.party_id,
    amount: fromMinor(Number(payment.amount_minor), currency),
    currency: currency,
    mode: options.mode || payment.mode,
    account: payment.account_code || undefined, /* the ledger the payment settles in (engine settle_); absent = the mode's role */
    cheque_status: (options.mode || payment.mode) === 'cheque' ? 'cleared' : undefined,
    date: options.date || isoDay(payment.received_at),
    ref: 'pay:' + payment.payment_id,
    source_ref: 'pay:' + payment.payment_id, bank_ref: payment.client_ref, /* FIN-207: bank_ref is read by bankRefOfEvent only when it is a bank line's */
    payment_id: payment.payment_id,
    against_ref: 'pay:' + payment.payment_id,
    doc_ref: 'pay:' + payment.payment_id,
    fx_rate: payment.fx_rate,
    fx_rate_source: payment.fx_rate_source,
    bank_amount_minor: payment.bank_minor,
    by: options.by
  };
}

/**
 * the owner's reversal of a LOAN entry, refused while an instalment of it is live: the guard and the write are ONE transaction (this runs inside postEntry's), under the same per-loan lock loanEmi takes (S.lockLoan),
 * and the question is asked AGAIN here after the lock, so an instalment posted a moment earlier is seen and one posted a moment later waits and meets the reversal (lib/books-period.loanEmi refuses a reversed loan). The route's
 * guard (books-live-bill.reverseRefusals) asks the same read first, for the early answer and the day book. Other callers (a cheque bounce, a cancelled chit) never reach a loan: owner reversals only.
 */
async function refuseLoanWithInstalments(handle, entity, orig, entryEvent) {
  if (entryEvent.owner !== true || !String(orig.source_ref || '').startsWith('loan:')) return;
  await booksStore.lockLoan(handle, entity, String(orig.source_ref).slice(5));
  if ((await booksStore.loanEntriesWithRepayments(handle, entity, [orig.entry_id])).size) throw refuse(booksStore.LOAN_HAS_INSTALMENTS_WORDS, 'ENTRY_HAS_REPAYMENTS');
}
/**
 * ⭐ the correction: the same lines, debit and credit swapped, pointing at the original — dated in the original's month
 * when that month is open, else on the first open date. Its party rows: CBReceivables.reverseItems for every document
 * the original's rows came from (a cheque bounce passes withItems=false: itemsOfCheque already wrote them).
 */
async function writeReversal(handle, entity, setting, entryEvent, withItems) {
  const orig = await originalToReverse(handle, entity, entryEvent);
  await refuseLoanWithInstalments(handle, entity, orig, entryEvent);
  await require('./books-cheque-return').holdReturnLine(REVERSAL_HELPERS, handle, entity, entryEvent); /* FIN-236: the line the cheque was returned on */
  const pack = packOf(setting);
  const asked = require('./books-cheque-return').givenDay(REVERSAL_HELPERS, setting, pack, orig, entryEvent); /* BB-P1-1: the day the bank returned a cheque, or null (the original's month, as before) */
  const when = require('./books-reversal-date').notAhead(setting, orig, entryEvent, await postingDateFor(handle, entity, asked || isoDay(orig.posting_date), pack, !!orig.is_opening, !!asked, setting)); /* H-h2-003; a given day is STRICT: a locked month refuses it, never moves it */
  const chartIndex = await chartOf(handle, entity);
  const lines = swappedLines(orig, chartIndex);
  /* a reversal is a Journal; the owner's correction (reverseEntry, owner: true) is a person's entry → MJ, a cheque bounce's own reversal → JV */
  const out = await writeLines(handle, entity, reversalHead(orig, entryEvent, when), lines, when.fy, when.period, entryEvent.owner === true ? voucherOf({ type: 'manual' }, true, pack) : JOURNAL_VOUCHER);
  await require('./books-event-guard').claimed(handle, entity, entryEvent, out); /* FIN-236: the returned line is in the books as this reversal, or the whole reversal is refused */
  await require('./books-assets').undoOnReversal(handle, entity, orig); /* a reversed depreciation run or disposal takes its effect off the register, so it can be made again (the register stays a mirror of the books) */
  const { items, reopened, carried } = withItems ? await writeReversalItems(handle, entity, { orig, entryEvent, when, entryId: out.entry_id }) : { items: 0, reopened: [] };
  return {
    ok: true,
    entry_id: out.entry_id,
    entry_no: out.entry_no,
    posting_date: when.date,
    moved: when.moved,
    reverses: orig.entry_no,
    reverses_entry_id: orig.entry_id,
    items,
    reopened,
    left: carried || undefined,
    words: [reversalWords(orig, out, reopened), carried].filter(Boolean).join(' ')
  };
}
/** the entry a reversal reverses, refused in words when it is missing, is itself a reversal, or no reason was given */
async function originalToReverse(handle, entity, entryEvent) {
  const orig = await booksStore.entry(handle, entity, entryEvent.reverses);
  if (!orig) throw refuse('No such entry.', 'BOOKS_NOT_FOUND');
  if (orig.reverses_entry_id) throw refuse('That entry is itself a reversal — post the original again instead.');
  if (!require('./books-reason').keep(entryEvent.reason, refuse).text) throw refuse('A reversal needs a reason.'); /* ACC-210b: never cut; over the one length refused in words before anything is written */
  return orig;
}
/** the party rows of a reversal (CBReceivables.reverseItems for every document the original's rows came from; a returned cheque reads bounced) → { items: rows written, reopened: the bills it reopened by number } */
async function writeReversalItems(handle, entity, { orig, entryEvent, when, entryId }) {
  const receivables = engines.receivables();
  const Returned = require('./books-cheque-return'), cheque = await Returned.chequeOf(REVERSAL_HELPERS, handle, entity, orig); /* the cheque payment the entry was posted for, or null: read once, for the documents and the status row */
  const rows = await require('./books-reversal-rows').reversalRowsOf({ lockedItems, engine: receivables }, handle, entity, { documents: Returned.reversalDocumentsOf(orig, cheque), entryId: orig.entry_id, on: when.date, stamp: { entry_id: entryId, by: entryEvent.by } }); /* handle = the open transaction, receivables = CBReceivables; a cleared cheque's own document is undone too (its rows carry no entry_id) */
  await putItems(handle, entity, rows);
  const bounced = entryEvent.owner === true ? await Returned.returnedRows(REVERSAL_HELPERS, handle, entity, cheque, when.date, entryEvent.by) : []; /* BB-P1-1: a returned cheque reads bounced */
  if (bounced.length) await putItems(handle, entity, bounced);
  const carried = entryEvent.correcting ? null : await require('./books-bill-twins').afterReversal(handle, entity, { rows, entryId, on: when.date, by: entryEvent.by, carry: entryEvent.owner === true && !entryEvent.no_carry, customers: !!entryEvent.say_customer, allocate: (event) => writeAllocation(handle, entity, null, event) }); /* freed money: to the twin when a person reversed one, and always said (a correction says it itself) */
  /* M29: the bills this reversal REOPENED — the engine's one answer (reopenedBy, v1.31.0) over the rows just written, named by bill number (one read) */
  const refsOpen = receivables.reopenedBy ? receivables.reopenedBy(rows) : [];
  const billNumbers = refsOpen.length ? await booksStore.billNos(handle, entity, refsOpen) : {};
  return { carried, items: rows.length + bounced.length, reopened: refsOpen.map((ref) => ({ against_ref: ref, bill_no: billNumbers[ref] || null })) };
}
/** the journal_entry header of a reversal, pointing at the original */
function reversalHead(orig, entryEvent, when) {
  return {
    posting_date: when.date,
    doc_date: isoDay(orig.doc_date || orig.posting_date),
    source_chit_id: orig.source_chit_id,
    source_ref: 'reverse:' + orig.entry_id /* GF-MONEY F12: always the original's, whatever a caller sends */,
    event_type: 'reversal',
    rule_version: orig.rule_version,
    reverses_entry_id: orig.entry_id,
    is_opening: !!orig.is_opening,
    narration: require('./books-lock-note').priorPeriod('Reversal of ' + orig.entry_no + ' — ' + require('./books-reason').keep(entryEvent.reason, refuse).text, orig.fiscal_year, when),
    currency: orig.currency,
    total_minor: Number(orig.total_minor),
    created_by: entryEvent.by
  };
}
/** "Reversed SV/2026-27/0004 — ₹1,180.00 — by MJ/… . Reopened 2 bills (A-1, A-2)." — the sentence the owner reads after a reversal */
function reversalWords(orig, out, reopened) {
  const currency = stated(orig.currency);
  let words = 'Reversed ' + orig.entry_no + ' — ' + money(Number(orig.total_minor), currency) + ' — by ' + out.entry_no + '.';
  if (reopened.length)
    words +=
      ' Reopened ' +
      reopened.length +
      (reopened.length === 1 ? ' bill' : ' bills') +
      ' (' +
      reopened.map((item) => item.bill_no || item.against_ref).join(', ') +
      ').';
  return words;
}

/** reverseEntry — the owner's correction, through the one writer */
async function reverseEntry(db, entity, entry_id, opt) {
  const options = opt || {};
  if (!String(options.reason || '').trim()) throw refuse('A reversal needs a reason.');
  const event = { type: 'reversal', owner: true, reverses: entry_id, reason: options.reason, by: options.by, returned_on: options.date, bank_ref: options.bank_ref, correcting: options.correcting, no_carry: options.noCarry, source_ref: 'reverse:' + entry_id };
  return postEntry(db, entity, event, require('./books-event-guard').reversalOpts(entity, entry_id, options));
}

/* ═══ the switch: seed the chart and the year, then turn on ══════════════════════════════════════════════════════ */

/**
 * enable(db, entity, { by, walkin_grain, today }) — the shop's chart from its country pack (groups, then ledgers under
 * them), this year's months, party numbers for everyone already on the lists, then the switch. Safe to run twice.
 */
async function enable(db, entity, opt) {
  const options = opt || {};
  return onDb(db, entity, async (handle) => enableOn(handle, entity, options));
}
/** enable's work inside the shop's transaction: read the country, lay the chart, open the year, switch on, number the parties */
async function enableOn(handle, entity, options) {
  const currentLedger = await settingOf(handle, entity);
  if (currentLedger === null) throw refuse(waiting('The ledger', false, 'Nothing was posted to the books. Keep the paper record and enter it again after the update.'), 'BOOKS_NOT_MIGRATED');
  /* ⭐ CX0 + CS2 (2026-10-13): the shop's country · money · year are READ from their one home — Country setup (lib/country-setup.profile,
     read FRESH: the gate's status() is cached a minute and would hand back the country of a moment ago) — never 'IN' by default; a caller
     may hand them in (sim-load). `constitution: false`: the books need no product/transaction read here. The route's countrySetup.gate already
     refused a shop whose setup is not done. ⚠️ accounts-packs v1.20 holds India's chart only: another country's chart is India's with
     `fallback: true` until the books engines are adopted at ≥ v1.41 (web docs/design/standards/COUNTRY-COVERAGE.md, fix round 2). */
  const setupProfile = await countrySetup.profile(handle, entity, { constitution: false });
  const { country, pack } = enablePackOf(options, currentLedger, setupProfile);
  const added = await seedChart(handle, entity, pack, country, options);
  /* the year the ledger opens in is the SHOP's day (M210: books-hooks.dayOf in the shop's zone), not the UTC date — 09:00 on 1 July
     in Sydney is still 30 June in UTC, which opened an AU ledger a year early (WX-R2R) */
  const fiscalYear = engines.packs().fiscalYearOf(options.today || require('./books-hooks').dayOf(CLOCK.now(), { country, timezone: setupProfile && setupProfile.timezone }), pack);
  await ensureYear(handle, entity, fiscalYear, pack);
  await switchOn(handle, entity, { currentSetting: currentLedger, pack, country, options: options });
  /* every party already on the lists gets its number now, oldest first (b274; skipped without it) */
  const numbered = await require('../db').trySavepoint(handle, () => require('./party-fields').numberAll(handle, entity), null);
  offSaid.delete(String(entity));
  return { ok: true, accounts_added: added, fiscal_year: fiscalYear, parties_numbered: numbered };
}
/** the country and the country pack an enable() lays: the caller's, the stored setting's, else the setup's; refused in words when the country or the money is unstated */
function enablePackOf(options, savedSetting, setupProfile) {
  const country = countryOfEnable(options, savedSetting, setupProfile);
  /* the setup's money and year count only when it is THIS country's setup (a profile row of another country is not this shop's fact) */
  const thisCountrySetup = setupProfile.country && setupProfile.country.code && String(setupProfile.country.code).toUpperCase() === country ? setupProfile : {};
  /* ACC-468 the pack0 YEAR is the shop's own: the month this country's books already hold, else the registration answer STAMPED for this country, else the pack's (CS2: an unstamped or
     other-country month never counts — the stored month may be the old country's). The caller may still hand one in below. */
  const base = engines.packs().packFor(country);
  const pack0 = Object.assign({}, base, { fy_start_month: enableMonthOf({ current: savedSetting, country, governance: { fy_start_month: thisCountrySetup.fyAnswered, fy_country: country }, pack: base }) });
  const pack = Object.assign({}, pack0, {
    fy_start_month: Number(options.fy_start_month) || pack0.fy_start_month || Number(thisCountrySetup.fy_start_month),
    currency: options.currency || thisCountrySetup.currency || pack0.currency
  });
  /* STD2: neither the setup nor the pack states the money or the year → asked in the ONE sentence, before a single ledger is laid */
  if (!pack.currency || !pack.fy_start_month) throw refuse(countrySetup.MONEY_UNSTATED, 'NO_MONEY');
  return { country, pack };
}
/** the country an enable() opens the books in: the caller's, a ledger already open (its country is fixed), else the setup's; none → refused in words */
function countryOfEnable(o, cur, setupProfile) {
  const country = String(o.country || (cur && cur.country) || (setupProfile.country && setupProfile.country.code) || '').toUpperCase();
  /* GOV-AU1: no country anywhere → refused in words (books_setting.country is NOT NULL); never India's books by default */
  if (!country) throw refuse(countrySetup.COUNTRY_FIRST, 'NO_COUNTRY');
  return country;
}
/** lay the pack's chart over what the shop already has (groups first, ledgers under them); → how many accounts were added */
async function seedChart(handle, entity, pack, country, options) {
  const rows = engines.chartRows(pack); await require('./books-moved-role').free(handle, entity, pack); /* F-66: a ledger on a pack-retired code hands its role to the new one */
  const idOf = new Map((await booksStore.accounts(handle, entity)).map((item) => [item.code, item.account_id]));
  const keyToCode = ChartRows.groupCodeByKey(rows);
  let added = 0;
  for (const r of rows) {
    if (idOf.has(r.code)) continue;
    const parent = r.parent ? idOf.get(keyToCode.get(r.parent)) : null;
    const id = await booksStore.insertAccount(handle, entity, ChartRows.accountOfChartRow(r, parent, country, options));
    if (id) {
      idOf.set(r.code, id);
      added++;
    }
  }
  return added;
}
/** the switch itself: the books_setting row (enabled) and its change-log line */
async function switchOn(handle, entity, { currentSetting, pack, country, options }) {
  await booksStore.saveSetting(handle, entity, {
    enabled: true,
    walkin_grain: options.walkin_grain || (currentSetting && currentSetting.walkin_grain) || 'day',
    fy_start_month: pack.fy_start_month,
    functional_currency: pack.currency,
    country,
    pack_version: options.pack_version || require('./books-pack-pin').stampOnEnable(country),
    by: options.by,
    /* ⚠️ WX-O2C (2026-10-13): the year above is read off the shop clock, so its first moment is too — enabled_at was SQL now(), and a loader
       that set the clock to 2023 got a ledger that "began" in 2026 and refused its own opening balances. Real clock: null → now(), as before. */
    at: CLOCK.isSimulated && CLOCK.isSimulated() ? CLOCK.now().toISOString() : null
  });
  await booksStore.logChange(handle, entity, {
    by: options.by,
    table_name: 'books_setting',
    row_id: entity,
    field: 'enabled',
    old: currentSetting ? String(!!currentSetting.enabled) : null,
    new: 'true'
  });
}

/**
 * ⭐ reseedUnposted(h, entity, { country, by }) — CS2: the country was CORRECTED on the setup step before the shop was constituted (lib/country-setup.save, same
 * transaction). A ledger that was switched on but never posted (no journal_entry — country-setup.isConstituted said so) drops its chart and its periods and is
 * seeded again from the new pack through enable(): nothing posted exists, so nothing is converted. The counters stay (a party number is assigned once, never
 * reused). null when there is no ledger row to re-seed; { accounts_added, fiscal_year } otherwise. Refused when an entry exists — this is never a conversion.
 */
async function reseedUnposted(handle, entity, options) {
  const currentSetting = await settingOf(handle, entity);
  if (!currentSetting || !currentSetting.entity_id || currentSetting.country === undefined) return null;
  if ((await booksStore.entries(handle, entity, '0001-01-01', '9999-12-31')).length)
    throw refuse('This ledger has posted entries — its chart is never re-seeded.', 'BOOKS_CONSTITUTED');
  const pack = engines.packs().packFor(options.country);
  const laid = ChartRows.chartRowsWithParentCode(pack);
  /* ⚠️ no DELETE on the setup tables (b272): park → re-label the year by period number → enable() inserts what the new pack adds and the new year if it is new → lay the pack over the existing codes */
  await booksStore.parkChart(handle, entity);
  const today = options.today || CLOCK.today(),
    fiscalYear = engines.packs().fiscalYearOf(today, pack);
  await ChartRows.relayYear(handle, entity, pack, fiscalYear); /* FX-AU1: the year is re-laid when its dates are not the new pack's */
  if (!currentSetting.enabled) {
    await booksStore.rechart(handle, entity, laid, { pack_code: options.country });
    await booksStore.saveSetting(handle, entity, {
      enabled: false,
      walkin_grain: currentSetting.walkin_grain,
      fy_start_month: pack.fy_start_month,
      functional_currency: pack.currency,
      country: options.country,
      by: options.by
    });
    return { accounts_added: 0, fiscal_year: null };
  }
  const enabled = await enable(handle, entity, { country: options.country, by: options.by, walkin_grain: currentSetting.walkin_grain, today });
  await booksStore.rechart(handle, entity, laid, { pack_code: options.country });
  return { accounts_added: enabled.accounts_added, fiscal_year: enabled.fiscal_year };
}

/**
 * a ledger the shop adds under a group: the next free code in the group's range, role null (SPEC §0).
 * ⭐ IM1 (widened, additively): `a.source_code` — the code the ledger had in Xero / QuickBooks, KEPT beside ours (b302). A source code another ledger
 *   already holds is a COLLISION, refused in words; before b302 it cannot be kept and the answer says so (`source_code_written: false`). `pre`
 *   ({ chart, setting }) lets the move-in importer hand in the chart it already read, so a file of 80 ledgers is one read, not 80 (rule: no per-row queries).
 */
async function addAccount(db, entity, ledgerInput, preread) {
  /* ⭐ THE SYSTEM GIVES THE CODE (REQUIREMENT: "who chooses the numbers"): a code a person typed is refused, never used or "corrected" — engines nextCode finds the next free one */
  if (ledgerInput.code != null && String(ledgerInput.code).trim() !== '') throw refuse('The code is given by the system — name the ledger and pick its group.');
  return onDb(db, entity, async (handle) => addAccountOn(handle, entity, ledgerInput, preread));
}
/** addAccount's work inside the shop's transaction: validate, take the next free code, insert, log, and keep the caller's pre-read chart current */
async function addAccountOn(handle, entity, ledgerInput, preread) {
  const chart = await prereadOr(preread, 'chart', () => booksStore.accounts(handle, entity));
  const group = groupForNewLedger(chart, ledgerInput);
  const { name, text } = ledgerNameAndSourceCode(ledgerInput, chart);
  const setting = await prereadOr(preread, 'setting', () => settingOf(handle, entity));
  const code = freeCodeUnder(packOf(setting), chart, group, name);
  const shape = { code, name, parent_id: group.account_id, is_group: false, nature: group.nature, role: null, tally_group: group.tally_group, sch3_line: group.sch3_line, saft_grouping: group.saft_grouping }; /* the ledger row, written and then kept in the caller's chart */
  const id = await booksStore.insertAccount(handle, entity, Object.assign({}, shape, { by: ledgerInput.by, source_code: text || null, source_tax_code: ledgerInput.source_tax_code || null }));
  await booksStore.logChange(handle, entity, {
    by: ledgerInput.by,
    table_name: 'ledger_account',
    row_id: id,
    field: 'created',
    new: code + ' ' + name + (text ? ' (was ' + text + ')' : '')
  });
  const written = text ? await require('./schema').hasColumn('ledger_account', 'source_code') : null;
  if (preread && preread.chart) preread.chart.push(Object.assign({ account_id: id }, shape, { active: true, source_code: written ? text : null }));
  return addedLedgerAnswer({ id, code, name }, text, written);
}
/** what the caller already read (the move-in importer hands in its chart and setting, so 80 ledgers are one read) or else one read of our own */
async function prereadOr(preread, key, read) {
  return (preread && preread[key]) || (await read());
}
/** the answer of addAccount: the new ledger, and (when a source code was given) whether this database could keep it (before b302 it cannot) */
function addedLedgerAnswer({ id, code, name }, text, written) {
  return Object.assign({ ok: true, account_id: id, code, name }, text ? { source_code: written ? text : null, source_code_written: !!written } : {});
}
/** the group a new ledger goes under, refused in words when none is picked or it is Suspense's (the one rule on who touches Suspense names its ledger: lib/books-suspense) */
function groupForNewLedger(chart, ledgerInput) {
  const group = chart.find((x) => String(x.account_id) === String(ledgerInput.parent_id) && x.is_group);
  if (!group) throw refuse('Pick the group this ledger belongs under.');
  if (chart.some((x) => x.role === 'suspense' && String(x.parent_id) === String(group.account_id))) throw refuse('Suspense keeps its one ledger: a bank line is parked in it and cleared out of it, so it takes no other ledger.');
  return group;
}
/** the ledger's name (trimmed, 120 characters) and its kept source code (20), refused in words when the name is empty or the source code is already on another ledger */
function ledgerNameAndSourceCode(ledgerInput, chart) {
  const name = String(ledgerInput.name || '')
    .trim()
    .slice(0, 120);
  if (!name) throw refuse('A ledger needs a name.');
  const text = ledgerInput.source_code == null ? '' : String(ledgerInput.source_code).trim().slice(0, 20);
  if (text) {
    const held = chart.find((x) => x.source_code && String(x.source_code).toUpperCase() === text.toUpperCase());
    if (held) throw refuse('Code ' + text + ' is already on ledger ' + held.code + ' ' + held.name + ' — a code clash.');
  }
  return { name, text };
}
/** the next free code under a group (the engine's nextCode), checked by the engine's own withAccounts; refused in words when none is left */
function freeCodeUnder(pack, chart, group, name) {
  const key = (pack.groups || []).find((item) => engines.groupCode(item) === group.code);
  const code = key
    ? engines.packs().nextCode(
        engines.packWith(pack, chart),
        key.code,
        chart.map((x) => x.code).concat(classAt.reservedCodes(pack.country, key.code)) /* the top of the range is kept for a moved ledger's later months (books-class-as-at) */
      )
    : null;
  if (!code) throw refuse('The group "' + group.name + '" has no free code left.');
  try {
    engines.packs().withAccounts(engines.packWith(pack, chart), [{ code, name, group: key.code }]);
  } catch (e) {
    throw refuse(e.message);
  }
  return code;
}

/** the opening rows → CBPosting lines (major units) and, beside them, each row's party, bill reference and due date; a party is named by its number or its id */
function openingLinesOf(rows, byNo, currency) {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const dateGiven = require('./books-period').dateGiven; /* lazily: books-period reads this module (ACC-274: a given day that is not a day is DATE_INVALID, never dropped) */
  const lines = [],
    refs = [];
  for (const [i, openingRow] of rows.entries()) {
    const party = openingRow.party_no
      ? byNo.get(String(openingRow.party_no).toUpperCase())
      : UUID.test(String(openingRow.party_id || ''))
        ? openingRow.party_id
        : undefined;
    if (openingRow.party_no && !party) throw refuse('Row ' + (i + 1) + ': no party numbered ' + openingRow.party_no + '.');
    lines.push({ account: String(openingRow.code), dr: fromMinor(openingRow.dr_minor || 0, currency), cr: fromMinor(openingRow.cr_minor || 0, currency), party }); /* ACC-179: was / 100 */
    refs.push({
      party,
      bill_ref: openingRow.bill_ref ? String(openingRow.bill_ref).slice(0, 60) : null,
      due_date: dateGiven(openingRow.due_date, 'rows[' + i + '].due_date', null),
      bill_date: dateGiven(openingRow.bill_date, 'rows[' + i + '].bill_date', null) /* the bill's own day: the one ageing counts from it when there is no due date */
    });
  }
  return { lines, refs };
}
/** FIN-88: a bill reference is on one row per party inside one opening — a second row with the same (party, bill_ref) is a plain question naming both rows (400) */
function refuseRepeatedBillRefs(refs) {
  const firstRow = new Map();
  refs.forEach((rowRef, index) => {
    if (!rowRef.party || !rowRef.bill_ref) return;
    const key = rowRef.party + '|' + rowRef.bill_ref;
    if (firstRow.has(key)) throw refuse('Row ' + (index + 1) + ': bill ' + rowRef.bill_ref + ' is already on row ' + (firstRow.get(key) + 1) + ' for that party.', 'BOOKS_BAD_REQUEST');
    firstRow.set(key, index);
  });
}
/** FIN-88: a bill reference that is still OPEN for that party in the books is not opened twice (409 BOOKS_CONFLICT, the amount still due named); the open bills are netOpen's, the one due figure */
async function refuseOpenBillRefs(handle, entity, refs) {
  const wanted = refs.filter((rowRef) => rowRef.party && rowRef.bill_ref);
  if (!wanted.length) return;
  const stored = await booksStore.items(handle, entity, Array.from(new Set(wanted.map((rowRef) => rowRef.party))));
  const open = engines.netOpen(stored.map(engines.itemOf)).by_ref;
  const held = wanted.find((rowRef) => open[rowRef.bill_ref] && String(open[rowRef.bill_ref].party) === String(rowRef.party));
  if (!held) return;
  const bill = open[held.bill_ref];
  throw conflict('Bill ' + held.bill_ref + ' is already open for that party with ' + named(bill.outstanding_minor, bill.currency || stored[0].currency) + ' still due — it is not opened a second time.');
}
/**
 * ⭐ ACC-328: THE SAME OPENING POSTED TWICE DOUBLES THE BOOKS (Dr cash 100000 / Cr capital 100000 twice = 200000, the trial balance still balanced, nothing flagged).
 * Refused 409 BOOKS_CONFLICT when the shop already holds, on that day, an opening that was not reversed with the same money: code + party + debit + credit of
 * every line, the Suspense 2900 line the engine adds NOT counted (the incoming rows never carry it; a move-in trial balance that does not balance is exactly that case).
 * A DIFFERENT opening on the same day is allowed (move-in posts a trial balance, open receivables and open payables as three period-0 entries on one date).
 * The day is locked first (lib/xact-lock, opening|<day>) so two posts at once cannot both read "none". One reader: store.ledgerLines.
 */
async function refuseOpeningTwice(handle, entity, openingDay, lines, rows, chart) {
  await booksStore.lockOpening(handle, entity, openingDay);
  const suspense = chart.find((item) => item.role === 'suspense');
  const key = (code, party, debit, credit) => [code, party || '', Number(debit) || 0, Number(credit) || 0].join('|');
  const want = rows.map((row, index) => key(String(row.code), lines[index].party, row.dr_minor, row.cr_minor)).sort().join(';');
  const kept = (await booksStore.ledgerLines(handle, entity, openingDay, openingDay)).filter((line) => line.is_opening && !line.reverses_entry_id && !line.reversed_by);
  const byEntry = new Map();
  for (const line of kept) {
    if (suspense && String(line.code) === String(suspense.code)) continue;
    byEntry.set(line.entry_id, (byEntry.get(line.entry_id) || []).concat(key(String(line.code), line.party_id, line.dr_minor, line.cr_minor)));
  }
  for (const [entryId, keys] of byEntry) {
    if (keys.sort().join(';') !== want) continue;
    const found = kept.find((line) => line.entry_id === entryId);
    throw conflict('These opening balances were already posted on ' + openingDay + ' as ' + found.entry_no + '. To change them, reverse that entry first.');
  }
}
/**
 * ⭐ l16 (opening balances page): an opening dated in a year that is CARRIED from the year before would be counted twice, the carry already fills its period 0
 * (yearBalances; never stored). A year is carried when an earlier year holds any balance row. Refused in words; the first year, and a shop's only year, pass.
 */
async function refuseCarriedYearOpening(handle, entity, openingDay, pack) {
  const year = engines.packs().fiscalYearOf(isoDay(openingDay), pack);
  const earlier = (await booksStore.years(handle, entity)).filter((item) => item < year);
  if (earlier.length) throw refuse(year + ' is carried from ' + earlier[earlier.length - 1] + ' at its year close, so its opening balances cannot be typed. Change the earlier year, or enter them in the first year.', 'OPENING_YEAR_CARRIED');
}
/**
 * AP-F-05: a NEW opening is dated in a month, and a locked month takes no entry — the same refusal a manual journal there gets (the engine's period.postingDate, strict; PERIOD_LOCKED).
 * Reads the stored months, writes nothing (no year is created for a date outside the ledger's years). The move-in preview asks this too.
 */
async function openingMonthGate(handle, entity, setting, date) {
  const day = isoDay(date);
  if (!day || !setting) return;
  const pack = packOf(setting);
  const fiscalYear = engines.packs().fiscalYearOf(day, pack);
  if (!fiscalYear) return;
  const verdict = engines.period().postingDate({ type: 'posting', date: day }, periodsOf([await booksStore.periods(handle, entity, fiscalYear, false)]), { strict: true, pack });
  if (!verdict.ok) throw refuse(verdict.why, verdict.code);
}
/** ⭐ ACC-328 + ACC-329, only when postEntry will WRITE: a retry of the same source_ref replays (duplicate: true, 200) and must meet no refusal */
async function guardNewOpening(handle, entity, setting, opening, lines, rows, chart, refs) {
  const replay = opening.source_ref ? await booksStore.entryBySource(handle, entity, opening.source_ref) : null;
  if (replay || !setting || !setting.enabled) return;
  openingDateGate(setting, opening.date);
  await openingMonthGate(handle, entity, setting, opening.date);
  await refuseCarriedYearOpening(handle, entity, opening.date, packOf(setting));
  await refuseOpeningTwice(handle, entity, isoDay(opening.date), lines, rows, chart);
  await refuseOpenBillRefs(handle, entity, refs || []); /* FIN-88: after the replay answer and the same-rows refusal, so a resend never meets it */
}
/** the opening's rows read once: one amount per row, parties found, the chart, the lines the engine will be handed (postOpening and the page's preview both start here) */
async function prepareOpening(handle, entity, opening, preread) {
  const rows = Array.isArray(opening.rows) ? opening.rows : [];
  if (!rows.length) throw Object.assign(refuse('No rows.', 'BOOKS_BAD_REQUEST'), { status: 400 });
  const badRows = rows.map((item, index) => (Number(item.dr_minor) > 0 === Number(item.cr_minor) > 0 ? index + 1 : 0)).filter(Boolean);
  if (badRows.length) throw refuse('Row ' + badRows.join(', ') + ': one amount — a debit or a credit, not both.', 'BOOKS_BAD_REQUEST');
  const parties = (preread && preread.parties) || (await booksStore.parties(handle, entity));
  const byNo = new Map(parties.filter((item) => item.party_no).map((item) => [String(item.party_no).toUpperCase(), item.party_id]));
  const { lines, refs } = openingLinesOf(rows, byNo, opening.currency);
  /* ACC-260: a row that names its party by id (not by number, which can only find the shop's own) names a party of THIS shop, or it is an unknown id: 404 */
  await mustBeShopParties(handle, entity, { owner: true, lines: rows.filter((item) => !item.party_no && BODY_UUID.test(String(item.party_id || ''))).map((item) => ({ party: String(item.party_id) })) });
  const setting = await settingOf(handle, entity);
  const chart = (preread && preread.chart) || (await booksStore.accounts(handle, entity));
  const sourceRef = opening.client_ref ? 'opening:' + require('./books-input').clientRef(opening.client_ref) : null;
  refuseRepeatedBillRefs(refs);
  const event = { type: 'opening', date: opening.date, currency: opening.currency, lines, line_refs: refs, source_ref: sourceRef, narration: opening.narration || 'Opening balances', by: opening.by };
  return { rows, lines, refs, setting, chart, sourceRef, event };
}
/**
 * ⭐ l16 THE ENGINE'S OWN DIFFERENCE (no write): the entry composeEntry would post, read-only, and what the posting engine had to park in Suspense to make it balance.
 * → { debit_minor, credit_minor, difference_minor (+ = more credit than debit), currency, posting_date }. The one reader: postOpening's require_balanced and the page's preview.
 */
async function openingDifference(handle, entity, event) {
  const composed = await previewEntry(handle, entity, event);
  if (!composed.ok) return { off: true };
  const typed = composed.lines.filter((line) => line.role !== 'suspense');
  const parked = moneyOps.sumMinor(composed.lines.filter((line) => line.role === 'suspense'), composed.posted.currency, (line) => moneyOps.diffMinor(line.cr_minor, line.dr_minor, composed.posted.currency));
  return {
    debit_minor: moneyOps.sumMinor(typed, composed.posted.currency, (line) => line.dr_minor),
    credit_minor: moneyOps.sumMinor(typed, composed.posted.currency, (line) => line.cr_minor),
    difference_minor: parked,
    posting_date: composed.when && composed.when.date,
    currency: composed.posted && composed.posted.currency
  };
}
/**
 * ⭐ IM1 — THE OPENING ENTRY, AS ONE FUNCTION (moved here from routes/books.js POST /opening, unchanged in what it does, so the move-in importer posts a
 * trial balance and the open bills through the SAME door). rows: [{ code, party_no? | party_id?, dr_minor, cr_minor, bill_ref?, due_date? }] → ONE entry,
 * period 0 (is_opening); a party row names its bill (bill_ref) so dues are bill-wise from day one; any difference goes to Suspense 2900.
 * `pre.parties` lets a caller hand in the party list it already read. Answers postEntry's result plus `suspense_minor`.
 * ⭐ l16 `opening.require_balanced`: the page's save — a difference is REFUSED (422, the figure named), never parked in Suspense. Move in and the old callers leave it off.
 */
async function postOpening(handle, entity, opening, preread) {
  const plan = await prepareOpening(handle, entity, opening, preread);
  await guardNewOpening(handle, entity, plan.setting, { date: opening.date, source_ref: plan.sourceRef }, plan.lines, plan.rows, plan.chart, plan.refs);
  const replayed = plan.sourceRef ? await booksStore.entryBySource(handle, entity, plan.sourceRef) : null;
  if (opening.require_balanced && !replayed) {
    const difference = await openingDifference(handle, entity, plan.event);
    if (difference.difference_minor) throw refuse('The opening balances are out by ' + named(Math.abs(difference.difference_minor), difference.currency) + ". Add the owner's equity or fix a line; nothing was saved.", 'OPENING_NOT_BALANCED');
  }
  const posted = await postEntry(handle, entity, plan.event);
  const entry = posted.entry_id ? await booksStore.entry(handle, entity, posted.entry_id) : null;
  const suspense = plan.chart.find((item) => item.role === 'suspense');
  const list = entry && suspense ? entry.lines.filter((item) => String(item.account_id) === String(suspense.account_id)) : [];
  return Object.assign({}, posted, { suspense_minor: moneyOps.sumMinor(list, curOf(plan.setting), (item) => moneyOps.diffMinor(item.cr_minor, item.dr_minor, curOf(plan.setting))) });
}

/**
 * W15-97 · REOPEN NEWEST FIRST (Xero's one lock date, read for months; decided 16 Nov by practice): a locked month opens only when no later month is locked, so opening July can never leave August and September locked behind it
 * (the "July open while Aug/Sep locked" state). Locking is NOT held to oldest-first here: the tax close locks a whole return period's months in one act (books-period.js CLOSE_LOCK_REASON) and an earlier quarter may still be open;
 * the page offers Lock oldest first (periodAdvice) and names the month it waits for. The same sentence the page shows (reopen.why).
 */
async function holdReopenOrder(handle, entity, row, status) {
  if (status !== 'open') return;
  const later = (await booksStore.periods(handle, entity, null)).filter((item) => Number(item.period) >= 1 && (item.fiscal_year + '|' + String(item.period).padStart(2, '0')) > row.fiscal_year + '|' + String(row.period).padStart(2, '0') && isLockedStatus(item.status));
  if (later.length) throw refuse(later.some((item) => item.status === 'hard_locked') ? 'A later month is closed (hard lock), so this one stays locked until the owner opens that month again.' : 'Open the later months first.');
}
/**
 * F4 (batch 1128): a month inside a CLOSED tax period (BAS · VAT201 · GSTR: the return's own record, books-period-lock.closedPeriodOf) is not opened by a plain unlock — a sale posted into it would leave the
 * filed return short with no word said. Opening it again is the explicit amendment (opts.amendTax, the owner's door only; the maker-checker unlock never carries it): the same reason, worded as an amendment, in the
 * change log; the owner then closes the period again. Xero/MYOB lock dates + an amended return, read the same way. Returns the reason to store.
 */
async function holdTaxClose(handle, entity, row, reason, opts) {
  const closed = await require('./books-period-lock').closedPeriodOf(handle, entity, await settingOf(handle, entity), row);
  if (!closed) return reason;
  if (!(opts && opts.amendTax)) throw refuse('This month is in a closed tax period (' + closed.label + '). Opening it means amending that return: say so, give the reason, then close the period again.', 'BOOKS_BAD_REQUEST');
  return 'Tax close amended — ' + String(reason).trim();
}
/** K-F-01: the month's last day against the shop's day, through the ONE period-end check (books-period.refuseUnfinished); month 0 (the opening row) has no days to run */
async function refuseRunningMonth(handle, entity, fiscalYear, period) {
  if (Number(period) < 1) return;
  const shop = await settingOf(handle, entity);
  const range = engines.packs().periodRange(fiscalYear, Number(period), packOf(shop));
  if (range && range.end) require('./books-period').refuseUnfinished('That month', isoDay(range.end), shop);
}
/**
 * AD-F-05: a year the books hold no rows for yet (a PAST year: the shop started its books later) has no months to lock, so every lock answered 404 and its year status could never be met.
 * A year that has STARTED by the shop's day and that the pack knows gets its months created open (ensureYear, the one maker of a year's months, as a posting does), then the lock goes on as for any month.
 * A year not started yet, or none the pack knows, is still "No such month" (nothing is made for a future year by a lock).
 */
async function monthsOfYear(handle, entity, fiscalYear) {
  const have = await booksStore.periods(handle, entity, fiscalYear);
  if (have.length) return have;
  const setting = await settingOf(handle, entity),
    pack = packOf(setting);
  const range = engines.packs().fyRange(fiscalYear, pack);
  const today = require('./books-hooks').dayOf(CLOCK.now(), setting);
  const startDay = range ? isoDay(range.start) : null;
  if (!startDay || !today || startDay > today || Number(startDay.slice(0, 4)) < Number(today.slice(0, 4)) - 31 || engines.packs().fiscalYearOf(startDay, pack) !== fiscalYear) return have; /* the carry's own reach (31 years); the name must be the year the pack itself calls it */
  await ensureYear(handle, entity, fiscalYear, pack);
  return booksStore.periods(handle, entity, fiscalYear);
}
/** lock / unlock a month — soft is reversible with a reason, hard is not (Odoo lock vs hard lock) */
async function setPeriod(db, entity, fiscalYear, period, status, by, reason, opts) {
  return onDb(db, entity, async (handle) => {
    const rows = await monthsOfYear(handle, entity, fiscalYear);
    const row = rows.find((item) => Number(item.period) === Number(period));
    if (!row) throw refuse('No such month.', 'BOOKS_NOT_FOUND');
    if (row.status === 'hard_locked') return require('./books-year-reopen').hardLocked(handle, entity, fiscalYear, period, status, by, reason, booksStore, refuse); /* AK-F-03: unlock opens the newest hard-locked month */
    require('./books-year-reopen').refuseUnlockOfOpen(row, status, refuse); /* AU4-07: an unlock of a month that is not locked says so, it does not answer 200 */
    const kept = require('./books-year-reopen').keptReason(status, reason, refuse); reason = kept.text; /* ACC-210: an unlock needs a reason; one trim, one length */
    require('./books-year-reopen').refuseRepeatSoftLock(row, status, opts, refuse); /* AM-F-07: a soft lock pressed again on a soft-locked month would overwrite who, when and why */
    reason = status === 'open' ? await holdTaxClose(handle, entity, row, reason, opts) : require('./books-period-lock').keptClose(status, row, reason); /* F4: a month in a closed tax period opens only as an amendment · ACC-657 */
    if (status !== 'open') await refuseRunningMonth(handle, entity, fiscalYear, period); /* K-F-01: a month still running is not locked */
    await holdReopenOrder(handle, entity, row, status);
    await booksStore.setPeriodStatus(handle, entity, fiscalYear, period, status, by, reason);
    await booksStore.logChange(handle, entity, {
      by,
      table_name: 'fiscal_period',
      row_id: fiscalYear + '/' + period,
      field: 'status',
      old: row.status,
      new: require('./books-reason').joinWords(status, reason)
    });
    return { ok: true, fiscal_year: fiscalYear, period: Number(period), status };
  });
}

/* ═══ the year close ═════════════════════════════════════════════════════════════════════════════════════════════ */

/** the financial year after `fy` */
const nextYearOf = (fiscalYear, pack) => engines.packs().fiscalYearOf(addDays(engines.packs().fyRange(fiscalYear, pack).end, 1), pack);
/* the refusals the books add beside the period engine's — each one stops the close on its own */
const BOOKS_REFUSALS = ['year_not_ended', 'return_open', 'previous_year_open', 'depreciation_not_run'];
/** ACC-204: the refusal that names every tax period of the year not closed yet — the screen branches on its code and opens Tax close with the labels */
/* API-new-1 (l16-accfix): POST /books/gst/close takes the period CODE ('2026-Q1' is Jul–Sep 2026: the code is the calendar year the period starts in plus the pack's own number), never the label, so the refusal carries
   both, in the same order: `periods` the labels (as before), `period_codes` what to send. A pack with no period table yet (AE before its stagger) names the open months and no codes: the close asks the stagger. */
const returnOpenRefusal = (taxState) => {
  const coded = taxState.open_codes && taxState.open_codes.length === taxState.open.length;
  const named = taxState.open.map((label, at) => (coded ? label + ' [' + taxState.open_codes[at] + ']' : label)).join(', ');
  return {
    name: 'return_open',
    code: 'PERIOD_RETURN_OPEN',
    why: 'Close each ' + taxState.short + ' period first — not closed yet: ' + named + '.' + (coded ? '' : ' The tax period is not set yet: give it in Country setup first.'),
    periods: taxState.open,
    period_codes: coded ? taxState.open_codes : []
  };
};
/**
 * ⭐ yearState(handle, entity, fiscalYear) → { fiscal_year, closed, months: [{ period, status }], can_close, refusals[], next } — the engine's own question
 *   (CBPeriod.yearClose) asked of the books as they stand; nothing is written. A refusal is { name, why } in plain words.
 * The trial balance and Suspense are READ from the ledger engine over the year's rows (yearBalances), never typed in.
 * ACC-204 (Athi, 30 Oct 2026): a pack whose return the ledgers close (BAS, VAT201) must have every tax period of the year closed first —
 *   books-period.returnStateFor reads the closes' own records; the refusal `return_open` carries the code and the open labels. IN: unchanged.
 */
async function yearState(handle, entity, fiscalYear, opts) {
  const setting = await settingOf(handle, entity),
    pack = packOf(setting),
    packs = engines.packs();
  const range = packs.fyRange(fiscalYear, pack);
  if (!range) throw refuse('Which financial year? e.g. ' + packs.fiscalYearOf(isoDay(CLOCK.now()), pack) + '.', 'BOOKS_BAD_REQUEST');
  const allRows = await booksStore.periods(handle, entity, null),
    rows = allRows.filter((item) => item.fiscal_year === fiscalYear);
  const periods = periodsOf([rows]);
  const months = rows.filter((item) => Number(item.period) >= 1).map((item) => ({ period: Number(item.period), status: item.status }));
  const closed = months.length >= 12 && months.every((item) => item.status === 'hard_locked'); const outsideOf = (year) => require('./books-start').isOutside(packs.fyRange(year, pack).end, setting); if (!closed && outsideOf(fiscalYear)) return require('./books-year-past').outsideYear(setting, fiscalYear, months, rows, nextYearOf(fiscalYear, pack)); /* MOVEIN-PAST-YEAR-2: handled outside */
  const ledgerContext = await ledgerCtx(handle, entity);
  const closing = engines.period().yearClose({ fiscal_year: fiscalYear, periods, pack: ledgerContext.pack, balances: await yearBalances(handle, entity, fiscalYear, ledgerContext), lines: [], asOf: isoDay(range.end) });
  const refusals = closing.refusals.map((x) => ({ name: x.name, why: x.why }));
  const taxState = await require('./books-period').returnStateFor(handle, entity, setting, fiscalYear, { rows: allRows });
  if (taxState.open.length) refusals.unshift(returnOpenRefusal(taxState));
  const waits = await require('./books-year-waits').yearWaits(handle, entity, setting, fiscalYear, range, { entryBySource: booksStore.entryBySource, markedRows: booksStore.markedRows, now: CLOCK.now(), isoDay }); /* the year's assets and day */
  refusals.unshift(...waits.front);
  refusals.push(...waits.back);
  const last = await booksStore.yearLastEvent(handle, entity, fiscalYear); /* ACC-380: reopened since its last close → closing again */
  const { closing_ok: closingOk, reclosing, relodged, reopened_for: reopenedFor, ...past } = require('./books-year-past').judge(refusals, { last, open: taxState.open, lodged: opts && opts.returnsLodged, closingOk: closing.ok, stopNames: BOOKS_REFUSALS, outside: outsideOf, allRows, fiscalYear, pack, shopDay: waits.shopDay, E: engines, addDays }); /* PAST-YEARS: the older-year order and the owner's word that the returns were lodged */
  return {
    fiscal_year: fiscalYear,
    closed, months,
    can_close: closingOk && !refusals.some((x) => BOOKS_REFUSALS.includes(x.name)),
    ...past, /* can_close_if_lodged · waived */
    reclosing, relodged, reopened_for: reopenedFor, /* ACC-210: the reopen's reason, said again on the new close row */ /* ACC-380: reopened, closing again: the close re-locks the 12 months and with them the tax periods that were closed; relodged = declared lodged before the reopen */
    refusals,
    warnings: opts && opts.warn ? await require('./books-year-reopen').closeWarnings(handle, entity, fiscalYear, { range, chart: ledgerContext.chart, cur: curOf(setting), req: opts.req, shop: setting }) : [], /* YEARCLOSE: named, never a gate */
    next: nextYearOf(fiscalYear, pack),
    carry: closing.carryForward,
    rows
  };
}
/**
 * ⭐ closeYear(db, entity, fiscalYear, by) — POST /year/:fy/close. The period engine decides (every month locked · Suspense nil · trial balance balanced);
 * a refusal comes back NAMED and nothing is written. When it says ok, the year is closed for good: every month and the brought-forward row of
 * `fy` go to hard_locked (a status change, logged — no entry is edited or deleted) and the NEXT year's months are created open, so its
 * period 0 can take opening entries. The next year's opening balances are CBLedger.carryForward's rows — the ones yearBalances already
 * derives for every report, which is why nothing is stored a second time (it would be counted twice, and the nightly check would call it drift).
 * IDEMPOTENT BY FY: a closed year answers { ok, duplicate: true } and changes nothing.
 */
async function closeYear(db, entity, fiscalYear, by, opts) {
  return onDb(db, entity, async (handle) => {
    const state = await yearState(handle, entity, fiscalYear, Object.assign({}, opts, { warn: true }));
    if (state.closed) return require('./books-year-past').closedYearAnswer(handle, entity, fiscalYear, by, state, opts, booksStore);
    if (!state.can_close) return yearPast.closeRefusedAnswer(fiscalYear, state);
    const setting = await settingOf(handle, entity),
      pack = packOf(setting);
    await yearPast.hardLockMonths(booksStore, handle, entity, fiscalYear, by, state);
    await booksStore.logChange(handle, entity, { by, table_name: 'fiscal_period', row_id: fiscalYear, field: 'year_closed', old: 'open', new: require('./books-reason').closeWords(yearPast.yearClosedWords(state), state.reopened_for) });
    await ensureYear(handle, entity, state.next, pack);
    const carry = state.carry || {};
    return {
      ok: true,
      fiscal_year: fiscalYear,
      next: state.next,
      locked: state.rows.length,
      opening: { rows: (carry.rows || []).length, retained_minor: carry.retained_minor, profit_minor: carry.profit_minor, balanced: carry.balanced },
      warnings: state.warnings
    };
  });
}

/** YEARCLOSE: the owner opens the newest closed year (or the last hard-locked month) again, with a reason — lib/books-year-reopen */
/* F4: the tax periods a set-off entry closed stay locked (soft, the close's own reason) through the reopen — read BEFORE the months open, re-stamped after */
const reopenYear = (db, entity, fiscalYear, by, reason) =>
  onDb(db, entity, async (handle) => {
    const lock = require('./books-period-lock'),
      setting = await settingOf(handle, entity),
      closed = await lock.setOffPeriodsOf(handle, entity, setting, fiscalYear);
    const out = await require('./books-year-reopen').reopenYear(handle, entity, fiscalYear, by, reason, booksStore, refuse);
    out.tax_locked = (await lock.relockPeriods(handle, entity, setting, closed, by)).length;
    return out;
  });
const reopenMonth = (db, entity, fiscalYear, period, by, reason) => onDb(db, entity, (handle) => require('./books-year-reopen').reopenMonth(handle, entity, fiscalYear, period, by, reason, booksStore, refuse));

/* ═══ what the ledger engine reads: month rows (with the COMPUTED carryforward) + the open month's lines ════════ */

/**
 * yearBalances(h, entity, fy) → CBLedger balance rows for one year: the stored month rows (period 0 holds any opening
 * entries) + period 0 carried forward from the year before, COMPUTED by CBLedger.carryForward (SAP carryforward; no
 * journal entry, never stored — so a permitted late correction to the old year flows through by itself).
 */
async function yearBalances(handle, entity, fiscalYear, ctx, depth) {
  const ledgerContext = ctx || (await ledgerCtx(handle, entity));
  if (ledgerContext.cache[fiscalYear]) return ledgerContext.cache[fiscalYear];
  const packs = engines.packs();
  const prev = packs.fiscalYearOf(addDays(packs.fyRange(fiscalYear, ledgerContext.pack).start, -1), ledgerContext.pack);
  const hasEarlier = hasEarlierYears(ledgerContext, prev, depth);
  /* 5-YEAR GROWTH (l16-scale, b873): a year's carry kept under its key is READ, not made again from every year before it. The key moves when any earlier year's month rows move,
     so a late correction still flows through; with the table not there yet (or no match) the carry is made below, exactly as before, and kept for the next read. */
  const carryKey = hasEarlier ? await carryKeyOf(handle, entity, fiscalYear, ledgerContext) : null;
  const kept = carryKey ? await booksStore.carryRead(handle, entity, fiscalYear, carryKey) : null;
  if (kept) {
    const ownRows = await yearRowsOf(handle, entity, ledgerContext, fiscalYear);
    ledgerContext.cache[fiscalYear] = ownRows.map(ledgerContext.rowOf).concat(kept.rows);
    return ledgerContext.cache[fiscalYear];
  }
  await readRowsOfYears(handle, entity, ledgerContext, fiscalYear);
  let rows = (await yearRowsOf(handle, entity, ledgerContext, fiscalYear)).map(ledgerContext.rowOf);
  if (hasEarlier) rows = rows.concat(await carriedIn(handle, entity, { fiscalYear, prev, ledgerContext, depth, carryKey }));
  ledgerContext.cache[fiscalYear] = rows;
  return rows;
}
/** is there a year before this one in the shop's books, and is the walk back still under its 30-year depth? */
function hasEarlierYears(ledgerContext, prev, depth) {
  return !!(ledgerContext.years.length && ledgerContext.years[0] <= prev && (depth || 0) < 30);
}
/** the stored month rows of one year: from the once-per-context read when it has the year, else one read of its own */
async function yearRowsOf(handle, entity, ledgerContext, fiscalYear) {
  return (ledgerContext.rowsOf && ledgerContext.rowsOf[fiscalYear]) || (await booksStore.yearRows(handle, entity, fiscalYear));
}
/** PERF1: the month rows of EVERY year a carry walks back through, in ONE read (the shop's years up to the one asked) — it was one trip per year, each
 *  scanning the shop's whole account_balance (its key leads with account, not year; b406 adds the year index). Still computed, never stored. Read once per context. */
async function readRowsOfYears(handle, entity, ledgerContext, fiscalYear) {
  if (ledgerContext.rowsOf) return;
  const want = ledgerContext.years.filter((y) => y <= fiscalYear).slice(-31);
  if (want.indexOf(fiscalYear) < 0) want.push(fiscalYear);
  ledgerContext.rowsOf = {};
  want.forEach((y) => {
    ledgerContext.rowsOf[y] = [];
  });
  (await booksStore.yearRows(handle, entity, want)).forEach((item) => {
    (ledgerContext.rowsOf[item.fiscal_year] = ledgerContext.rowsOf[item.fiscal_year] || []).push(item);
  });
}
/** the period-0 rows a year carries IN from the year before it, made by CBLedger.carryForward (and kept under its key when there is one); Suspense not nil is carried as a row, never refused */
async function carriedIn(handle, entity, { fiscalYear, prev, ledgerContext, depth, carryKey }) {
  const before = await yearBalances(handle, entity, prev, ledgerContext, (depth || 0) + 1);
  const carry = require('./books-carry-help').carryForRead(engines.ledger(), { pack: ledgerContext.pack, balances: before, lines: [], fiscal_year: prev });
  /* a READ never refuses for Suspense: carryForRead carries it as a balance-sheet row (only CLOSING the year is refused, period.yearClose) */
  const carried = carry.rows.map((item) => ({
    fiscal_year: item.fiscal_year,
    period: 0,
    code: item.code,
    party: item.party,
    dr_minor: item.dr_minor,
    cr_minor: item.cr_minor
  }));
  if (carryKey) await booksStore.carryWrite(handle, entity, fiscalYear, carryKey, { rows: carried, retained_minor: carry.retained_minor, profit_minor: carry.profit_minor, currency: ledgerContext.pack.currency });
  return carried;
}
/**
 * 5-YEAR GROWTH (l16-scale, b873) · what `fiscalYear` carries OUT (CBLedger.carryForward's answer): the kept carry of the year after it when its key still matches, else the engine's own answer (and kept, when it is ok).
 * The opening-years strip reads each year's carry-out here, so a read of every year is one stored row each, not one engine pass over every year before it.
 */
async function carryOut(handle, entity, ledgerContext, fiscalYear, balances) {
  const packs = engines.packs(),
    next = packs.fiscalYearOf(addDays(packs.fyRange(fiscalYear, ledgerContext.pack).end, 1), ledgerContext.pack);
  const key = await carryKeyOf(handle, entity, next, ledgerContext);
  const kept = key ? await booksStore.carryRead(handle, entity, next, key) : null;
  if (kept) return { ok: true, rows: kept.rows, retained_minor: kept.retained_minor, profit_minor: kept.profit_minor };
  const carry = require('./books-carry-help').carryForRead(engines.ledger(), { pack: ledgerContext.pack, balances, lines: [], fiscal_year: fiscalYear });
  if (key && carry.ok !== false)
    await booksStore.carryWrite(handle, entity, next, key, { rows: carry.rows.map((item) => ({ fiscal_year: item.fiscal_year, period: 0, code: item.code, party: item.party, dr_minor: item.dr_minor, cr_minor: item.cr_minor })), retained_minor: carry.retained_minor, profit_minor: carry.profit_minor, currency: ledgerContext.pack.currency });
  return carry;
}
/**
 * 5-YEAR GROWTH (l16-scale, b873) · the key a year's carry is kept under: a hash of the previous year's stored month rows (count, Σ Dr, Σ Cr, Σ lines — one grouped read for every year, once per report),
 * the key of the year before THAT, and the pack the carry is made under (country, currency, FY month, the engine pins). Two years with the same key hold the same carry; any change in any earlier year moves every later key.
 * null when it cannot be made (the table is not there yet): the carry is then made from every year, as it always was.
 */
async function carryKeyOf(handle, entity, fiscalYear, ledgerContext) {
  if (!(await require('./schema').hasTable('year_carry'))) return null;
  if (!ledgerContext.carryKeys) ledgerContext.carryKeys = await carryKeysOfYears(handle, entity, ledgerContext);
  /* never a key for a carry made FROM the year that is still being posted into (it would change with every entry and fill the table): that carry is the engine's, made fresh */
  const packsNow = engines.packs();
  const nowYear = packsNow.fiscalYearOf(require('./books-hooks').dayOf(CLOCK.now(), ledgerContext.s), ledgerContext.pack);
  if (packsNow.fiscalYearOf(addDays(packsNow.fyRange(fiscalYear, ledgerContext.pack).start, -1), ledgerContext.pack) >= nowYear) return null;
  const known = ledgerContext.carryKeys.keys[fiscalYear];
  if (known) return known;
  /* a year after the last one holding rows (this year with no entry yet): its key is made the same way from the year before it */
  const { keys, stamps, packKey } = ledgerContext.carryKeys,
    packs = engines.packs(),
    before = packs.fiscalYearOf(addDays(packs.fyRange(fiscalYear, ledgerContext.pack).start, -1), ledgerContext.pack);
  if (!keys[before] && !stamps.has(before)) return null;
  return require('./books-carry-help').carryKeyHash(before, stamps, keys, packKey);
}
/** the carry keys of every year the shop holds (the last 31, oldest first, each built on the one before it), made once per report context */
async function carryKeysOfYears(handle, entity, ledgerContext) {
  const stamps = new Map((await booksStore.yearStamps(handle, entity)).map((item) => [item.fiscal_year, [item.n, item.dr, item.cr, item.lines].join(':')]));
  const pins = require('../engines.lock.json').pins || {},
    pack = ledgerContext.pack;
  const packKey = [pack.country, pack.currency, pack.fy_start_month, pins.ledger, pins['accounts-packs'], pins.period, classAt.stamp(ledgerContext.links)].join('/'); /* a class link moves every kept carry */
  const packs = engines.packs(),
    keys = {};
  let last = null;
  for (const year of require('./books-carry-help').contiguousYears(packs, pack, ledgerContext.years).slice(-31)) {
    const before = packs.fiscalYearOf(addDays(packs.fyRange(year, pack).start, -1), pack);
    keys[year] = require('./books-carry-help').carryKeyHash(before, stamps, keys, packKey);
    last = year;
  }
  return { keys, last, stamps, packKey };
}
/** what a report needs once: the setting, the chart, the pack with that chart, the shop's years and an empty year cache */
async function ledgerCtx(handle, entity) {
  const setting = await settingOf(handle, entity);
  const chart = await require('./books-account-rename').marked(handle, entity, packOf(setting), await booksStore.accounts(handle, entity)), links = classAt.indexOf(await booksStore.reclassLinks(handle, entity)), pack = engines.packWith(packOf(setting), chart.concat(classAt.segmentRows(links, chart))); /* MOVEIN-RECLASS-1: a moved ledger's later months are a second shop ledger in the new group */
  return { s: setting, chart, pack, links, rowOf: (item) => classAt.balanceRow(links, engines.balanceOf(item, booksStore.ZERO), classAt.startOfFn(engines.packs(), pack)), lineOf: (row) => classAt.lineRow(links, engines.lineOf(row)), years: await booksStore.years(handle, entity), cache: {} };
}
const lineRows = async (handle, entity, from, to, party, ctx) => (await booksStore.ledgerLines(handle, entity, from, to, party)).map(ctx.lineOf); /* ctx = the ledger context: a dated class is read ONE way (books-class-as-at) */
/** the first day of the month a date falls in, by the pack's own year */
function monthStart(pack, date) {
  const packs = engines.packs();
  return packs.periodRange(packs.fiscalYearOf(date, pack), packs.periodOf(date, pack), pack).start;
}

/** the last day of the month a date falls in: a read for a day takes its month's lines WHOLE (the engine counts them up to the day), so a month with entries only after the day is not read from its row and refused */
const monthEnd = (pack, date) => { const packs = engines.packs(); return packs.periodRange(packs.fiscalYearOf(date, pack), packs.periodOf(date, pack), pack).end; };
/** the stored rows without the one month a mid-month date reads from its lines */
const withoutMonthRow = (rows, fiscalYear, period) => rows.filter((item) => !(item && item.fiscal_year === fiscalYear && Number(item.period) === Number(period)));
/** CBLedger's input for "as at `asOf`": the year's rows + the lines of asOf's month up to asOf */
async function asAtInput(handle, entity, asOf, ledgerContext, monthLines) {
  const x = ledgerContext || (await ledgerCtx(handle, entity));
  const packs = engines.packs();
  const fiscalYear = packs.fiscalYearOf(asOf, x.pack),
    period = packs.periodOf(asOf, x.pack);
  /* ⚠️ A MID-MONTH DATE READS ITS MONTH FROM LINES ONLY (local walk, 14 Oct). The ledger engine (v1.44.1, H1) takes a month from its LINES when
     any are given and from its ROW when none are — and refuses a row for a mid-month date, because a row is a whole month. A month whose only
     entries come AFTER the date (sale on the 14th, ledger "from the 14th" asks for the 13th) gave no lines and its whole-month row → 422 on every
     ledger, Bank rec, TB/BS as at that day. So on a date that is not its month's end, that month's row is left out: no lines = nothing moved yet. */
  const rows = await yearBalances(handle, entity, fiscalYear, x);
  return { pack: x.pack, balances: monthEnd(x.pack, asOf) === asOf ? rows : withoutMonthRow(rows, fiscalYear, period), lines: monthLines || (await lineRows(handle, entity, monthStart(x.pack, asOf), asOf, undefined, x)), asOf };
}
/** the trial balance as at a date, from the ledger engine over the stored rows; a caller reading TWO days passes the ONE ledgerCtx (the settings, chart and years are read once, the carried years are kept between the two days) */
async function trialBalance(handle, entity, asOf, ledgerContext, monthLines) {
  return engines.ledger().trialBalance(await asAtInput(handle, entity, asOf, ledgerContext, monthLines));
}
/** basis (optional): the shop's entity basis (company · proprietor · partnership …) — a proprietor / partnership then sees ONE Capital account (v1.16.0, presentation only). None → Schedule III as before. */
async function balanceSheet(handle, entity, asOf, basis, ledgerContext, monthLines) {
  const input = await asAtInput(handle, entity, asOf, ledgerContext, monthLines);
  if (basis) input.entity_basis = basis;
  return engines.ledger().balanceSheet(input);
}
/**
 * the shop's entity basis, only when it is KNOWN: a setting `entity_basis` that names one of the pack's entity_bases. Nothing holds it today.
 * TODO(Athi, open decision): where entity_type lives (shop setting at books-enable? the profile?) is NOT decided — never guessed from the PAN.
 * Until then every shop keeps the company / Schedule III grouping.
 */
function entityBasisOf(setting) {
  const basisName = setting && setting.entity_basis ? String(setting.entity_basis) : '';
  return basisName && Object.prototype.hasOwnProperty.call(packOf(setting).entity_bases || {}, basisName) ? basisName : undefined;
}
/** P&L inside one fiscal year: the rows + the lines of the month of `to` and of the day before `from`.
 *  `shared` (ONE-FIGURE, plProfitMonths): { ctx, lines } — the ledger context and the lines of a longer span, read ONCE; the SAME engine call is made on the same inputs, only the lines are cut in memory instead of read again. */
async function profitAndLoss(handle, entity, from, to, shared) {
  const ledgerContext = shared ? shared.ctx : await ledgerCtx(handle, entity);
  const packs = engines.packs();
  const fiscalYear = packs.fiscalYearOf(to, ledgerContext.pack);
  const prev = addDays(from, -1);
  const linesBetween = async (first, last) => (shared ? shared.lines.filter((item) => item.date >= first && item.date <= last) : lineRows(handle, entity, first, last, undefined, ledgerContext));
  const monthOf = async (date) => linesBetween(monthStart(ledgerContext.pack, date), monthEnd(ledgerContext.pack, date));
  const lines = (await monthOf(to)).concat(
    packs.fiscalYearOf(prev, ledgerContext.pack) === fiscalYear && packs.periodOf(prev, ledgerContext.pack) !== packs.periodOf(to, ledgerContext.pack) ? await monthOf(prev) : []
  );
  return engines.ledger().profitAndLoss({ pack: ledgerContext.pack, balances: await yearBalances(handle, entity, fiscalYear, ledgerContext), lines, from, to });
}
/** is { from, to } exactly one period of the pack's calendar (first day to last day)? — then the stored month row answers it, no line is read */
function isWholeMonth(pack, span) {
  const packs = engines.packs(),
    fiscalYear = packs.fiscalYearOf(span.to, pack),
    range = packs.periodRange(fiscalYear, packs.periodOf(span.to, pack), pack);
  return Number(packs.periodOf(span.to, pack)) >= 1 && range.start === span.from && range.end === span.to;
}
/** ONE-FIGURE: the P&L of each month in `spans` ([{ from, to }], each inside one fiscal year) → [P&L] in the same order. One context, and ONE read of the lines per fiscal year (not per month); each month is still profitAndLoss's own engine call. */
async function profitAndLossMonths(handle, entity, spans) {
  if (!spans.length) return [];
  const ctx = await ledgerCtx(handle, entity),
    packs = engines.packs(),
    out = new Array(spans.length),
    byYear = new Map();
  spans.forEach((item, n) => {
    const year = packs.fiscalYearOf(item.to, ctx.pack);
    byYear.set(year, (byYear.get(year) || []).concat(n));
  });
  for (const picks of byYear.values()) {
    const first = picks.map((n) => spans[n].from).sort()[0],
      last = picks.map((n) => spans[n].to).sort().reverse()[0];
    /* 5-YEAR GROWTH (l16-scale): a span that is a WHOLE month (its first day to its last, by the pack's own calendar) is the stored month row itself —
       the engine takes a month from its ROW when no lines are given — so no line is read at all; only a span that ends mid-month still reads its lines */
    const whole = picks.every((n) => isWholeMonth(ctx.pack, spans[n]));
    const shared = { ctx, lines: whole ? [] : await lineRows(handle, entity, monthStart(ctx.pack, addDays(first, -1)), monthEnd(ctx.pack, last), undefined, ctx) };
    for (const n of picks) out[n] = await profitAndLoss(handle, entity, spans[n].from, spans[n].to, shared);
  }
  return out;
}
/** ONE-FIGURE RC12: one party's statement, THE one assembler of the engine's input (the route calls it); `role` names the control account, none = the engine reads the party's own */
async function partyStatement(handle, entity, party, role, from, to) {
  const ledgerContext = await ledgerCtx(handle, entity);
  const packs = engines.packs();
  const account = role ? ledgerContext.chart.find((x) => x.role === role) : null;
  if (role && !account) return null;
  const fiscalYear = packs.fiscalYearOf(from, ledgerContext.pack);
  const rows = await yearBalances(handle, entity, fiscalYear, ledgerContext);
  const before = addDays(from, -1); /* the opening is the balance the day before: mid-month, this party's lines alone say what that month moved */
  const midMonth = packs.fiscalYearOf(before, ledgerContext.pack) === fiscalYear && monthEnd(ledgerContext.pack, before) !== before;
  return engines.ledger().partyStatement({
    pack: ledgerContext.pack,
    balances: midMonth ? withoutMonthRow(rows, fiscalYear, packs.periodOf(before, ledgerContext.pack)) : rows,
    lines: await lineRows(handle, entity, monthStart(ledgerContext.pack, from), to, party, ledgerContext),
    party,
    ...(account ? { code: String(account.code) } : {}),
    from,
    to
  });
}
/** one ledger (any account, or account+party) between two dates: its opening from the rows, then its lines */
async function ledgerOf(handle, entity, account, party, from, to) {
  const ledgerContext = await ledgerCtx(handle, entity);
  const input = await require('./books-tb-series').openingInput(module.exports, handle, entity, from, ledgerContext);
  const balances = engines.ledger().balanceAsAt(input);
  const code = String(account.code);
  const netOf = (codeKey) => (party ? (((balances.parties || {})[codeKey] || {})[party] || { net_minor: 0 }).net_minor : ((balances.accounts || {})[codeKey] || { net_minor: 0 }).net_minor); let open = 0; for (const codeKey of classAt.codesOf(ledgerContext.links, code)) open = moneyOps.addMinor(open, netOf(codeKey), ledgerContext.pack.currency); /* a moved ledger's screen is the whole ledger: its parts added */
  /* ⭐ WX-R2R (2026-10-13): from the year's first day the opening IS period 0 — so period 0's own entries (the shop's opening JV, dated that day)
     are already in it; `period0` tells the reader to leave them out of the lines, or the Cash ledger closed at ₹10,07,689.62 against the
     trial balance's ₹5,07,689.62 (the ₹5,00,000 opening counted twice). */
  /* ⭐ ACC-new-1 (l16 consistency, 15 Nov): a move-in opening dated MID-year (Wattle: 1 Oct, FY from 1 Jul) sits in period 0 too, and the rows read for
     any `from` carry period 0, so from=1 Oct counted the 10,000 in opening_minor AND as a dated line (closing 19,835.00 against the TB's 9,835.00).
     ONE rule: period 0 is the carried opening whatever the from date, never a line. (`first` still picks the carried-rows input above.) */
  return { opening_minor: open, period0: true };
}
/**
 * YE-F-04 · carriedLine(handle, entity, onDate) → what the year's retained-earnings opening IS, named: { computed: true, from_year, to_year, profit_minor (the year before's own profit, P&L rolled in), retained_minor (the whole roll, earlier years' balance included), year_closed } or null for the first year.
 * Per the close design (statements R3) the roll is COMPUTED, never an entry (SAP carryforward), and it happens for a year not yet closed too — the next year's balance sheet needs it; so it is shown as a labelled computed line, not hidden.
 */
async function carriedLine(handle, entity, onDate, ctx) {
  const ledgerContext = ctx || (await ledgerCtx(handle, entity)),
    packs = engines.packs(),
    fiscalYear = packs.fiscalYearOf(onDate, ledgerContext.pack);
  const prev = packs.fiscalYearOf(addDays(packs.fyRange(fiscalYear, ledgerContext.pack).start, -1), ledgerContext.pack);
  if (!ledgerContext.years.length || ledgerContext.years[0] > prev) return null;
  const carry = require('./books-carry-help').carryForRead(engines.ledger(), { pack: ledgerContext.pack, balances: await yearBalances(handle, entity, prev, ledgerContext), lines: [], fiscal_year: prev });
  if (carry.ok === false) return null;
  const months = (await booksStore.periods(handle, entity, prev)).filter((item) => Number(item.period) >= 1);
  return { computed: true, from_year: prev, to_year: fiscalYear, profit_minor: carry.profit_minor, retained_minor: carry.retained_minor, year_closed: months.length >= 12 && months.every((item) => item.status === 'hard_locked') };
}
/** the nightly controls (CBLedger.controls) as at a date */
async function controls(handle, entity, asOf) {
  return engines.ledger().controls(await asAtInput(handle, entity, asOf));
}

const REVERSAL_HELPERS = { typedDate, refuse, isoDay, S: booksStore, E: engines, controlOf, paySide, lockedItems }; /* BB-P1-1: what lib/books-cheque-return.js is handed */
module.exports = { ledgerNameAndSourceCode,
  fyMonthOf, settleOnNamedBill,
  paySide,
  reversalHead, composeEntry, accountOfLine,
  swappedLines,
  previewEntry,
  chartOf,
  nextNosInOrder,
  entityBasisOf,
  voucherOf,
  voucherTypeOfEntry,
  postEntry,
  reverseEntry,
  reversalWhy: require('./books-reason').reversalWhy, /* ACC-210: read through the one reader of the " — " words */
  recordPayment,
  partyOnList,
  knownParty,
  refuse,
  enable, enablePackOf,
  reseedUnposted,
  addAccount,
  postOpening,
  prepareOpening,
  guardNewOpening,
  openingMonthGate,
  openingDifference,
  refuseOpeningTwice,
  refuseCarriedYearOpening,
  openingDateGate,
  ledgerStart,
  setPeriod,
  periodAdvice,
  booksLockLine,
  markBeforeBooks,
  isLockedStatus,
  monthIsOver,
  monthsNotLocked,
  named,
  conflict,
  settingOf,
  ledgerOn,
  ledgerOnBatch,
  packOf,
  curOf,
  controlOf,
  partyItems,
  paymentEvent,
  proposeFor,
  duplicateWarnings,
  warningWords,
  warningTitle,
  excessWarning, openFor, overpaymentWarnings,
  acknowledgements,
  acknowledged,
  previewWords,
  paymentOutcome,
  owesWords,
  adviceMay,
  adviceState,
  adviceBody,
  adviceFor,
  dateWords,
  addDays,
  ensureYear,
  postingDateFor,
  yearState,
  closeYear,
  reopenYear,
  reopenMonth,
  periodsOf,
  balanceRows,
  yearBalances,
  ledgerCtx,
  carryOut,
  asAtInput,
  trialBalance,
  monthStart,
  lineRows,
  balanceSheet,
  profitAndLoss,
  profitAndLossMonths,
  partyStatement,
  ledgerOf,
  carriedLine,
  controls,
  monthStart
};
