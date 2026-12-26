// @stage tested
// @stage-note [CB FINANCE F3] The cash position: today's cash/bank balance, then day by day what comes in (receivable dues by due date,
// @stage-note promised dates, held cheques) and goes out (payable dues, cheques written, the tax return on the pack's own due date) — and the FIRST day it goes below zero.
'use strict';
/**
 * lib/books-cashflow.js — CB FINANCE · CASH POSITION (round F3, CB-FINANCE-PLAN §4). Finance SUGGESTS, the owner decides: nothing here posts.
 *
 * ⭐ REUSE (CLAUDE.md rule 1): the dues are the receivables engine's own rows and sums — CBReceivables.outstanding (what each bill still owes, its due
 *   date, its dispute), fromItems + propose (the oldest-due-first rule, so a cheque in hand covers the bills it will settle instead of counting twice);
 *   the balance is CBLedger.balanceAsAt over books.asAtInput (the input the trial balance reads); GST is books-period.gstPayableAt (gstBalances →
 *   CBPosting.gstSetOff, the set-off the month close posts); promise dates are lib/crm-followups (the open follow-ups Dues raised); the words are
 *   bill-privacy.money and books.dateWords. ONE QUERY PER SOURCE (chart · debtor items · creditor items · cheques · parties · the ledger · follow-ups),
 *   grouped in memory — never a query per party.
 * ⭐ ONE CALCULATION (rule 2): project() is the only place a running balance is worked out. The route shapes; the screen paints it and adds nothing.
 * ⭐ NEW PATHS (rule 4): project() — no engine projects a balance forward by date; read() — gathers the sources; returnDueFor() — WHEN the tax owed falls
 *   due is the pack's own calendar (W1-FIN FIN-R4: gst-returns.dueDate for India's GSTR-3B, periodsFor for the BAS quarters and the FTA staggers — it was
 *   "the 20th" for every country); a date the pack will not guess (AE without its stagger) is null, said in words, never a 28th typed here.
 * ⭐ ONE DUE FIGURE (walk R73/R75/R76, 24 Oct): a bill's open amount is books-engines.netOpen's — net of its allocations and of the party's receipts
 *   on account — the same figure Remind (books.proposeFor due_minor) and the age buckets (/dues) read. The entries that come round (books-recurring
 *   templates) are counted on each due day in the window (recurringLines); `lowest` is always one day's closing figure.
 * OWNS  the cash position (project · read) and the api's ONE major <-> minor pair, toMinor · fromMinor (money.round + money.decimals; ACC-179 folded the copies)
 * FLOW  read() → S.accounts · S.items ×2 · S.cheques · S.parties · B.asAtInput → P.gstPayableAt · returnDueFor · promisesOf · books-recurring.templates → project() → datedSide ×2 · recurringLines · gstLine · the running balance
 * SPLIT     books-cashflow-days (day arithmetic) · -series (the series steps of project) · -recurring (entries that come round) · -opening (drawer/bank split, overdraft) · -return (return calendar)
 * CALLED BY routes/books.js GET /api/books/cashflow (read) · lib/books-payables · books-period · books-engines · home-facts (its helpers) · tests
 * CARD 16-finance/books-cashflow
 * ⚠️ HONEST NUMBERS (cb-design §2): an overdue bill nobody has promised is NOT counted as money coming in — it is named in `uncounted` with its
 *   sentence; a disputed bill is frozen (C4) and not counted either way; a cheque counts on its date (C3: it pays nothing before it clears).
 *   An overdue payable IS counted today — you owe it now. Beyond the horizon nothing is counted and nothing is hidden: `to` says where it stops.
 * ⚠️ NO CLOCK: asOf is passed in (routes/books.js today() = the shop clock, lib/shop-clock).
 */
const engines = require('./books-engines');
const store = require('./books-store');
const moneyOps = require('./books-money-ops'); /* ACC-206: a sum of money figures is the engine's, through this door */
const books = require('./books');
const periods = require('./books-period'), sideItems = require('./books-side-items'); /* sideItems: open documents from today, every row for a past day (shared with Dues) */

const { dayNumber, dayOf } = require('./books-cashflow-days'); /* a date text <-> a day number: no clock, no zone (books-engines.addDays underneath) */
const { recurringLines, recurringOf } = require('./books-cashflow-recurring');
const { splitOpening, overdraftOf, overdraftFigures } = require('./books-cashflow-opening');
const Series = require('./books-cashflow-series'); /* the series steps of project() */
const returnCalendar = require('./books-cashflow-return'); /* the return calendar and the return page's figure: the PACK's, never a day typed here */
/** the ledgers that ARE cash: the roles the India chart (and every pack) posts a receipt or a payment to — Cash · Bank · UPI · Card */
const { CASH_ROLES, POSITION_ROLES } = require('./cash-roles');
const { channelRows, apartFromTransit, transitFigures } = require('./cash-channels'); /* CARDCASH: the cash position by channel */ /* ONE-FIGURE RC9: the one list of cash ledgers */
const HORIZONS = [7, 30, 60, 90];

/** RW3-09: a figure inside a Cash sentence is written the way the page writes every figure: lib/money-words (symbol per currency, the currency's own digits always) */
const money = (minor, currency) => require('./money-words').moneyWords(minor, currency);
/* ⭐ THE API'S ONE major ↔ minor (ACC-179): money.round, then the CURRENCY's own decimals (money.decimals: INR 2 · JPY 0 · KWD 3) — never 100 typed.
   Called by routes/books minorOf · books postOpening · books-manual givenLines · books-hooks · books-period · move-in · finance-terms · pack-words · bill-paper.
   A copy anywhere else is a bug: call these (lazily where the caller is required by this module). */
const moneyModule = () => require('./money');
const stated = (currency) => { if (String(currency || '').trim().toUpperCase() !== 'XXX') return currency; throw Object.assign(new Error('"XXX" means no currency, so an amount in it has no minor unit: state the real currency.'), { code: 'MONEY_CURRENCY_UNKNOWN', status: 422 }); }; /* CUR-10: refused here as the next engine refuses it */
const decimalsOf = (currency) => (moneyModule().decimals ? moneyModule().decimals(stated(currency)) : 2);
const toMinor = (amount, currency) => Math.round(moneyModule().round(Number(amount), stated(currency)) * Math.pow(10, decimalsOf(currency)));
/* minor -> major: the ENGINE's money.toMajor for a listed currency and a whole minor (engines v1.163.0). Only what toMajor refuses keeps its old answer, until Athi rules on refusing it: no currency (2 decimals, counted by money.decimalsShimCount) and a non-whole minor (rounded). minor may arrive as a pg bigint string, so it is read as a Number first. */
const fromMinor = (minor, currency) => {
  const engine = moneyModule(), code = String(stated(currency) || '').trim().toUpperCase(), whole = Number(minor);
  if (engine.isReadableCurrency(code) && Number.isSafeInteger(whole)) return engine.toMajor(whole, code);
  return engine.round(whole / Math.pow(10, decimalsOf(currency)), currency);
};
const nameOf = (names, pid) => {
  const proposal = names && (names.get ? names.get(String(pid)) : names[String(pid)]);
  return (proposal && (proposal.nickname || proposal.name)) || 'a party';
};

/** the credit-days reader a dating asks for, REQUIRED: a missing one is a refusal, never "no days anywhere" (that silent fallback is how the cash view and Dues dated one bill two ways) */
function requiredDaysOf(x) {
  if (typeof x.creditDaysOf !== 'function') throw new Error('datedSide needs x.creditDaysOf (party id -> credit days or null): the one due-date reader is never fed no days (lib/books-due).');
  return x.creditDaysOf;
}
/** R106: a frozen (disputed) bill is not counted but NAMED — its figure in disputed_minor, the bill itself in disputed_bills (Payables lists it so Release has a row) */
function markHeld(uncounted, ref, bill, left, dueRead, currency) {
  uncounted.disputed_minor = moneyOps.addMinor(uncounted.disputed_minor, left, currency);
  uncounted.disputed_bills.push({ ref, party_id: String(bill.party), amount_minor: left, due_date: dueRead.due_date || null, bill_date: bill.date || null }); /* the ONE due reader dates a held bill too (it was bill.due_date || bill.date, a fourth dating) */
}
/** the part of each bill a held cheque will settle: { ref -> minor }, oldest due first, the engine's rule (CBReceivables.propose with a stand-in credit of the cheque's amount), never a second one */
function chequeCover(held, rows, netOpen, x) {
  const cover = Object.create(null), { currency, asOf } = x;
  if (!(held.length && rows.length)) return cover;
  const view = netOpen.view,
    extra = [];
  held.forEach((item) => {
    const proposal = engines.receivables().propose(
      view.debits,
      { id: 'pdc:' + item.payment_id, kind: 'payment', party: String(item.party_id), date: asOf, amount: fromMinor(item.amount_minor, currency), currency: currency },
      { credits: view.credits, allocations: view.allocations.concat(extra) }
    );
    if (!proposal.ok) return;
    proposal.allocations.forEach((entry) => {
      const m = toMinor(entry.amount, currency);
      cover[entry.debit] = (cover[entry.debit] || 0) + m;
      extra.push({ credit: entry.credit, debit: entry.debit, amount: entry.amount });
    });
  });
  return cover;
}
/**
 * ⭐ the dues of ONE side, dated: which open bill is expected on which day, after the held cheques have covered what they will settle.
 *   side 'in' (receivable items + cheques received) · 'out' (payable items + cheques written)
 * → { dated: [{ ref, party_id, amount_minor, date, due_date, bill_date, promised, overdue }], cheques: [{ payment_id, party_id, amount_minor, date, cheque_no, cheque_date }],
 *     uncounted: { overdue_minor, overdue_parties: Set, disputed_minor, disputed_bills: [{ ref, party_id, amount_minor, due_date, bill_date }] } }
 * The oldest-due-first coverage is CBReceivables.propose with a stand-in credit of the cheque's amount (the same way books.proposeFor previews a payment).
 */
function datedSide(side, items, cheques, promises, x) {
  const daysOf = requiredDaysOf(x),
    today = dayNumber(x.asOf);
  const rows = (items || []).filter(Boolean);
  const out = { dated: [], cheques: [], uncounted: { overdue_minor: 0, overdue_parties: new Set(), disputed_minor: 0, disputed_bills: [] } };
  const netOpen = engines.netOpen(rows); /* ⭐ THE ONE DUE FIGURE (R75): each bill net of its allocations AND the party's receipts on account (books-engines.netOpen) */
  const held = (cheques || []).filter((item) => item.direction === (side === 'in' ? 'in' : 'out'));
  const cover = chequeCover(held, rows, netOpen, { currency: x.currency, asOf: x.asOf }); /* a cheque in hand (C3: it pays nothing yet) covers the bills it will settle */
  out.cheques = chequeRows(held, today);
  const ctx = { side, daysOf, today, currency: x.currency, promise: promiseDays(promises, today) };
  Object.keys(netOpen.by_ref).forEach((ref) => {
    const bill = netOpen.by_ref[ref];
    if (bill.kind !== 'bill' || bill.outstanding_minor <= 0) return;
    const left = moneyOps.diffMinor(bill.outstanding_minor, cover[ref] || 0, x.currency);
    if (left > 0) dateBill(out, ref, bill, left, ctx);
  });
  return out;
}
/** the held cheques as the view counts them: on their own day, a cheque dated before today and still in hand expected today */
function chequeRows(held, today) {
  return held.map((item) => {
    const chequeDay = dayNumber(item.cheque_date),
      expected = chequeDay === null || chequeDay < today ? today : chequeDay;
    return { payment_id: item.payment_id, party_id: item.party_id, amount_minor: Number(item.amount_minor), date: dayOf(expected), cheque_no: item.cheque_no || null, cheque_date: item.cheque_date || null };
  });
}
/** a party's promise (the open follow-up Dues raised): the earliest day on or after today → { party_id: day number } */
function promiseDays(promises, today) {
  const promise = Object.create(null);
  (promises || []).forEach((item) => {
    const expected = dayNumber(item.due_day);
    if (expected === null) return;
    const k = String(item.party_id),
      dd = expected < today ? today : expected;
    if (promise[k] == null || dd < promise[k]) promise[k] = dd;
  });
  return promise;
}
/** the day a bill is expected → { expected (a day number), promised } or null when it is overdue and nobody promised (not counted until promised or paid); a payable overdue is owed now */
function expectedOf(side, overdue, dueDay, pid, ctx) {
  if (!overdue) return { expected: dueDay === null ? ctx.today : dueDay, promised: false };
  if (side === 'out') return { expected: ctx.today, promised: false }; /* you owe it now */
  const day = ctx.promise[pid];
  return day == null ? null : { expected: day, promised: true };
}
/** one open bill (its open amount after the cheques) dated into out: held (disputed) · not counted (overdue, nobody promised) · or a dated row. ctx: { side, daysOf, today, promise } */
function dateBill(out, ref, bill, left, ctx) {
  const dueRead = engines.dueOf(bill, ctx.daysOf(bill.party)), dueDay = dayNumber(dueRead.due_date), pid = String(bill.party); /* ACC-412: dueOf is the ONE due-date reader, fed the SAME party credit days Dues ages by (own, else the shop's) */
  if (bill.disputed) return markHeld(out.uncounted, ref, bill, left, dueRead, ctx.currency); /* C4: frozen until the dispute is settled */
  const overdue = dueDay !== null && dueDay < ctx.today,
    when = expectedOf(ctx.side, overdue, dueDay, pid, ctx);
  if (!when) {
    out.uncounted.overdue_minor = moneyOps.addMinor(out.uncounted.overdue_minor, left, ctx.currency);
    out.uncounted.overdue_parties.add(pid);
    return;
  }
  out.dated.push({ ref, party_id: pid, amount_minor: left, date: dayOf(when.expected), due_date: dueRead.due_date || null, bill_date: bill.date || null, no_terms: dueRead.no_terms, promised: when.promised, overdue }); /* bill_date: F4 Payables ages and dates MSME day 45 from it */
}

/**
 * ⭐⭐ project(x) — THE ONE CALCULATION. x: { asOf, days (7|30), currency, opening: [{ role, code, name, balance_minor }], receivable_items, payable_items,
 *   cheques: [{ payment_id, party_id, direction, amount_minor, cheque_no, cheque_date, status }] (the ones still HELD), promises: [{ party_id, due_day }],
 *   gst: { payable_minor, due_date, why } | null, names: Map(party_id → { name, nickname, party_no }),
 *   recurring: recurringOf()'s rows (the entries that come round, counted on each due day in the window — kind recurring_in | recurring_out),
 *   customerDaysOf · supplierDaysOf REQUIRED — the customers' and the suppliers' credit-days readers (finance-terms.creditDaysResolver: own days, else the shop's), the SAME ones Dues ages by, so one bill is overdue or not the same on every screen }
 * → { asOf, days, from, to, currency, opening_minor, drawer_minor, bank_minor, overdraft_minor (the part of a cash ledger that is overdrawn, counted in opening_minor; overdraftOf), overdraft_words | null, in_transit[] · in_transit_minor · headline_includes[] · headline_minor (the settlement groups, apart: never in opening_minor or the forecast), opening[], in_minor, out_minor, closing_minor, lowest: { date, balance_minor },
 *     shortfall: null | { date, short_minor, balance_minor, driver: { kind, ref, name, amount_minor } | null, words }, words,
 *     uncounted: { overdue_in_minor, overdue_parties, disputed_in_minor, disputed_out_minor, words }, gst: { payable_minor, due_date, counted, why } | null,
 *     series: [{ date, in_minor, out_minor, balance_minor, items: [{ kind: due_in | due_out | cheque_in | cheque_out | gst, ref, party_id, name, amount_minor, due_date, promised, overdue, cheque_no }] }] }
 * Every figure is an integer of minor units. The series has one row per day, today first, days long — a quiet day is a row with no items.
 */
function project(x) {
  const currency = require('./country-setup').currencyStated(x.currency),
    asOf = x.asOf,
    days = HORIZONS.indexOf(Number(x.days)) >= 0 ? Number(x.days) : 7;
  const today = dayNumber(asOf);
  if (today === null) throw Object.assign(new Error('The cash position needs asOf as YYYY-MM-DD.'), { code: 'BOOKS_BAD_REQUEST' });
  const tEnd = today + days - 1,
    to = dayOf(tEnd),
    names = x.names || new Map();
  const { opening, in_transit } = apartFromTransit(x.opening), opening_minor = moneyOps.sumMinor(opening, currency, (item) => item.balance_minor);
  const inSide = datedSide('in', x.receivable_items, x.cheques, x.promises, { currency: currency, asOf, creditDaysOf: x.customerDaysOf });
  const outSide = datedSide('out', x.payable_items, x.cheques, [], { currency: currency, asOf, creditDaysOf: x.supplierDaysOf });
  const { byDay, record } = Series.dayRows(today, tEnd, currency);
  Series.dueItems((pid) => nameOf(names, pid), inSide, outSide).forEach(record);
  const taxLine = gstLine(x.gst, today, tEnd, currency),
    gstAmount = taxLine.line;
  require('./books-due').taxItems(taxLine, x.gst, today, dayOf).forEach(record);
  recurringLines(x.recurring, today, tEnd).forEach(record);
  const { series, balance, in_minor, out_minor, shortfall, lowest } = Series.runBalance(byDay, { today, tEnd, asOf, currency }, opening_minor, (short) => shortWords(short, asOf, currency));
  const uncovered = Series.uncountedOf(inSide, outSide, currency, money);
  const words = shortfall ? shortfall.words : 'You stay above zero for the next ' + days + ' days. Lowest ' + money(lowest.balance_minor, currency) + ' on ' + books.dateWords(lowest.date) + '.';
  const shown = { ...splitOpening(opening, currency), ...overdraftFigures(opening, currency), ...transitFigures(in_transit, opening_minor, x.headline_includes, currency) };
  return { asOf, days, from: asOf, to, currency, opening_minor, ...shown, opening, in_minor, out_minor, closing_minor: balance, lowest, shortfall, words, uncounted: uncovered, gst: gstAmount, series };
}
/** FW-30: the ledger's earlier tax split into the returns that are late (their own figure and date) and what no return holds (`other_minor`, never given a date); the parts add up to payable_minor, each return cut to what is left */
function earlierOf(rest, gstRow, currency) {
  const earlier = { payable_minor: rest, before: gstRow.period_start || null, counted: false };
  const bound = require('./books-still-owed').boundByLedger(gstRow.earlier_returns || [], rest, currency), /* the ONE "never more than the ledger owes" rule (the To do's row reads it too) */
    left = bound.left,
    returns = bound.rows.map((item) => ({ period: item.period, label: item.label, due_date: item.due_date, payable_minor: item.payable_minor, overdue: item.overdue }));
  if (returns.length) {
    earlier.returns = returns;
    earlier.overdue_minor = moneyOps.sumMinor(returns.filter((item) => item.overdue), currency, (item) => item.payable_minor);
    earlier.other_minor = left;
  }
  return earlier;
}
/** a day number inside the window today..tEnd (null is outside) */
function inWindow(day, today, tEnd) {
  return day !== null && day >= today && day <= tEnd;
}
/**
 * the tax return's line of the answer and, when its due date falls inside the window, the series item that counts it (kind 'gst' — the one key the
 * screen's FC_KIND knows; `name` is the pack's word: GST · BAS · VAT return). g = read()'s { payable_minor, form, short, due_date, why } (returnDueFor's
 * words and date, gstPayableAt's figure); due_date null (AE without its stagger) is known, said in `why`, and never counted — a forecast dates nothing it cannot.
 */
function gstLine(gstRow, today, tEnd, currency) {
  if (!gstRow) return { line: null, item: null };
  const dueOn = gstRow.due_date || null,
    dueDay = dayNumber(dueOn),
    owed = Number(gstRow.payable_minor || 0),
    split = typeof gstRow.period_minor === 'number'; /* ONE-FIGURE: the return page's figure for the period that holds the day (carried, not re-worked) */
  const payable = split ? require('./books-still-owed').splitByPeriod(owed, gstRow.period_minor, currency).payable : owed, /* what was already paid for the period is in the ledger, not in the return: never more than the ledger owes */
    counted = payable > 0 && inWindow(dueDay, today, tEnd);
  const line = returnCalendar.gstReturnLine(gstRow, { payable, dueOn, counted, split, owed });
  const later = (gstRow.later_due || []).filter((day) => inWindow(dayNumber(day), today, tEnd)); /* named, never counted: those sales are not made yet */
  if (later.length) line.later_due = later;
  /* the rest the ledger owes is from BEFORE that period (an opening balance or earlier periods): its own line, its own words, NO date — never one lump against the later date */
  const leftOver = moneyOps.diffMinor(owed, payable, currency);
  if (split && moneyOps.signMinor(leftOver) > 0) line.earlier = earlierOf(leftOver, gstRow, currency);
  const item = counted
    ? {
        kind: 'gst',
        ref: 'gst:' + dueOn,
        party_id: null,
        name: gstRow.short,
        amount_minor: payable,
        date: dueOn,
        due_date: dueOn,
        promised: false,
        overdue: false,
        cheque_no: null
      }
    : null;
  return { line, item };
}
/** the shortfall line, in shopkeeper words: "On 18 Oct 2026 you will be ₹12,400 short: Sri Traders' ₹30,000 is due that day." (a return: ": BAS of A$5,000 is due that day.") */
function shortWords(summary, asOf, currency) {
  const when = summary.date === asOf ? 'Today you are ' : 'On ' + books.dateWords(summary.date) + ' you will be ';
  const driver = summary.driver,
    person = !driver
      ? ''
      : driver.kind === 'gst'
        ? ': ' + driver.name + ' of ' + money(driver.amount_minor, currency) + ' is due that day.'
        : driver.kind === 'cheque_out'
          ? ': your cheque of ' + money(driver.amount_minor, currency) + ' to ' + driver.name + ' is dated that day.'
          : ': ' + driver.name + (/s$/i.test(driver.name) ? '’ ' : '’s ') + money(driver.amount_minor, currency) + ' is due that day.';
  return when + money(summary.short_minor, currency) + ' short' + (person || '.');
}

/* ── the reader: one query per source, then project() ──────────────────────────────────────────────────────────── */
/** the open follow-ups Dues raised (the promise a collector took down) — none before b276 ran, never a 500 */
async function promisesOf(db, entity) {
  const followups = require('./crm-followups');
  try {
    if (!(await followups.migrated(db))) return [];
    return (await followups.list(db, entity, { done: 0 }))
      .filter((item) => item.source === 'dues' && item.due_day && !item.done_at)
      .map((item) => ({ party_id: item.party_id, due_day: item.due_day }));
  } catch (e) {
    if (e && e.code === 'CRM_NOT_MIGRATED') return [];
    throw e;
  }
}
/** a held cheque row from the store -> the cash view's cheque item (the amount as a number, the date as YYYY-MM-DD, a missing status is "received") */
function chequeRow(item) {
  return {
    payment_id: item.payment_id,
    party_id: item.party_id,
    direction: item.direction,
    amount_minor: Number(item.amount_minor),
    cheque_no: item.cheque_no || null,
    cheque_date: engines.ymd(item.cheque_date),
    status: item.status || 'received'
  };
}
/** project()'s tax INPUT row: what the ledgers owe in all (gstRow), the return page's own figure for the period that holds the day (heldPeriod: its total, start and for a BAS its GST 1A − 1B), the due date and form (dueDay), the earlier returns */
function gstAmountOf(gstRow, heldPeriod, dueDay, earlier) {
  const period = heldPeriod || {};
  return {
    payable_minor: gstRow.payable_minor,
    period_minor: period.payable_minor,
    period_start: period.start,
    period_gst_minor: period.gst_minor,
    period_net_minor: period.net_minor,
    earlier_returns: earlier,
    form: dueDay.form,
    short: dueDay.short,
    line_label: dueDay.line_label,
    later_due: dueDay.later_due,
    period_label: dueDay.period_label,
    due_date: dueDay.due_date,
    why: gstRow.why || dueDay.why
  };
}
/** do the ledgers owe tax from BEFORE the period the line holds? (gstLine's own split) — when they do not, no earlier return is read at all */
const owesBefore = (gstRow, heldPeriod, currency) => moneyOps.signMinor(require('./books-still-owed').splitByPeriod(Number(gstRow.payable_minor || 0), heldPeriod.payable_minor, currency).rest) > 0;
/**
 * read(h, entity, s,{ asOf, days }) → project()'s answer for this shop. s = the books setting (req.books). Reads only.
 * Trips: chart 1 · debtor OPEN items 1 · creditor OPEN items 1 (from today; every row for a past day) · cheques 1 · parties 1 · the ledger as at asOf (asAtInput: setting · chart · years · year rows · the month's lines)
 * · follow-ups (migrated? · list · its two party reads · the shop's country). Nothing per party. The return's due date is the pack's calendar in memory (no trip).
 */
async function read(db, entity, settings, query) {
  const asOf = query.asOf,
    pack = books.packOf(settings),
    currency = pack.currency;
  const chart = await store.accounts(db, entity);
  const acct = (role) => chart.find((item) => item.role === role);
  const debtors = acct('debtors'), cred = acct('creditors');
  /* SPEED (1129): the ONE chooser (books-side-items): from today the OPEN documents with no day cut-off, a past day every row (a bill paid since was open then); two folds had left this call on openItems alone */
  const receivable_items = debtors ? (await sideItems.read(db, entity, settings, asOf, debtors.account_id, false)).map(engines.itemOf) : [];
  const payable_items = cred ? (await sideItems.read(db, entity, settings, asOf, cred.account_id, false)).map(engines.itemOf) : [];
  const held = (await store.cheques(db, entity, false, 500)).map(chequeRow);
  const names = new Map();
  (await store.parties(db, entity)).forEach((item) => names.set(String(item.party_id), item));
  const input = await books.asAtInput(db, entity, asOf);
  const balance = periods.balancesOf(engines.ledger().balanceAsAt(input), input.pack);
  const opening = channelRows(balance.accounts, currency, pack.chart.kinds);
  const gstRow = await periods.gstPayableAt(db, entity, settings, asOf, balance);
  const promises = await promisesOf(db, entity);
  const recurring = (await require('./books-recurring').templates(db, entity)).map((template) => recurringOf(template, currency)).filter(Boolean);
  /* MONEY-01 A1: the return that falls due NEXT is a FINISHED period's (CTY-80: the month that holds today is never due inside it). When that period owes something its figure and its date are the answer; when it owes nothing
     (or its page cannot be read) the period that holds the day stands, as before: its accrual is dated at its own return. */
  const { dueDay, heldPeriod, earlier } = await require('./books-credit-waits').withKeptReads(db, async () => { /* SPEED: the returns of this one view read the books' lines once, not once per period */
    const figure = await returnCalendar.nextReturnFigure(db, entity, settings, pack, asOf);
    return { dueDay: figure.dueDay, heldPeriod: figure.heldPeriod, earlier: figure.heldPeriod && owesBefore(gstRow, figure.heldPeriod, currency) ? await returnCalendar.earlierReturns(db, entity, settings, pack, asOf, figure.heldPeriod.start) : [] };
  });
  /* ONE-FIGURE: gstAmount is project()'s INPUT row. payable_minor = what the ledgers owe in all (gstPayableAt); period_minor / period_start = the return page's own figure for the period that holds the day
     (periods.taxReturn → payable_minor, and that period's first day), carried and never re-worked. gstLine then answers payable_minor = min(period_minor, ledger), and gst.earlier = { payable_minor, before, counted:false }
     for the rest (an opening balance or earlier periods: no due date is invented). The ANSWER's keys: payable_minor · due_date · counted · why · form · short · earlier? — period_minor / period_start never leave. */
  const gstAmount = gstAmountOf(gstRow, heldPeriod, dueDay, earlier); /* the set-off's refusal first (then payable 0), else the date's */
  const headline_includes = (await require('./policy').get(entity) || {}).cash_headline_includes; /* the owner's choice of which figure leads (policy-books): the three figures are always all returned */
  const financeTerms = require('./finance-terms'); /* lazy: finance-terms reads toMinor from this module */
  const customerDaysOf = await financeTerms.creditDaysResolver(db, entity, 'customer'), supplierDaysOf = await financeTerms.creditDaysResolver(db, entity, 'supplier'); /* the SAME readers Dues ages by: one trip each, never per party */
  return project({ headline_includes, asOf, days: query.days, currency: currency, opening, receivable_items, payable_items, cheques: held, promises, gst: gstAmount, names, recurring, customerDaysOf, supplierDaysOf });
}

module.exports = {
  project,
  channelRows, /* the channel rows, for tests */
  read,
  datedSide,
  returnDueFor: returnCalendar.returnDueFor,
  returnWords: returnCalendar.returnWords,
  gstLine,
  shortWords,
  CASH_ROLES,
  POSITION_ROLES,
  HORIZONS,
  BAS_DEFAULT_FREQUENCY: returnCalendar.BAS_DEFAULT_FREQUENCY,
  day: dayNumber,
  ymd: dayOf,
  toMinor,
  fromMinor
}; /* day · ymd · toMinor · fromMinor: F4 Payables reuses them, never a second copy */
module.exports.gstLine = gstLine; /* the ONE reader of the tax owed shown on the Dashboard, the Cash view and the To do (docs/one-figure/gst-owed-overview.json) */
module.exports.overdraftOf = overdraftOf; /* the ONE reader of the cash view's overdraft (docs/one-figure/cash-overdraft.json) */
