// @stage tested
// OWNS  the period-end entries: closing stock · depreciation · accruals · the tax set-off and payment (gst/close · gst/pay, country-first) · the return read · year close.
// CALLED BY routes/books.js (the period-end routes).
// FLOW  route → the period's ledgers read → the pack's heads and words → one transaction of entries → the answer
// CARD 16-finance/month-and-year-end
// @stage-note [BOOKS v2] The owner's period-end entries (engines v1.14-v1.16): asset register, depreciation, closing stock, GST close and
// @stage-note challan, loans, accruals, contra. Every entry is BUILT BY THE POSTING ENGINE and written by postEntry; this file reads, asks, and shapes.
'use strict';
const CLOCK = require('./shop-clock');
/**
 * lib/books-period.js — WHAT routes/books.js ASKS FOR AT A PERIOD END (PLAN "App wiring needed later"; year-book §9 gaps 1 and 4).
 *
 * ⭐ ONE CALCULATION. depreciationFor, gstSetOff, the closing-stock difference, the accrual's sides, the contra, the loan and
 *   the disposal are the posting engine's (lib/posting.js, adopted). Nothing here computes a line, a rate or a set-off: it
 *   READS the books (balanceAsAt) and the register, HANDS the engine what it asks for, and posts what the engine answers.
 * ⭐ COMPUTE ONCE, THEN READ (Athi, 2026-10-02): the figures a route shows are the engine's answer for the entry it posts.
 * ⭐ A CORRECTION ADDS A RECORD (DECISIONS, Books v2): nothing here edits an entry; a reversal is its own entry.
 * ⚠️ WHO MADE IT DECIDES THE SERIES (DECISIONS, voucher numbering): what a PERSON keys in — an asset, a disposal, a loan, an instalment, an
 *   accrual, a contra, a challan — goes through postEntry with `owner: true`, so its number is MJ/<fy>/<n> and the voucher TYPE beside it
 *   is whatever the engine's voucherTypeOf says for { manual: true } (Contra, Journal, Payment, Receipt, Purchase). What the ENGINE works out
 *   from the books — the year's depreciation, the month's GST set-off, the closing-stock difference, an accrual's reversal — is the system's
 *   JV/<fy>/<n> (the owner only presses the button). `strict_date: true`: a date typed into a locked month is REFUSED (PERIOD_LOCKED), never moved.
 * ⭐ A SECOND TAP NEVER POSTS TWICE: every entry carries a source_ref (the client_ref, or a natural key — the year's depreciation,
 *   the month's GST close, the challan number); postEntry answers a repeat with the FIRST entry and duplicate: true.
 */
const books = require('./books');
const engines = require('./books-engines'); const moneyOps = require('./books-money-ops'); const Money = require('./money'); /* the engine's own strict minor helpers: a blank, a fraction or a second currency REFUSES (MONEY-01 A19: a blank reads 0 only where the line says so) */ const remit = require('./books-remit-heads'); /* W-32: the AU remit heads (PAYG withholding) and what a BAS owes */
const store = require('./books-store');
const pageLimit = require('./page-limit');
const Assets = require('./books-assets');
const { shopChargesTax, heldAnswersInto, markNilRun, redoRef, optionsWithNeed, needsAnswer } = require('./books-period-state'); /* the year-close helpers (split out: this file's size row may not grow) */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/* CX2: a year is named the way its PACK names it — '2026-27' (IN · AU, a split year), '2026' (AE, the calendar year); India's answers unchanged */
const fyAsk = (pack) => askRefusal('Which financial year? e.g. ' + engines.packs().fyLabel(2026, pack) + '.');
const fyOk = (fiscalYear, pack) => /^\d{4}(-\d{2})?$/.test(fiscalYear) && engines.packs().fyLabel(Number(fiscalYear.slice(0, 4)), pack) === fiscalYear;
const askRefusal = (reason) => {
  const e = new Error(reason);
  e.code = 'BOOKS_BAD_REQUEST';
  e.status = 400;
  return e;
};
const NEEDS_BALANCE_MONTH = 'RETURN_PERIOD_NEEDS_BALANCE_MONTH'; /* W-48: a 6-monthly NZ shop has no stored balance month (Athi's open decision): read paths say needs, the lodge/close action refuses with this code */
const { notesOf, withPickers, noReturnRefusal, namedPeriod } = require('./books-return-notes'); /* the return answer's notes and the VAT201 pickers (split out of this file) */
const refuse = (reason, code) => Object.assign(new Error(reason), { code: code || 'BOOKS_REFUSED', refused: true });
/* the shop's day, from the one reader the writer uses (typedDate), so a stubbed clock moves both */
const today = (shop) => CLOCK.today(shop); /* the shop's day; unstated → UTC (books-hooks.zoneOf), never India */
/* major ↔ minor: the api's ONE pair (books-cashflow toMinor · fromMinor — money.round and the currency's own decimals), lazy: that module reads this one (ACC-179 fold) */
const toMinor = (rupees, currency) => require('./books-cashflow').toMinor(rupees, currency);
const toRupees = (minor, currency) => require('./books-cashflow').fromMinor(minor, currency);
const withEntity = (e, fn) => require('../db').withEntity(e, fn);
/** the amount as typed, in minor units: `<key>_minor` (a JSON NUMBER, a whole one: true was 1, "1e3" was 1000, 100.5 was rounded, FIN-54; anything else is NaN) or the rupees in `<key>`; null when neither was sent */
function minorTyped(body, key, currency, options) {
  const sentMinor = body[key + '_minor'];
  if (sentMinor != null && sentMinor !== '') return typeof sentMinor === 'number' ? sentMinor : NaN;
  if (body[key] != null && body[key] !== '') return toMinor(require('./books-input').majorOnly(body[key], key, currency, options.plain), currency);
  return null;
}
/** an amount in minor units (`<key>_minor`) or rupees (`<key>`) → a positive integer of minor units, else a plain question */
function amountOf(body, key, currency, opt) {
  const options = opt || {},
    minor = minorTyped(body, key, currency, options);
  if (minor == null) {
    if (options.optional) return null;
    throw askRefusal(options.ask || 'How much?');
  }
  if (!Number.isInteger(minor) || minor < 0 || (minor === 0 && !options.zero)) throw askRefusal(options.ask || 'The amount must be above nothing.');
  return minor;
}
/* FIN-103 / ACC-333: the years the books can hold. A day is read through the shop's zone and its next day is built from it (books-hooks.dayBounds); year 0001 and
   9999 answer "Invalid time value" there (a 500). 1900–2100 is a trading life with a century of room. A day outside it is not a day the books hold:
   refused by name, never clamped. */
const YEAR_FIRST = 1900;
const YEAR_LAST = 2100;
/** a real calendar day written YYYY-MM-DD (2026-02-30 is not one) in a year the books hold: the shape alone let it through to a database 22008 or a RangeError */
const isCalendarDay = (text) => {
  if (!DATE.test(text)) return false;
  const [year, month, dayOfMonth] = text.split('-').map(Number);
  if (year < YEAR_FIRST || year > YEAR_LAST) return false;
  const moment = new Date(Date.UTC(year, month - 1, dayOfMonth)); /* the parts read back unchanged only for a real day (no private date reader: natdef-guard) */
  return moment.getUTCFullYear() === year && moment.getUTCMonth() === month - 1 && moment.getUTCDate() === dayOfMonth;
};
/**
 * ACC-274: THE one reader of a date a caller may send (routes/books.js dateQ and dateOf below both come here).
 * `field` is the name the caller used; a query reader that does not know it passes null and refusalOf finds it by the value given.
 * ABSENT (undefined · null · '') → the fallback; GIVEN but not a real YYYY-MM-DD day (03/10/2026 · 2026-02-30) → 400 DATE_INVALID naming the field.
 * A date-time is refused in words ('send the day only'), never cut to its first ten characters: a day near midnight could land on the wrong date once the zone was dropped.
 */
function dateGiven(value, field, fallback) {
  if (value == null || value === '') return fallback;
  const text = String(value);
  if (isCalendarDay(text)) return text;
  throw Object.assign(askRefusal(/^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ]/.test(text) ? 'Send the date only, YYYY-MM-DD, with no time or zone.' : 'Which date? Use YYYY-MM-DD.'), { code: 'DATE_INVALID', field, given: text });
}
/**
 * ACC-333 / ACC-334: THE one reader of a month a caller may send (tax-copy.monthBounds, so /api/tax/ledger and /api/tax/gstr, come here).
 * ABSENT (undefined · null · '') → the fallback; GIVEN but not YYYY-MM naming a real month of a year the books hold
 * (abc · 2026-13 · 2026-02-30 · 0001-01 · 9999-12) → 400 DATE_INVALID naming the field, never the fallback. The year range is dateGiven's, by going through isCalendarDay.
 */
function monthGiven(value, field, fallback) {
  if (value == null || value === '') return fallback;
  const text = String(value);
  if (/^\d{4}-\d{2}$/.test(text) && isCalendarDay(text + '-01')) return text;
  throw Object.assign(askRefusal('Which month? Use YYYY-MM, like 2026-10.'), { code: 'DATE_INVALID', field, given: text });
}
function dateOf(body, key, dflt) {
  const field = key || 'date'; if (require('./books-input').sentEmpty(body, field)) throw Object.assign(askRefusal('Send the date, YYYY-MM-DD'), { code: 'DATE_INVALID', field, given: body[field] }); /* GOR-12 */
  const value = dateGiven(body[field], field, dflt);
  if (!value) throw askRefusal('Which date? Use YYYY-MM-DD.');
  return value;
}
const refOf = (body) => require('./books-input').clientRef(body.client_ref); /* over 80 → 422, never cut */

/**
 * the one door every entry here goes through — ON THE CALLER'S HANDLE (M2, PAY-FIX): the asset / depreciation entry and the register
 * row commit together or not at all. `handle` null = a caller holding no transaction (a loan, an accrual, a contra): postEntry opens its own.
 */
function postOwn(handle, entity, event, by, system, natural) {
  const posting = Object.assign({}, event, { owner: !system, strict_date: true, by });
  /* AX-F-02: a CLIENT-keyed ref meeting a stored entry with another journal is 409 EVENT_REF_REUSED (the one compare, books-event-guard.onSeen), like the events door.
     A door keyed by the shop's own natural key (a year's depreciation, a month's GST close or payment) passes `natural`; the default is guarded, so a new door cannot forget */
  const opts = natural ? undefined : require('./books-event-guard').guardOf(entity, posting);
  return books.postEntry(handle, entity, posting, opts);
}

/* ── reading the books through the engine ─────────────────────────────────────────────────────────────────────── */
/** the books as at a date: { accounts[code], byRole[role] } from CBLedger.balanceAsAt — never summed here */
async function balancesAt(handle, entity, asOf) {
  const asAt = await books.asAtInput(handle, entity, asOf);
  return balancesOf(engines.ledger().balanceAsAt(asAt), asAt.pack);
}
/** the engine's balanceAsAt answer shaped { accounts, byRole, pack } — F3 (lib/books-cashflow) reads the ledger ONCE and hands it in here, so there is no second read */
function balancesOf(answer, pack) {
  const byRole = {};
  Object.keys((answer && answer.accounts) || {}).forEach((item) => {
    const account = answer.accounts[item];
    if (account.role) byRole[account.role] = account;
  });
  return { accounts: (answer && answer.accounts) || {}, byRole, pack };
}
const netOf = (balances, role) => (balances.byRole[role] ? Number(balances.byRole[role].net_minor) : 0);

/** the month a date falls in must be open — the engine-side question is postingDateFor's, so the refusal is the same sentence */
async function mustBeOpen(handle, entity, shop, date) {
  await books.postingDateFor(handle, entity, date, books.packOf(shop), false, true, shop);
}
function periodDates(shop, fiscalYear, period) {
  if (!fyOk(String(fiscalYear || ''), books.packOf(shop))) throw fyAsk(books.packOf(shop));
  const monthNo = Number(period);
  if (!Number.isInteger(monthNo) || monthNo < 1 || monthNo > 12) throw askRefusal('Which month of the year? 1 to 12.');
  const range = engines.packs().periodRange(fiscalYear, monthNo, books.packOf(shop));
  if (!range) throw askRefusal('That financial year or month is not one the books know.');
  return range;
}

/* ═══ 1. the asset register ═══════════════════════════════════════════════════════════════════════════════════════ */
/** ACC-300: THE payment-mode list — the keys of the shop's country pack (chart.paymentModes, the pack's order), never a list typed here. A cheque is left out because it posts when it CLEARS (C3);
 *  a path that records one (POST /payments, which keeps the cheque as a status row until it clears) asks for the variant { cheque: true } — the same function, not a second list. */
const modesOf = (shop, options) => Object.keys((books.packOf(shop).chart || {}).paymentModes || {}).filter((mode) => mode !== 'cheque' || (options && options.cheque === true));
/** the modes as the refusals say them: "cash, bank, upi or card" */
const modeList = (modes) => (modes.length > 1 ? modes.slice(0, -1).join(', ') + ' or ' + modes[modes.length - 1] : modes.join(''));
function classOf(shop, name) {
  const list = books.packOf(shop).asset_classes || [];
  const found = list.find((x) => x.class === name);
  if (!found) throw askRefusal('Which kind of asset? ' + list.map((x) => x.class).join(', ') + '.');
  return found;
}

/**
 * the register's terms for each asset (F-34): the class's life (the pack's), the method in words, and the rate the ENGINE works it at this year (read from the schedule's engine call —
 * never worked out here; null when the engine has nothing to say, e.g. no asset in use yet). → a function: asset row → { method, life_years, rate_pct }
 */
/** the plan's rows read for the register: the rate the engine works each asset class at this year, and each asset's method and need to choose; empty when the engine has nothing to say (no asset in use yet) */
async function registerRates(handle, entity, shop, asOf, pack) {
  const fiscalYear = engines.packs().fiscalYearOf(asOf, pack),
    range = fiscalYear ? engines.packs().fyRange(fiscalYear, pack) : null;
  const none = { byClass: new Map(), byAsset: new Map() };
  if (!range) return none;
  const through = asOf > range.end ? range.end : asOf < range.start ? range.start : asOf;
  try {
    const plan = await depreciationPlan(handle, entity, shop, { fiscalYear, range, through });
    return { byClass: new Map(plan.rows.map((item) => [item.asset_class, item.rate_pct])), byAsset: new Map(plan.rows.map((item) => [item.asset_id, item])) };
  } catch (err) {
    if (!err.refused) throw err;
    return none;
  }
}
/** each asset's own method as the engine resolved it (the person's choice, or the one a one-method basis has), and whether the owner still has to choose — never a pack default (REQ rule 6) */
async function registerTerms(handle, entity, shop, asOf) {
  const pack = books.packOf(shop),
    rates = await registerRates(handle, entity, shop, asOf, pack),
    chosen = (await Assets.methods(handle, entity)) || new Map(),
    ruleCode = ((pack.entity_bases || {})[basisFor(shop, pack).basis] || {}).basis || null; /* a basis with no method to choose is shown by its rule (Income-tax WDV): the pack's own word, never a method picked for the person */
  return (item) => {
    const classDef = (pack.asset_classes || []).find((x) => x.class === item.asset_class) || {},
      row = rates.byAsset.get(item.asset_id);
    return {
      method: (row ? row.method : chosen.get(item.asset_id)) || (row && row.needs_method ? null : ruleCode),
      needs_method: !!(row && row.needs_method),
      life_years: classDef.life == null ? null : classDef.life,
      rate_pct: rates.byClass.has(item.asset_class) ? rates.byClass.get(item.asset_class) : null
    };
  };
}

/** GET /assets — the register, each asset's written-down value, and the books' own figure beside it */
async function listAssets(entity, shop, asOf) {
  const AssetSale = require('./books-asset-sale'), sale_tax = await AssetSale.saleTaxWord(entity, shop); /* ACC-620: before the handle: it reads on its own */
  return withEntity(entity, async (handle) => {
    await Assets.need(handle, entity);
    const rows = await AssetSale.withSaleTax(handle, entity, shop, await Assets.list(handle, entity));
    const currency = books.curOf(shop);
    const live = rows.filter((item) => !item.disposed_on);
    const terms = await registerTerms(handle, entity, shop, asOf);
    const assets = rows.map((item) => Object.assign({}, item, terms(item), { wdv_minor: item.disposed_on ? 0 : Money.diffMinor(item.cost_minor, item.accumulated_minor, currency) }));
    const balances = await balancesAt(handle, entity, asOf);
    const byClass = new Map();
    for (const a of live) byClass.set(a.asset_class, (byClass.get(a.asset_class) || []).concat(a));
    const by = new Map(Array.from(byClass, ([name, list]) => [name, { asset_class: name, count: list.length, cost_minor: Money.sumMinor(list, currency, (x) => x.cost_minor), accumulated_minor: Money.sumMinor(list, currency, (x) => x.accumulated_minor) }]));
    const net_block = Array.from(by.values()).map((item) => {
      const classDef = classOf(shop, item.asset_class);
      /* the books' own figures for the class, read through balanceAsAt: cost is a debit, accumulated depreciation a credit */
      const led_cost = netOf(balances, classDef.cost_role),
        led_acc = -netOf(balances, classDef.acc_role);
      return Object.assign({}, item, {
        wdv_minor: Money.diffMinor(item.cost_minor, item.accumulated_minor, currency),
        ledger_cost_minor: led_cost,
        ledger_accumulated_minor: led_acc,
        ledger_wdv_minor: Money.diffMinor(led_cost, led_acc, currency),
        agrees: Money.diffMinor(led_cost, item.cost_minor, currency) === 0 && Money.diffMinor(led_acc, item.accumulated_minor, currency) === 0
      });
    });
    return { currency: currency, asOf, sale_tax, assets, net_block, total_wdv_minor: moneyOps.sumMinor(net_block, currency, (item) => item.wdv_minor) };
  });
}

/**
 * the asset's price as the TAX step reads it (F-34): with a `bill` (the expense door's shape: supplier tax number, price_includes_tax, lines with a rate) the tax engine splits it —
 * cost = the taxable part, the input tax is claimed on the purchase; without one the whole price is the cost at no tax, as before. → { cost, by_rate, total }
 */
function assetPrice(shop, body, currency, credit) {
  if (!body.bill || typeof body.bill !== 'object') {
    const cost = amountOf(body, 'cost', currency, { ask: 'What did it cost?' });
    return { cost, by_rate: [{ rate: 0, taxable: toRupees(cost, currency), cgst: 0, sgst: 0, igst: 0 }], total: cost };
  }
  const M = require('./books-manual'),
    invoice = M.taxedInvoice({ s: shop }, body.bill, currency, { taxed: M.claimsTax(body.bill, credit), what: 'the asset bill', taxWhy: 'claim' });
  const heads = require('./tax-lines').heads(invoice);
  return { cost: toMinor(heads.taxable, currency), by_rate: require('./books-hooks').byRateOf(invoice).rows, total: toMinor(heads.total, currency) };
}
/** how an asset was paid, or the supplier it is owed to → { payMode, party }; a plain question when neither is given */
function assetPayer(shop, body) {
  const payMode = body.how == null ? '' : String(body.how), party = body.party_id || body.party || null;
  if (!party && modesOf(shop).indexOf(payMode) < 0) throw askRefusal('How was it paid? ' + modeList(modesOf(shop)) + ' — or name the supplier it is owed to.');
  return { payMode, party };
}
/** a hand-added asset's bill as asked for, checked in words: name, class, price, the day bought and put to use, how it was paid or who is owed (POST /assets) */
function newAssetInput(shop, body, currency, credit) {
  const name = String(body.name || '').trim().slice(0, 120);
  if (!name) throw askRefusal('What is the asset called?');
  const assetClass = classOf(shop, String(body.class || body.asset_class || '')), price = assetPrice(shop, body, currency, credit);
  const date = dateOf(body, 'date', today(shop)), putToUse = dateOf(body, 'put_to_use', date);
  if (putToUse < date) throw askRefusal('It cannot be put to use before it was bought.');
  return Object.assign({ name, assetClass, price, date, putToUse }, assetPayer(shop, body));
}
/** POST /assets — one added by hand: the engine's purchase_bill, accepted as an asset (cost to the class's PPE ledger, the tax on it claimed when a bill is given), then the row */
async function addAsset(entity, shop, body, by) {
  if (body.existing === true) return addExistingAsset(entity, shop, body, by);
  const currency = books.curOf(shop);
  const billTax = require('./books-manual-bill-tax'), x = { entity, s: shop }; /* ACC-593: the shop's registration decides the claim */
  const { name, assetClass, price, date, putToUse, payMode, party } = newAssetInput(shop, body, currency, body.bill ? (await billTax.noCreditOf(x)).input_credit : undefined);
  const ref = refOf(body),
    method = chosenAtCreate(shop, body);
  return withEntity(entity, async (handle) => {
    await Assets.need(handle, entity);
    const event = {
      type: 'purchase_bill', accept: 'asset', asset_class: assetClass.class, date, currency, ref: name, by_rate: price.by_rate,
      paid: party ? {} : { [payMode]: toRupees(price.total, currency) }, narration: 'Asset bought: ' + name, source_ref: ref ? 'asset:' + ref : null
    };
    if (party) event.party = String(party);
    Object.assign(event, await billTax.noCreditOf(x, event)); /* nobody said, and the bill carries tax: asked here, before anything is written */
    const posted = await postOwn(handle, entity, event, by);
    if (!posted.ok) return posted;
    const row = await Assets.add(handle, entity, {
      name,
      asset_class: assetClass.class,
      cost_minor: billTax.assetCostMinor(event, price, currency),
      currency: currency,
      put_to_use: putToUse,
      purchased_on: date,
      source_entry_id: posted.entry_id,
      by
    });
    return Object.assign({}, posted, { asset: await newAssetAnswer(handle, entity, row, method, currency) });
  });
}
/** an existing asset as asked for, checked: name, class, cost, depreciation so far, the day bought and put to use (both before the books began) */
function existingAssetInput(shop, body) {
  const currency = books.curOf(shop),
    pack = books.packOf(shop);
  const name = String(body.name || '').trim().slice(0, 120);
  if (!name) throw askRefusal('What is the asset called?');
  const assetClass = classOf(shop, String(body.class || body.asset_class || ''));
  const cost = amountOf(body, 'cost', currency, { ask: 'What did it cost?' });
  const accumulated = amountOf(body, 'accumulated', currency, { optional: true, zero: true, ask: 'How much depreciation has it had so far?' }) || 0;
  if (accumulated > cost) throw askRefusal('The depreciation so far cannot be more than what it cost.');
  const { bought, first, putToUse } = existingAssetDays(shop, pack, body);
  return { currency, name, assetClass, cost, accumulated, bought, first, putToUse };
}
/** the two days of an existing asset, each before the books began: the day bought and the day put to use (asked in that order) */
function existingAssetDays(shop, pack, body) {
  const bought = dateOf(body, 'date');
  const first = books.ledgerStart(shop, pack);
  if (!first || bought >= first) throw askRefusal('This asset was bought on or after ' + (first || 'the day the books began') + '. Add it as a purchase (leave out "existing").');
  const putToUse = dateOf(body, 'put_to_use', bought);
  if (putToUse < bought || putToUse >= first) throw askRefusal('It was put to use on or after it was bought, and before ' + first + '.');
  return { bought, first, putToUse };
}
/**
 * POST /assets { existing: true, name, class, cost, accumulated?, date (the purchase day, before the books began), put_to_use?, client_ref } (F-32) — an asset the shop owned BEFORE the ledger:
 * ONE opening entry (Dr the class's cost ledger · Cr its accumulated-depreciation ledger, the difference to Suspense 2900 as every opening) on the ledger's first day, and the register row
 * carrying the cost, the purchase day and the depreciation so far. No bank, no tax: nothing is bought today. Xero's "add existing asset".
 */
async function addExistingAsset(entity, shop, body, by) {
  const { currency, name, assetClass, cost, accumulated, bought, first, putToUse } = existingAssetInput(shop, body);
  const ref = refOf(body),
    method = chosenAtCreate(shop, body);
  return withEntity(entity, async (handle) => {
    await Assets.need(handle, entity);
    const chart = await books.chartOf(handle, entity);
    const rows = [{ code: chart.byRole.get(assetClass.cost_role).code, dr_minor: cost }];
    if (accumulated) rows.push({ code: chart.byRole.get(assetClass.acc_role).code, cr_minor: accumulated });
    const posted = await books.postOpening(handle, entity, {
      rows,
      date: first,
      currency,
      client_ref: ref ? 'asset-existing:' + ref : null,
      narration: 'Existing asset: ' + name,
      by
    });
    if (!posted.ok) return posted;
    const row = await Assets.add(handle, entity, {
      name,
      asset_class: assetClass.class,
      cost_minor: cost,
      accumulated_minor: accumulated,
      currency,
      put_to_use: putToUse,
      purchased_on: bought,
      source_entry_id: posted.entry_id,
      by
    });
    return Object.assign({}, posted, { asset: await newAssetAnswer(handle, entity, row, method, currency) });
  });
}
/** POST /assets/:id/dispose — the engine's asset_disposal: accumulated and cost off, the balance a profit or a loss on sale */
async function disposeAsset(entity, shop, id, body, by) {
  const currency = books.curOf(shop);
  const date = dateOf(body, 'date', today(shop));
  const proceeds = amountOf(body, 'proceeds', currency, { optional: true, zero: true, ask: 'What did it fetch?' }) || 0;
  const payMode = body.into == null ? (proceeds ? 'bank' : 'cash') : String(body.into);
  if (proceeds && modesOf(shop).indexOf(payMode) < 0 && !body.party_id) throw askRefusal('Where did the money come in? ' + modeList(modesOf(shop)) + '.');
  const AssetSale = require('./books-asset-sale');
  return withEntity(entity, async (handle) => {
    await Assets.need(handle, entity);
    const asset = await Assets.get(handle, entity, id);
    if (!asset) {
      const e = new Error('No such asset.');
      e.code = 'BOOKS_NOT_FOUND';
      throw e;
    }
    if (asset.disposed_on) return { ok: true, duplicate: true, asset: asset, entry_id: asset.disposal_entry_id };
    if (date < asset.put_to_use) throw askRefusal('It cannot be disposed of before it was put to use (' + asset.put_to_use + ').');
    /* a REVERSED disposal does not close the door (its register row was cleared): the redo is its own entry, as depreciation's is (source_ref is unique) */
    const earlier = await store.entriesBySourceBase(handle, entity, 'asset-dispose:' + asset.asset_id);
    const disposeRef = earlier.length ? 'asset-dispose:' + asset.asset_id + ':r' + (earlier.length + 1) : 'asset-dispose:' + asset.asset_id;
    const sale = await AssetSale.taxOfSale(entity, shop, body, { fetched: proceeds, saleDay: date, name: asset.name }); /* ACC-620 */
    const event = AssetSale.eventOf(asset, sale, { date, fetched: proceeds, source_ref: disposeRef });
    if (body.party_id) event.party = String(body.party_id);
    else if (proceeds) event.into = payMode;
    const posted = await postOwn(handle, entity, event, by);
    if (!posted.ok) return posted;
    await Assets.markDisposed(handle, entity, asset.asset_id, date, posted.entry_id, proceeds);
    return Object.assign({}, posted, AssetSale.answerOf(asset, sale), { asset: Object.assign({}, asset, { proceeds_tax_minor: sale.tax_minor, disposed_on: date, disposal_entry_id: posted.entry_id, proceeds_minor: proceeds, wdv_minor: 0 }) });
  });
}

/** the depreciation the register already holds for this year: what its runs have charged since the year began (0 for another year's runs) */
const chargedIn = (item, fiscalYear) => (item.last_dep_fy === fiscalYear ? item.fy_charged_minor || 0 : 0);
/** one register row as the engine's depreciationFor asks for it: cost, the day put to use, the opening WDV (cost less the depreciation at the START of the year) when bought before it, the sale when disposed */
function engineAsset(item, range, fiscalYear, method) {
  const asset = { id: item.asset_id, class: item.asset_class, cost: toRupees(item.cost_minor, item.currency), put_to_use: item.put_to_use };
  if (method) asset.method = method; /* the person's choice for THIS asset (b923); an asset without one is the engine's to ask for (needs_method), never ours to fill */
  if (item.put_to_use < range.start) asset.opening_wdv = toRupees(Money.diffMinor(item.cost_minor, Money.diffMinor(item.accumulated_minor, chargedIn(item, fiscalYear), item.currency), item.currency), item.currency);
  if (item.disposed_on) asset.sold = { proceeds: toRupees(Money.diffMinor(item.proceeds_minor || 0, item.proceeds_tax_minor || 0, item.currency), item.currency) }; /* ACC-620: what it was sold for, before tax */
  return asset;
}
/* the basis's name in words. ⚠️ A pack carries the basis CODE (depreciation.entityBases) but no label yet — engines request queued (CX2): `depreciation.bases[code].label` */
const BASIS_WORDS = {
  it_act_wdv: 'Income-tax Act written-down value',
  schedule_ii: 'Companies Act Schedule II',
  div40: 'Division 40 effective life, ITAA 1997',
  ias16: 'IAS 16 useful life'
};
const basisWord = (code) => BASIS_WORDS[code] || String(code || "the pack's basis");
/* ═══ 2. depreciation ═════════════════════════════════════════════════════════════════════════════════════════════ */
/** the entity basis and the sentence that says which one was used (never guessed from a PAN): { known, basis, note } */
function basisFor(shop, pack) {
  const known = books.entityBasisOf(shop);
  /* CX2 (A5): the default is the pack's own one-owner entity (IN proprietor · AU sole_trader · AE sole_establishment — the first non-company basis it lists),
     and the note names that pack's basis — never India's Income-tax Act for an Australian or Emirati shop */
  const bases = pack.entity_bases || {},
    basis = known || Object.keys(bases).find((item) => item !== 'company') || Object.keys(bases)[0] || 'proprietor';
  const note = known
    ? null
    : 'The entity type is not set for this shop yet, so depreciation was worked as a ' +
      String(basis).replace(/_/g, ' ') +
      ' (' +
      basisWord((bases[basis] || {}).basis) +
      '). Set books.entity_basis to change it.';
  return { known, basis, note };
}
/** the fiscal year and the day it is worked to ("through", default the year end): { fiscalYear, range, through } — a plain question when either is not one the books know */
function yearAndThrough(shop, body) {
  const fiscalYear = String(body.fy || ''),
    pack = books.packOf(shop);
  if (!fyOk(fiscalYear, pack)) throw fyAsk(pack);
  const range = engines.packs().fyRange(fiscalYear, pack);
  if (!range) throw askRefusal('That financial year is not one the books know.');
  const through = body.through == null ? range.end : dateOf(body, 'through');
  if (through < range.start || through > range.end) throw askRefusal('"through" must be a day inside ' + fiscalYear + ' (' + range.start + ' to ' + range.end + ').');
  return { fiscalYear, range, through };
}
/**
 * ⭐ THE ONE PLAN — what the register and the ENGINE say each asset has depreciated to `through`, and what is still to post (schedule and run both read it, so they cannot disagree).
 * The engine's depreciationFor gives the year-to-date charge per asset (its `through`); this subtracts what the register says earlier runs of the year already charged. Nothing else is computed.
 * → { rows: [{ asset_id, name, asset_class, put_to_use, cost_minor, rate_pct, ytd_minor, posted_minor, due_minor, wdv_after_minor }], by_class: [{ class, due_minor }], basis_rule, event }
 */
async function depreciationPlan(handle, entity, shop, when) {
  const { fiscalYear, range, through } = when,
    pack = books.packOf(shop),
    currency = books.curOf(shop),
    basis = basisFor(shop, pack);
  const held = depParts().heldAssets(await require('./books-asset-sale').withSaleTax(handle, entity, shop, await Assets.list(handle, entity)), pack, basis.basis, when);
  const head = { fy: fiscalYear, through, needs_method: [], recommendation: null, entity_basis: basis.basis, basis_assumed: !basis.known, entity_note: basis.note, rows: [], by_class: [], event: null };
  if (!held.length) return head;
  const chosenBy = await Assets.methods(handle, entity); /* b923: null while the column is not there */
  const depreciation = depParts().askEngine(when, basis.basis, pack, held, chosenBy, engineAsset);
  if (!depreciation.ok) throw refuse(depreciation.why);
  const needs = new Set((depreciation.needs_method || []).map(String));
  if (needs.size && chosenBy === null) throw Assets.methodsWaiting(); /* the column of b923 is missing: loud, never a silent "0 due" */
  const optionsOf = new Map((((depreciation.recommendation || {}).by_asset) || []).map((item) => [String(item.id), item]));
  head.needs_method = Array.from(needs);
  head.recommendation = depreciation.recommendation || null;
  const rateOf = new Map(depreciation.by_class.map((item) => [item.class, item.rate]));
  const ytdOf = new Map(depreciation.by_asset.map((item) => [String(item.id), toMinor(item.amount, currency)]));
  head.basis_rule = depreciation.basis;
  const worked = { rateOf, ytdOf, needs, optionsOf, fiscalYear, chargedIn, currency };
  head.rows = held.map((item) => depParts().planRowOf(item, worked));
  head.by_class = classDue(head.rows, currency);
  head.event = dueEvent(head, currency, depreciation.basis);
  return head;
}
/** what is due per class, in minor units, in the order the classes were met */
function classDue(rows, currency) {
  const by = new Map();
  rows.forEach((item) => by.set(item.asset_class, { rate_pct: item.rate_pct, due_minor: Money.addMinor(by.has(item.asset_class) ? by.get(item.asset_class).due_minor : 0, item.due_minor, currency) }));
  return Array.from(by, ([name, figure]) => ({ class: name, rate_pct: figure.rate_pct, due_minor: figure.due_minor }));
}
/** the depreciation entry for what is due — the engine's own event shape (type depreciation · by_class), null when nothing is due */
function dueEvent(plan, currency, basisRule) {
  const lines = plan.by_class.filter((item) => item.due_minor > 0).map((item) => ({ class: item.class, amount: toRupees(item.due_minor, currency) }));
  return lines.length ? { type: 'depreciation', ref: 'DEP-' + plan.fy + '-' + plan.through, date: plan.through, currency, basis: basisRule, by_class: lines } : null;
}
/** GET /depreciation/schedule?fy&through — the depreciation to a day, per asset and per class, posting nothing (the preview, any day of the year) */
async function depreciationSchedule(entity, shop, query) {
  const when = yearAndThrough(shop, { fy: query.fy, through: query.through });
  return withEntity(entity, async (handle) => {
    await Assets.need(handle, entity);
    const plan = await depreciationPlan(handle, entity, shop, when);
    const total = moneyOps.sumMinor(plan.by_class, books.curOf(shop), (item) => item.due_minor);
    return {
      ok: true,
      currency: books.curOf(shop),
      fy: plan.fy,
      through: plan.through,
      needs_method: plan.needs_method,
      recommendation: plan.recommendation,
      entity_basis: plan.entity_basis,
      basis_assumed: plan.basis_assumed,
      entity_note: plan.entity_note,
      basis_rule: plan.basis_rule || null,
      assets: plan.rows,
      by_class: plan.by_class,
      total_due_minor: total
    };
  });
}
/**
 * POST /depreciation/run { fy, through? } — the plan's DUE amount as ONE entry dated `through` (a month end, or the year end when left out). The same day again is a duplicate (source_ref per day);
 * a later run posts only what the earlier ones did not, so the year's runs add up to the figure the engine gives for the year. A reversal is the books' own reversal door.
 * ⚠️ The entity basis is Athi's OPEN decision: books.entity_basis if the shop has it, else the pack's one-owner entity — and the answer SAYS which and why (basis_assumed).
 */
async function runDepreciation(entity, shop, body, by) {
  const when = yearAndThrough(shop, body), { fiscalYear, range, through } = when,
    baseRef = 'depreciation:' + fiscalYear + (through === range.end ? '' : ':' + through),
    basis = basisFor(shop, books.packOf(shop)),
    same = { fy: fiscalYear, entity_basis: basis.basis, basis_assumed: !basis.known, entity_note: basis.note };
  return withEntity(entity, async (handle) => {
    await Assets.need(handle, entity);
    /* the year's own entry (a year-end run, or one made before monthly runs existed) closes the year for this door */
    const mine = await store.entriesBySourceBase(handle, entity, baseRef),
      yearly = through === range.end ? [] : await store.entriesBySourceBase(handle, entity, 'depreciation:' + fiscalYear);
    const seen = mine.concat(yearly).find((entry) => !entry.reversed); /* a REVERSED run does not close the door: it can be made again */
    /* ⭐ "already run" is the PLAN's answer (nothing is due), never the ref's: an earlier run that left an unchosen asset out, or an asset chosen since, leaves a charge due that posts under its own supplementary ref */
    const turn = await depParts().runTurn(handle, entity, shop, when, { baseRef, mine, seen, body }, depDeps());
    if (turn.duplicate) return Object.assign(turn.duplicate, same);
    const { again, source_ref } = turn;
    const plan = again || (await depreciationPlan(handle, entity, shop, when));
    const currency = books.curOf(shop);
    /* the answer keeps the shape the run has always had (class · rate · amount; asset · class · amount, in major units) and adds the day it was worked to */
    const report = depParts().runReport(plan, through, currency, same, toRupees);
    await markNilRun(handle, entity, by, source_ref, { plan, through, range, fiscalYear }); /* F3 LEFT (1128): the year close reads this as "depreciation run" */
    if (!plan.event) return Object.assign(report, { ok: true, nothing_to_post: true, why: depParts().nothingDueWords(plan, through, fiscalYear) });
    await mustBeOpen(handle, entity, shop, through);
    const event = Object.assign({}, plan.event, { narration: 'Depreciation ' + fiscalYear + ' to ' + through + ' (' + plan.basis_rule + ')', source_ref });
    const posted = await postOwn(handle, entity, event, by, true, true);
    if (!posted.ok || posted.duplicate) return Object.assign({}, report, posted); /* a repeat that raced past the check above: the register is moved by the FIRST run only */
    for (const a of plan.rows.filter((item) => item.due_minor > 0)) await Assets.addDepreciation(handle, entity, a.asset_id, a.due_minor, fiscalYear, source_ref);
    return Object.assign({ ok: true }, report, posted);
  });
}
/** what the depreciation helper modules need from this file (one reader of each, never a copy) */
const depDeps = () => ({ withEntity, postOwn, basisFor, today, refuse, askRefusal, modeList, toRupees, toMinor, redoRef, notYetWords, depreciationPlan });
const depParts = () => require('./books-dep-parts');
/** POST /assets/:id/method — a person chooses one asset's method; refused once anything is posted (lib/books-dep-parts) */
const setAssetMethod = (entity, shop, id, body) => depParts().setAssetMethod(entity, shop, id, body, depDeps());
/** the assets the year still waits on a method for (year close) */
const methodsToChoose = (handle, entity, shop, fiscalYear, range) => depParts().methodsToChoose(handle, entity, shop, fiscalYear, range, depDeps());
/** the method named when adding an asset, checked before anything posts */
const chosenAtCreate = (shop, body) => depParts().chosenAtCreate(shop, body, depDeps());
const newAssetAnswer = (handle, entity, row, method, currency) => depParts().newAssetAnswer(handle, entity, row, method, currency);
/** GET /assets/:id/missed-years — the years an asset was never depreciated for, worked by the engine oldest first; posts nothing */
const previewMissedYears = (entity, shop, assetId) => require('./books-missed-years').preview(entity, shop, assetId, depDeps());
/** POST /assets/:id/missed-years { years } — post exactly the years the preview showed, one entry each, dated in the first open period */
const postMissedYears = (entity, shop, assetId, body, by) => require('./books-missed-years').post(entity, shop, assetId, body, by, depDeps());
/** the sentence for a run asked ahead of today: the year-end run waits for the year end, a typed day says it has not come */
const notYetWords = (body, fiscalYear, range, through) =>
  body.through == null
    ? 'Depreciation for ' + fiscalYear + ' is posted at the year end (' + range.end + ') or after — the year has not ended. To post what the year has charged so far, give "through": a day up to today.'
    : 'That day (' + through + ') has not come yet.';

/* ═══ 3. closing stock ════════════════════════════════════════════════════════════════════════════════════════════ */
/** POST /closing-stock { date, value_minor, nrv_minor?, method } — only the DIFFERENCE from the books posts (the engine reads `book`)
 *  method 'manual' — the owner types the value · 'automatic' (T1-INV) — valued from the shop's OWN stock ledger as at the end of `date` */
async function closingStock(entity, shop, body, by) {
  const currency = books.curOf(shop);
  const date = dateOf(body, 'date');
  const mode = body.method == null ? 'manual' : String(body.method);
  if (mode !== 'manual' && mode !== 'automatic')
    throw askRefusal("How is the closing stock found? 'manual' (you enter the value) or 'automatic' (valued from the stock ledger).");
  let value = mode === 'manual' ? amountOf(body, 'value', currency, { zero: true, ask: 'What is the stock on hand worth?' }) : null;
  const netRealisable = amountOf(body, 'nrv', currency, { optional: true, zero: true });
  const ref = refOf(body);
  return withEntity(entity, async (handle) => {
    const ledger = mode === 'automatic' ? await require('./books-stock-value').ledgerValue(handle, entity, shop, date, refuse) : null;
    if (ledger) value = toMinor(ledger.value, currency);
    const balances = await balancesAt(handle, entity, date);
    const book = netOf(balances, 'stock');
    /* ⚠️ the ENGINE's mode stays 'manual' (it is handed the value) until engines posting.js closing_stock accepts 'automatic' with a
       supplied amount — engines are serial and this round does not own them; the difference is still the engine's ONE calculation */
    const event = {
      type: 'closing_stock',
      mode: 'manual',
      date,
      currency: currency,
      book: toRupees(book, currency),
      method: body.cost_formula || (ledger ? 'weighted_average' : undefined),
      narration: 'Closing stock ' + date + (ledger ? ' · from the stock ledger' : ''),
      source_ref: ref ? 'stock:' + ref : null
    };
    if (netRealisable != null) {
      event.cost = toRupees(value, currency);
      event.nrv = toRupees(netRealisable, currency);
    } else event.amount = toRupees(value, currency);
    const posted = await postOwn(handle, entity, event, by, true);
    return Object.assign({ book_minor: book }, ledger ? { from_ledger: { value_minor: value, lines: ledger.lines, movements: ledger.movements } } : {}, posted);
  });
}

/* ═══ 4. THE TAX PERIOD'S CLOSE AND THE STATUTORY PAYMENT — COUNTRY-FIRST (W2-BOOKS, 2026-10-15) ═════════════════════════════════════════════
   The pack decides everything a country owns: its heads and the ledger each side lands on (taxHeads · taxLedgers), the order of set-off (setOff), how
   reverse-charge tax is settled (rcmSettlement), the words (messages.paymentRef · setOffNarration), and WHICH PERIOD is closed — India a month (fy, period),
   a pack with a return (AU BAS · AE VAT201) the return's own period as GET /returns names it ('2026-Q1' · '2026-02/2026-04'). India's answers are unchanged.
   FLOW  close: closeSpan() → gstBalances → CBPosting.gstSetOff (the pack's setOff) → closeAnswer() → postOwn(tax_setoff)
         pay:   closeSpan() → headAmounts() → refuseOverpayByPack() → refuseOverpay() (against gstBalances) → postOwn(tax_payment) */
const toMajorByHead = (nestedMinorByHead, heads, currency) => {
  const out = {};
  heads.forEach((head) => {
    out[head] = toRupees(nestedMinorByHead[head] || 0, currency);
  });
  return out;
};
/** the pack's tax heads with the ledger ROLE each side lands on — the ONE reader of taxHeads · taxLedgers (IN cgst/sgst/igst/cess · AU gst · AE vat) */
function headsOf(pack) {
  return (pack.taxHeads || []).map((head) => Object.assign({ head }, pack.taxLedgers[head] || {}));
}
const rcmHeadsOf = (pack) =>
  headsOf(pack)
    .filter((x) => x.rcm)
    .map((x) => x.head);
/** the pack's own words for a statutory payment (engines v1.48.0 messages.paymentRef) — a pack without them gets neutral words, never another country's */
function payWords(pack) {
  const words = (pack.messages && pack.messages.paymentRef) || {};
  return {
    label: words.label || 'Payment reference',
    ask: words.ask || 'Which payment? Give its reference.',
    hint: words.hint || 'The reference the authority gave',
    narration: words.narration || 'Tax payment'
  };
}
/** the event name this pack's accountants know a neutral rule by (eventAliases: IN · AU gst_payment; AE none → tax_payment) — the engine's aliasFor_, which it does not export */
/** a balance is read at a month end (the books' rows) or at the shop's today — never at a mid-month day with later entries in that month, which the engine cannot cut */
function settledAsOf(shop, date) {
  const pack = books.packOf(shop),
    packs = engines.packs(),
    end = packs.periodRange(packs.fiscalYearOf(date, pack), packs.periodOf(date, pack), pack).end;
  return end > today(shop) ? today(shop) : end;
}
/** one head's output and input nets to set off: the ledger balances less the cash basis' GST not yet attributed and, on an accrual period, the tax of purchases still waiting for a tax invoice (on a cash period the engine already holds those, R6: never taken twice) */
function headNets(balances, x, back, opt) {
  const unattributed = (opt && opt.unattributed) || {}, at = (side) => (unattributed[side] || {})[x.head] || 0;
  return { outputNet: netOf(balances, x.output) - ((back.output || {})[x.head] || 0) + at('output'), inputNet: netOf(balances, x.input) - at('input') - (opt && opt.unattributed ? 0 : require('./books-credit-waits').holdOf(opt, x.head)) };
}
/** the pack's tax balances as at a day, by head: output (a credit balance), input credit (a debit balance), reverse-charge owed (a credit balance) — in minor units.
 * ACC-336 `opt.addBack` = { output: { head: minor }, rcm: { head: minor } }: the payments a period NAMES that are already inside this day's balance (dated up to it) put back on the
 * head's NET — signed, BEFORE the floor below, so a payment larger than the day's credit is not lost. The close alone passes it; every other reader reads the ledger as it stands. */
async function gstBalances(handle, entity, asOf, preRead, pack, opt) {
  const back = (opt && opt.addBack) || {};
  if (!pack) throw refuse("The tax balances need the shop's country pack.");
  const balances = preRead || (await balancesAt(handle, entity, asOf)); /* pre: balances already read (balancesOf) — F3 hands them in */
  const output = {},
    input = {},
    rcmOwed = {};
  headsOf(pack).forEach((x) => {
    const { outputNet, inputNet } = headNets(balances, x, back, opt);
    output[x.head] = outputNet < 0 ? -outputNet : 0; /* output tax is a credit balance; a debit one is nothing to set off against */
    input[x.head] = inputNet > 0 ? inputNet : 0; /* input credit is a debit balance */
    /* reverse charge (engines v1.20.0): what the shop owes on purchases bought under reverse charge — the credit balance of the head's rcm ledger */
    if (x.rcm) {
      const rcmNet = netOf(balances, x.rcm) - ((back.rcm || {})[x.head] || 0);
      rcmOwed[x.head] = rcmNet < 0 ? -rcmNet : 0;
    }
  });
  return { output, input, rcm: rcmOwed };
}
/** the engine's set-off of the balances `g` — the pack's order; an optional head (IN cess) only when it has a figure; reverse charge beside it only when owed */
function setOffOf(pack, shop, balances, ref, date, period, currency) {
  const heads = headsOf(pack).map((x) => x.head),
    optional = pack.optionalHeads || [];
  const named = heads.filter((item) => optional.indexOf(item) < 0 || balances.output[item] > 0 || balances.input[item] > 0);
  const rcmHeads = rcmHeadsOf(pack),
    hasRcm = rcmHeads.some((item) => balances.rcm[item] > 0); /* reverse charge reaches the engine ONLY when a reverse-charge ledger holds an amount: an ordinary month has no rcm at all, so the close answer has no rcm_minor and each head owes 0 (a known nothing; still_to_pay_rcm_minor answers { head: 0 }, never null) */
  return engines.posting().gstSetOff({
    ref,
    date,
    period,
    currency: currency,
    country: (shop && shop.country) || undefined,
    output: toMajorByHead(balances.output, named, currency),
    input: toMajorByHead(balances.input, named, currency),
    rcm: hasRcm ? toMajorByHead(balances.rcm, rcmHeads, currency) : undefined
  });
}
/** the set-off's figures back in minor units, per head (every head named, zero included — the shape India has always answered: `<head>_minor` keys, or plain heads) */
function minorByHead(setOff, key, heads, currency, suffix) {
  const out = {};
  heads.forEach((headKey) => {
    out[headKey + (suffix == null ? '_minor' : suffix)] = toMinor(setOff[key][headKey] || 0, currency);
  });
  return out;
}
/**
 * ⭐ F3 (CB Finance · cash position): what the posted tax ledgers say is OWED as at a date, after the set-off — the SAME arithmetic gstClose posts
 * (gstBalances → CBPosting.gstSetOff in the pack's order; reverse charge joins in cash where the pack says so), READ and never written.
 * `pre` = the ledger balances already read (balancesOf), so the caller reads the ledger once. → { payable_minor, heads: { cgst_minor … } | null, rcm_minor | null, why }
 * A set-off the engine refuses answers payable_minor 0 with the engine's sentence in `why` — a cash forecast never invents a tax figure.
 */
async function gstPayableAt(handle, entity, shop, asOf, preRead) {
  const currency = books.curOf(shop),
    pack = books.packOf(shop),
    heads = headsOf(pack).map((x) => x.head);
  const position = await require('./books-credit-waits').positionAt(handle, entity, shop, pack, { end: asOf }); /* the SAME position the BAS and the close read: what owes equals the BAS on both bases (a purchase waiting for its tax invoice is not set off) */
  const unattributed = await require('./books-return-tax-basis').pendingFor(handle, entity, pack, headsOf(pack), asOf, position); /* cash basis: the ledger balance less the GST not yet attributed (REQ cash basis C2) */
  if (unattributed && unattributed.refusal) return { payable_minor: 0, heads: null, rcm_minor: null, why: unattributed.refusal };
  const read = preRead || (await balancesAt(handle, entity, asOf)), balances = await gstBalances(handle, entity, asOf, read, pack, { unattributed, holdBack: unattributed ? null : require('./books-credit-waits').holdBackFor(position, headsOf(pack)[0].head, asOf) }); /* one read: the remit heads come from the same balances */
  const setOff = setOffOf(pack, shop, balances, 'CASH-' + asOf, asOf, undefined, currency);
  if (!setOff.ok) return { payable_minor: 0, heads: null, rcm_minor: null, why: setOff.why || 'The tax set-off could not be worked out.' };
  const payable = minorByHead(setOff, 'payable', heads, currency);
  let total = moneyOps.sumMinor(heads, currency, (headKey) => payable[headKey + '_minor']),
    rcmMinor = null;
  if (setOff.rcm) {
    rcmMinor = minorByHead(setOff, 'rcm', rcmHeadsOf(pack), currency);
    total = moneyOps.addMinor(total, moneyOps.sumMinor(Object.keys(rcmMinor), currency, (headKey) => rcmMinor[headKey]), currency);
  }
  return remit.withRemitOwed({ payable_minor: total, heads: payable, rcm_minor: rcmMinor, why: null }, pack, read, currency); /* W-32: PAYG withholding owed joins the figure ({} outside AU 1.0.8) */
}
/**
 * ⭐ F2 (EL-TAX, batch 1128): the input credit CARRIED INTO a month — the books' input-tax balance by head on the day before it, in MAJOR units (rupees), read by the ONE reader of the tax balances (gstBalances).
 * GSTR-3B 6.1 needs it as `opening_itc`: without it a month whose credit notes or returns reverse more ITC than the month took lost the shortfall (the engine floors at 0). A shop with no books
 * (no setting) carries nothing: null, and the return is built from its own month as before. → { cgst, sgst, igst, cess } | null
 */
async function itcCarriedInto(handle, entity, monthFirstDay) {
  const setting = await books.settingOf(handle, entity);
  if (!setting || !setting.country) return null;
  const pack = books.packOf(setting),
    currency = books.curOf(setting);
  const balances = await gstBalances(handle, entity, books.addDays(monthFirstDay, -1), null, pack);
  return toMajorByHead(balances.input, ['cgst', 'sgst', 'igst', 'cess'].filter((head) => head in balances.input), currency);
}
/**
 * WHICH period a close or payment names — the pack decides: India (no return in the pack) a month { fy, period 1–12 }; a pack with a return the RETURN period
 * { period: '2026-Q1', frequency? | stagger? } from the pack's own table (returnPeriods — the same list GET /returns answers). → { key, ref, label, end, fields, form, period }
 */
function closeSpan(shop, body, pack) {
  /* CX0 (2026-10-13) kept: a shop on a FALLBACK chart (no pack of its own) is refused in words — never an Indian close on a borrowed chart */
  if (pack.fallback)
    throw refuse(
      'These books have no country pack of their own yet, so no tax close or payment can be posted. Finish the country setup first.',
      'NOT_FOR_COUNTRY'
    );
  const returnsDef = pack.returns;
  if (!returnsDef || !returnsDef.id) {
    const range = periodDates(shop, body.fy, body.period),
      monthNo = Number(body.period);
    return {
      key: body.fy + ':' + monthNo,
      ref: 'GSTSO-' + body.fy + '-P' + String(monthNo).padStart(2, '0'),
      label: body.fy + ' month ' + monthNo,
      start: range.start,
      end: range.end,
      form: null,
      period: null,
      fields: { fy: body.fy, period: monthNo }
    };
  }
  const periodTable = returnPeriods(pack, body, today(shop));
  if (periodTable.needs) throw periodTable.code ? refuse(periodTable.why, periodTable.code) : askRefusal(periodTable.why);
  const want = String(body.period || ''),
    period = periodTable.periods.find((periodRow) => periodRow.period === want);
  if (!period) throw askRefusal('Which ' + returnsDef.short + ' period? One of ' + periodTable.periods.map((periodRow) => (periodRow.label || periodRow.period) + ' (' + periodRow.period + ')').join(', ') + '.');
  return {
    key: returnsDef.id + ':' + period.period,
    ref: returnsDef.id + 'SO-' + period.period,
    label: period.label || period.period,
    start: period.start,
    end: period.end,
    form: returnsDef.id,
    period,
    fields: { period: period.period }
  };
}
/** the close's answer: the set-off, what is payable and carried per head, reverse charge beside it where owed; a pack with a return adds its form, heads and words (additive) */
function closeAnswer(pack, setOff, balances, span, currency) {
  const heads = headsOf(pack).map((x) => x.head),
    words = payWords(pack);
  const payable = minorByHead(setOff, 'payable', heads, currency),
    carried = minorByHead(setOff, 'carried', heads, currency);
  const out = Object.assign({}, span.fields, {
    date: span.end,
    utilised: setOff.utilised.map((item) => ({ from: item.from, against: item.against, amount_minor: toMinor(item.amount, currency) })),
    payable_minor: payable,
    carried_minor: carried,
    pay_total_minor: moneyOps.sumMinor(heads, currency, (headKey) => payable[headKey + '_minor'])
  });
  if (setOff.rcm) {
    /* the reverse-charge liability joins the payment, in cash — the engine's own `cash` per head */
    out.rcm_minor = minorByHead(setOff, 'rcm', rcmHeadsOf(pack), currency, '');
    out.cash_minor = minorByHead(setOff, 'cash', rcmHeadsOf(pack), currency, '');
    out.pay_total_minor = moneyOps.addMinor(out.pay_total_minor, moneyOps.sumMinor(Object.keys(out.rcm_minor), currency, (headKey) => out.rcm_minor[headKey]), currency);
  }
  /* ACC-336: the two meanings of "payable" get their own names — what the period owes BEFORE the payments named for it (the set-off's own answer; payable_minor and
     pay_total_minor stay as aliases for old readers, never to ask for money from) and, in paidFigures, what is STILL to pay after them */
  out.owed_before_payments_minor = out.payable_minor;
  out.owed_before_payments_total_minor = out.pay_total_minor;
  if (span.form) {
    /* a pack with a return: the words the screen paints come from the pack, never typed for a country */
    const netting = ((pack.presentation || {}).taxNetting || [])[0] || {};
    Object.assign(out, {
      form: span.form,
      heads,
      return_period: span.period,
      ref_label: words.label,
      ref_hint: words.hint,
      carried_word: netting.creditName || null
    });
  }
  return out;
}
/** a 'netted' pack (AE: Box 3 nets with Box 13 on the form) with reverse charge owed AND more recoverable than due tax: the engine's cash figure is not the form's — refused, never guessed */
function refuseUnnettedRcm(pack, setOff, balances, currency) {
  const owed = rcmHeadsOf(pack).some((headKey) => balances.rcm[headKey] > 0),
    carried = Object.keys(setOff.carried || {}).some((headKey) => toMinor(setOff.carried[headKey] || 0, currency) > 0);
  if (pack.rcmSettlement === 'netted' && owed && carried) {
    throw refuse(
      'Reverse-charge tax is owed this period and the recoverable tax is more than the due tax. The return nets them on the form; this close cannot post that netting yet — lodge from the return and record the payment by hand.',
      'RCM_NETTING_NOT_BUILT'
    );
  }
}
/**
 * ⭐ M1 (PAY-FIX): A CLOSED TAX PERIOD LOCKS THE MONTHS IT COVERS — soft (the owner opens one again with a reason), in the close's own
 * transaction, every open month from the span's start to its end. From then on a typed date in them is refused PERIOD_LOCKED and an
 * automatic entry (a late offline counter bill) MOVES to the first open month, said (`moved: true`) — the ledger's standing rule — so
 * the late tax is set off by the NEXT period's close instead of vanishing behind "Already closed". → [{ fiscal_year, period }] locked now.
 */
const { lockedByTaxClose, lockCovered, closedBefore, sealedSinceClose, nextMonth } = require('./books-period-lock'); /* the months a tax close locks, and which of them read closed */
/* ── ACC-204 (Athi, 30 Oct 2026): THE YEAR CLOSE WAITS FOR EVERY TAX PERIOD OF THE YEAR ─────────────────────────────────────────── */
const TAX_CLOSE_SOURCE = 'gstclose:'; /* the HOME of a tax close: gstClose's source_ref (gstclose:<form>:<period> · IN gstclose:<fy>:<month>) */
/** the source_ref a period's close would have written — asked of books-store.postedSources (the one "has this source posted" read, as the day fold asks it) */
const closeSourceOf = (returnsDef, item) => `${TAX_CLOSE_SOURCE}${returnsDef.id}:${item.period}`;
/** the closes the books hold for these periods, by their HOME → Set of source_ref (one read for every period asked, however many years) */
async function postedCloses(handle, entity, returnsDef, periods) {
  const refs = periods.map((item) => closeSourceOf(returnsDef, item));
  /* the set-off entry, or — for a close with nothing to set off — its own marker (NIL_CLOSE): the record that outlives a year reopen */
  return { posted: new Set(await store.postedSources(handle, entity, refs)), nil: new Set(await store.markedRows(handle, entity, NIL_CLOSE.table, NIL_CLOSE.field, refs)) };
}
/** does this pack read its return from the ledgers? (AU BAS, AE VAT201; IN's GSTR is read from the rail, a fallback chart closes no tax) */
const readsReturnFromBooks = (pack) => !pack.fallback && !!(pack.returns && pack.returns.id);
/** the pack's return periods that touch financial year `fy` (an FTA stagger period may straddle a year end: it belongs to both) → { periods } | { needs, why } */
function yearReturnPeriods(pack, fiscalYear, query) {
  const range = engines.packs().fyRange(fiscalYear, pack);
  if (!range) throw askRefusal('Which financial year? e.g. ' + engines.packs().fyLabel(2026, pack) + '.');
  const start = engines.ymd(range.start),
    end = engines.ymd(range.end),
    table = returnPeriods(pack, query || {}, end); /* the ONE table: this year and the one before (query = the shop's held setup answers, AE-F-03) */
  if (table.needs) return table;
  return { periods: table.periods.filter((item) => item.start <= end && item.end >= start) };
}
/**
 * ⭐ returnStateFor(handle, entity, setting, fiscalYear, known?) → WHICH tax periods of that year are closed — read from the closes' OWN records, never re-decided:
 *   the set-off entry (source_ref gstclose:<key>) or, for a close that had nothing to set off, the months it locked (lockedByTaxClose). The table is
 *   the pack's (returnPeriods, the list GET /returns answers: BAS quarterly as every reader assumes; a shop that closes monthly passes through its locked months).
 * → { applies, form, short, needs, why, periods: [{ key, period, label, start, end, ended, closed }], open: [label…] }
 *   applies false: the pack reads no return from the ledgers (IN), a fallback chart, or a shop that charges no tax — the year closes as before.
 *   needs 'stagger' (AE: nothing stores the FTA stagger yet): the table cannot be built — said, not guessed, and no refusal.
 *   `known` = { rows, closes, charges } a caller that already holds them (GET /periods over several years) hands in: no second read.
 */
async function returnStateFor(handle, entity, setting, fiscalYear, known) {
  const pack = books.packOf(setting),
    returnsDef = pack.returns || {},
    have = Object.assign({}, known),
    out = { applies: false, form: returnsDef.id || null, short: returnsDef.short || returnsDef.id || null, needs: null, why: null, periods: [], open: [], open_codes: [] };
  if (!(await returnGateApplies(handle, entity, setting, have))) return out;
  const table = yearReturnPeriods(pack, fiscalYear, await heldAnswersInto(handle, entity, pack, {}));
  have.rows = have.rows || (await store.periods(handle, entity, null));
  if (table.needs) return Object.assign(out, require('./books-period-state').uncoveredState(have.rows, fiscalYear, table));
  have.closes = have.closes || (await postedCloses(handle, entity, returnsDef, table.periods));
  const shopDay = today(setting);
  out.applies = true;
  for (const item of await require('./books-return-registration').owedIn(handle, entity, setting, have.rows, table.periods)) out.periods.push(await taxPeriodState(handle, entity, setting, returnsDef, item, have, shopDay));
  out.open = out.periods.filter((item) => !item.closed).map((item) => item.label);
  out.open_codes = out.periods.filter((item) => !item.closed).map((item) => item.period); /* ACC: the code POST /gst/close takes ({ fy, period }); the label is for reading (API-new-1) */
  return out;
}
/** the gate's first question: a pack whose return the ledgers close, for a shop that charges its tax (a caller that already knows hands `charges` in) */
async function returnGateApplies(handle, entity, setting, have) {
  if (!readsReturnFromBooks(books.packOf(setting))) return false;
  return typeof have.charges === 'boolean' ? have.charges : shopChargesTax(handle, entity, setting);
}
/** one period's state: closed by its set-off entry (the HOME) or by the months its close locked → { key, period, label, start, end, ended, closed } */
async function taxPeriodState(handle, entity, setting, returnsDef, item, have, shopDay) {
  const key = returnsDef.id + ':' + item.period, span = { start: item.start, end: item.end }, ref = closeSourceOf(returnsDef, item), setOff = have.closes.posted.has(ref) || (have.closes.nil.has(ref) && (await require('./books-period-lock').sealedSinceClose(handle, entity, setting, span, have.rows))); /* ACC-657: the nil marker only while nothing was opened since */
  const how = setOff ? 'set_off' : await require('./books-period-lock').monthsClosedHow(handle, entity, setting, span, have.rows); /* the ONE "is this month range closed" (months locked by a tax close, or closed with its year) */
  return { key, period: item.period, label: item.label || item.period, start: item.start, end: item.end, ended: item.end <= shopDay, closed: !!how, how };
}
/** the same for every financial year `rows` hold (GET /periods): the registration once, the closes of every year's periods in ONE read → Map fy → state (empty when the gate does not apply) */
async function returnStatesFor(handle, entity, setting, rows) {
  const states = new Map();
  if (!(await returnGateApplies(handle, entity, setting, {}))) return states;
  const pack = books.packOf(setting),
    years = Array.from(new Set(rows.map((row) => row.fiscal_year))),
    heldQuery = await heldAnswersInto(handle, entity, pack, {}),
    tables = years.map((fiscalYear) => yearReturnPeriods(pack, fiscalYear, heldQuery)),
    periods = [].concat(...tables.map((table) => table.periods || []));
  const known = { rows, closes: await postedCloses(handle, entity, pack.returns || {}, periods), charges: true };
  for (const fiscalYear of years) states.set(fiscalYear, await returnStateFor(handle, entity, setting, fiscalYear, known));
  return states;
}
/* ═══ ACC-336 / 336b: THE CLOSE SETS OFF AGAINST WHAT THE PERIOD REALLY OWES (docs/critique/ACC-336-PLAN.md) ═══════════════════════════════════════════════════════
   A payment belongs to the tax period it NAMES (journal_entry.tax_period, b849), never to the period its date falls in (our convention, matching the portal's challan-to-return
   flow). The period's set-off is credit first over what it owes BEFORE its own payments: the named payments already inside the span.end balance are added back (gstBalances
   addBack); the cash paid above what the set-off leaves payable is an advance asset (engines tax_advance), never input credit. The figures a close used ride on its own entry
   (tax_close, b854) so a replay answers them and compares carried totals, never re-solves. */
const minorMap = (map, heads, suffix) => heads.reduce((out, head) => Object.assign(out, { [head + suffix]: map[head] || 0 }), {});
/** the payments that NAME this tax period, read once → { ok, output: { head: minor }, rcm: { head: minor }, inSpan: { output, rcm } (dated up to span.end, already in its balance), entries: [entry_id oldest-created first], lastDate }
 *  or { ok: false, note } when they cannot be read (carrier column not applied, a payment with no period, another currency) — the close still posts, never guesses. opt.legacy: also refuse on payments of no period */
async function namedPayments(handle, entity, shop, pack, span, opt) {
  const ready = await store.taxColumnsReady();
  if (!ready.period) return { ok: false, note: 'Payments are not matched to tax periods yet (the books have not been given the period carrier).' };
  if (opt && opt.legacy) {
    const loose = await store.taxPaymentsWithoutPeriod(handle, entity, span.start);
    if (loose > 0) return { ok: false, note: loose + ' earlier tax payment' + (loose > 1 ? 's carry' : ' carries') + ' no tax period, so what was paid for this period is not shown; name the period on each payment.' };
  }
  const roleOf = {}; remit.remitHeadsOf(pack).forEach((x) => { roleOf[x.output] = { head: x.head, kind: 'output' }; }); /* W-32: a payment naming the period also counts its PAYG share; headsOf (the set-off heads) never sees it */
  headsOf(pack).forEach((x) => {
    roleOf[x.output] = { head: x.head, kind: 'output' };
    if (x.rcm) roleOf[x.rcm] = { head: x.head, kind: 'rcm' };
  });
  const rows = await store.taxPaymentsNaming(handle, entity, span.key, Object.keys(roleOf)),
    currency = books.curOf(shop);
  if (rows.some((row) => row.currency !== currency)) return { ok: false, note: 'A payment for this period is in another currency than these books (' + currency + '), so what was paid is not added up.' };
  const out = { ok: true, output: {}, rcm: {}, inSpan: { output: {}, rcm: {} }, entries: [], lastDate: null };
  rows.forEach((row) => {
    const where = roleOf[row.role];
    out[where.kind][where.head] = Money.addMinor(out[where.kind][where.head] || 0, row.dr_minor, currency);
    if (row.posting_date <= span.end) out.inSpan[where.kind][where.head] = Money.addMinor(out.inSpan[where.kind][where.head] || 0, row.dr_minor, currency);
    if (out.entries.indexOf(row.entry_id) < 0) out.entries.push(row.entry_id);
    if (!out.lastDate || row.posting_date > out.lastDate) out.lastDate = row.posting_date;
  });
  return out;
}
/** the sentence a close that could not read its payments adds to its paid_note and to the ticket */
const OLD_BASE_WORDS = ' The set-off was worked on the old base, without these payments.';
/**
 * ⭐ ACC-341 · a close whose payments could not be read (namedPayments answered ok:false) posts on the old base and tells nobody: ONE incident ticket per close, through the ticket path the money check
 * and the bill steps already use (raiseticket.raise, platform desk, client_ref per shop + close so a replay is one ticket). Never throws: the close has already posted.
 */
async function raiseUnreadClose(entity, span, note) {
  try {
    const out = await require('./raiseticket').raise(await require('./money-check').raiserOf(entity), { id: null, name: 'system' }, {
      kind: 'incident', audience: 'platform', ref: span.key, severity: 'Sev-3', client_ref: 'gstclose-unread:' + entity + ':' + span.key,
      subject: 'A tax close was posted without reading its payments: ' + span.label,
      detail: 'The close for ' + span.label + ' is posted and balanced. ' + note + OLD_BASE_WORDS + ' Please check what was paid for this period.'
    });
    if (!out.raised && !out.duplicate) require('./logger').error('tax_close.unread.raise-failed', { entity_id: entity, close: span.key, why: out.why });
    return !!out.raised;
  } catch (e) {
    require('./logger').error('tax_close.unread.raise-failed', { entity_id: entity, close: span.key, err: String(e && e.message) });
    return false;
  }
}
/** the amount of one line of a map: a line that is NOT there is nothing (a known nothing, 0); a line that is there with no amount stays missing and the strict helpers refuse it (Athi 14 Dec: no value is never 0) */
function lineAmount(map, key) {
  return map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : 0;
}
/** what was paid for the period against what it owes → the answer keys: paid · still to pay · excess (forward-charge heads), reverse charge still owed joins the still-to-pay total */
function paidFigures(pack, out, named, currency) {
  const heads = headsOf(pack).map((x) => x.head),
    paid = {},
    still = {},
    excess = {};
  let stillTotal = 0;
  heads.forEach((head) => {
    const owed = lineAmount(out.payable_minor, head + '_minor'),
      paidMinor = lineAmount(named.output, head);
    if (paidMinor) paid[head + '_minor'] = paidMinor;
    still[head + '_minor'] = Math.max(0, Money.diffMinor(owed, paidMinor, currency));
    excess[head + '_minor'] = Math.max(0, Money.diffMinor(paidMinor, owed, currency));
    stillTotal = Money.addMinor(stillTotal, still[head + '_minor'], currency);
  });
  const reverseCharge = rcmStillOf(pack, out.rcm_minor, (head) => lineAmount(named.rcm, head), stillTotal, currency); /* MSC-003: the total adds the same per-head figures, never a second sum */
  stillTotal = reverseCharge.total;
  return { paid_before_close_minor: paid, still_to_pay_minor: still, still_to_pay_rcm_minor: reverseCharge.map, still_to_pay_total_minor: stillTotal, excess_paid_minor: excess };
}
/** ⭐ the ONE close calculation (read only): the set-off on the period's own base, the payments named for it, what is still to pay — gstClose posts from it, the Todo reads it */
async function closeFigures(handle, entity, shop, pack, span, opt) {
  const currency = books.curOf(shop),
    named = await namedPayments(handle, entity, shop, pack, span, { legacy: !(opt && opt.closed) });
  const position = await require('./books-credit-waits').positionAt(handle, entity, shop, pack, span); /* both bases: the one finder of purchases waiting for a tax invoice */
  const unattributed = await require('./books-return-tax-basis').pendingFor(handle, entity, pack, headsOf(pack), span.end, position); /* cash basis: only the attributed GST is set off (REQ cash basis C2), the waiting purchases held in it */
  if (unattributed && unattributed.refusal) throw refuse(unattributed.refusal);
  const balances = await gstBalances(handle, entity, span.end, null, pack, { addBack: named.ok ? named.inSpan : null, unattributed, holdBack: unattributed ? null : require('./books-credit-waits').holdBackFor(position, headsOf(pack)[0].head, span.end) });
  const setOff = setOffOf(pack, shop, balances, span.ref, span.end, span.fields.period, currency);
  if (!setOff.ok) throw refuse(setOff.why);
  refuseUnnettedRcm(pack, setOff, balances, currency);
  const out = closeAnswer(pack, setOff, balances, span, currency);
  if (named.ok) Object.assign(out, paidFigures(pack, out, named, currency));
  else out.paid_note = named.note;
  return { named, balances, setOff, out, position };
}
/** the figures a close carried (tax_close), or null when the row has none to replay */
const carriedFigures = (row) => (row && row.tax_close && row.tax_close.answer ? row.tax_close : null);
/** a closed period's answer from the figures its own entry carried: stored · less the payments named for it that were created AFTER the close (paid_since_close) → the answer, or null for a
 *  close made before b854 / before the figures were carried (never backfilled, never re-derived) */
async function carriedClose(handle, entity, shop, pack, span, seen) {
  if (!seen) return null; /* a close not yet seen carries nothing */
  const ready = await store.taxColumnsReady();
  const row = await store.taxCloseOf(handle, entity, seen.source_ref || 'gstclose:' + span.key, ready.close);
  const stored = carriedFigures(row);
  if (!stored) return null;
  const answer = JSON.parse(JSON.stringify(stored.answer)),
    packPin = require('./books-pack-pin'),
    receipt = packPin.lodgedCheck(stored.pack_version, pack.version, span.key); /* ACC-420: lodged under one version, read under another = a receipt, the figures stand */
  if (receipt) {
    pack = packPin.packClosedUnder(shop.country, stored.pack_version, pack); /* the replay of payments runs under the version it was closed under when this build holds it */
    require('./logger').warn('tax_close.pack_mismatch', { entity_id: entity, close: span.key, closed_under: receipt.closed_under, reads_under: receipt.reads_under });
  }
  const live = await namedPayments(handle, entity, shop, pack, span, { legacy: false });
  if (!live.ok) return Object.assign(answer, { paid_note: live.note });
  const carried = new Set(stored.paid_entries || []),
    rows = await store.taxPaymentsNaming(handle, entity, span.key, headsOf(pack).map((x) => x.output).concat(rcmHeadsOf(pack).map((rcmHead) => headsOf(pack).find((x) => x.head === rcmHead).rcm)));
  const { since, sinceRcm } = paidSinceClose(pack, rows.filter((payRow) => !carried.has(payRow.entry_id)));
  if (Object.keys(since).length || Object.keys(sinceRcm).length) subtractPaidSince(answer, pack, stored, since, sinceRcm, books.curOf(shop));
  noteReversed(answer, stored, live, entity, span);
  return Object.assign(answer, { ok: true, duplicate: true, entry_id: row.entry_id, entry_no: row.entry_no }, receipt ? { pack_mismatch: receipt } : {});
}
const { paidSinceClose, noteReversed, subtractPaidSince, rcmStillOf } = require('./books-period-carried')({ headsOf, rcmHeadsOf, minorMap, lineAmount });
/** what a tax period still owes after the payments named for it — read only, for a screen (books-todo): a closed period from its own carried figures less what was paid since; an open
 *  one from the close's own calculation (named payments, never dates). → { still_minor, closed } | null when the payments cannot be read (the caller keeps what it had) */
async function gstStillOwed(handle, entity, shop, span) {
  const pack = books.packOf(shop),
    seen = await store.entryBySource(handle, entity, 'gstclose:' + span.key);
  if (seen) {
    const answer = await carriedClose(handle, entity, shop, pack, span, seen);
    return answer && answer.still_to_pay_total_minor != null ? { still_minor: answer.still_to_pay_total_minor, closed: true, heads: answer.still_to_pay_minor, rcm: answer.still_to_pay_rcm_minor } : null;
  }
  const figures = await closeFigures(handle, entity, shop, pack, span, { closed: await closedAlready(handle, entity, shop, span, 'gstclose:' + span.key) });
  return figures.out.still_to_pay_total_minor != null ? { still_minor: figures.out.still_to_pay_total_minor, closed: false, heads: figures.out.still_to_pay_minor, rcm: figures.out.still_to_pay_rcm_minor } : null;
}
/** the answer for a period that is already closed (the double tap): a close made before its figures were carried shows none, nothing is invented for it */
function closedAnswer(out, seen) {
  if (!seen) return Object.assign(out, { ok: true, duplicate: true, nothing_to_set_off: true });
  ['paid_before_close_minor', 'still_to_pay_minor', 'still_to_pay_rcm_minor', 'still_to_pay_total_minor', 'excess_paid_minor'].forEach((key) => delete out[key]);
  return Object.assign(out, { ok: true, duplicate: true, entry_id: seen.entry_id, entry_no: seen.entry_no, paid_note: 'This period was closed before its figures were carried, so what was paid for it is not shown.' });
}
/** the cash paid above what each head owes, in the engine's major units, and whether it is posted: only when every such head has its own advance account (a pack without one shows the excess and says so in paid_note) */
function surplusOf(pack, out, named, currency) {
  const surplus = {};
  let holdable = true;
  if (named.ok)
    headsOf(pack).forEach((x) => {
      const extra = out.excess_paid_minor[x.head + '_minor'] || 0;
      if (extra > 0) {
        surplus[x.head] = toRupees(extra, currency);
        if (!x.advance) holdable = false;
      }
    });
  const hasSurplus = Object.keys(surplus).length > 0 && holdable;
  if (Object.keys(surplus).length && !holdable) out.paid_note = 'Tax was paid above what this period owes; this country does not hold it in its own account yet, so it is shown here and not posted.';
  return { surplus, hasSurplus };
}
/** posts the surplus as tax paid in advance (engines tax_advance), dated the later of the period's end and the last payment named for it; not open → the whole close fails in words, nothing posted */
async function holdSurplus(handle, entity, by, ctx) {
  const { out, posted, setOff, surplus, named, span, currency, source_ref, carry } = ctx;
  const when = named.lastDate && named.lastDate > span.end ? named.lastDate : span.end; /* the books show it where the money moved (a 20 Oct payment: 31 Oct; a 9 Nov one: 9 Nov) */
  const advance = await postOwn(
    handle,
    entity,
    {
      type: 'tax_advance',
      heads: surplus,
      date: when,
      currency,
      ref: span.ref + '-ADV',
      narration: 'Tax paid in advance ' + span.label,
      source_ref: setOff.utilised.length ? source_ref + ':advance' : source_ref,
      tax_close: setOff.utilised.length ? undefined : carry
    },
    by,
    true,
    true
  );
  if (!advance.ok) throw refuse('The tax paid above what this period owes could not be held in its own account: ' + (advance.why || 'the books refused it') + '. Nothing was closed.');
  Object.assign(out, { surplus_entry_no: advance.entry_no });
  if (!setOff.utilised.length) Object.assign(posted, { entry_id: advance.entry_id, entry_no: advance.entry_no, nothing_to_set_off: undefined });
}
/**
 * ⭐ THE ONE PERIOD-END CHECK (WALK K K-F-01): a period that has not ended is not closed or locked. The tax close (a quarter) and a month lock (books.setPeriod) both ask here, with the shop's own day
 * (today, the clock's one reader). Locking the running month would refuse today's own takings (409), so it is refused in words first. `end` is the period's last day (yyyy-mm-dd).
 */
function refuseUnfinished(label, end, shop) {
  if (require('./books-report-period').stillRunning(end, today(shop))) throw refuse(label + ' ends on ' + end + ' — close it once it has ended.', 'PERIOD_NOT_ENDED');
}
/** the lock, the day-ended and the open-month checks of a close, and whether it was closed already (seen: its entry · closed: it or an earlier close locks it) */
async function closeState(handle, entity, shop, pack, span, source_ref) {
  await lockTaxHeads(handle, entity, headsOf(pack).map((x) => x.head)); /* ACC-275: the same key a tax payment takes — set-off lowers the output tax a payment is checked against */
  refuseUnfinished(span.label, span.end, shop);
  const seen = await store.entryBySource(handle, entity, source_ref);
  const closed = !!seen || (await closedAlready(handle, entity, shop, span, source_ref)); /* M1: the double tap still answers the figures */
  if (!closed) await mustBeOpen(handle, entity, shop, span.end);
  return { seen, closed };
}
/** F4 LEFT (1128): a close with nothing to set off posts no entry — its marker is one change-log row (table tax_close, row_id the close's source_ref), written once, read by postedCloses */
const NIL_CLOSE = { table: 'tax_close', field: 'closed_nil' };
const nilMarked = async (handle, entity, source_ref) => (await store.markedRows(handle, entity, NIL_CLOSE.table, NIL_CLOSE.field, [source_ref])).length > 0;
const closedAlready = async (handle, entity, shop, span, source_ref) => ((await nilMarked(handle, entity, source_ref)) && (await sealedSinceClose(handle, entity, shop, span))) || closedBefore(handle, entity, shop, span); /* ACC-655: the nil marker, while no month was opened again */
async function markNilClose(handle, entity, by, source_ref, span) {
  if (await nilMarked(handle, entity, source_ref)) return;
  await store.logChange(handle, entity, { by, table_name: NIL_CLOSE.table, row_id: source_ref, field: NIL_CLOSE.field, old: 'open', new: 'closed with nothing to set off — ' + span.label });
}
/** the figures a close carries on its own entry (tax_close): the pack version it ran under, the payments already named for the period and its answer, replayed later and never re-solved */
const closeCarryOf = (currency, pack, named, out) => ({ v: 1, currency, pack_version: pack.version || null, paid_entries: named.ok ? named.entries : [], paid_rcm: named.ok ? named.rcm : {}, answer: JSON.parse(JSON.stringify(out)) });
/** POST /gst/close { fy, period } (IN) · { period, frequency? | stagger? } (a pack with a return) → the head balances → the pack's set-off → the set-off entry; then what is left to pay; the months lock (M1) */
async function gstClose(entity, shop, body, by) {
  const span = closeSpan(shop, body, books.packOf(shop));
  if (require('./books-close-order').inOrder(books.packOf(shop, span.start), span.start)) { refuseUnfinished(span.label, span.end, shop); /* a period that has not ended is refused BEFORE any earlier one is closed (a sweep never starts for it) */ return require('./books-close-order').closeInOrder({ closeOne, closeSpan, raiseUnreadClose, withEntity, closeFigures, ledgerOwedOn: gstPayableAt, returnPeriods, closedReturns: (handle) => require('./books-cashflow-return').closedReturnsOf(handle, entity, shop), refuse }, entity, shop, body, by, span); /* the pack says earlier open periods close first (returns.closeInOrder) */ }
  const notes = {};
  const answer = await withEntity(entity, (handle) => closeOne(handle, entity, shop, span, by, notes));
  if (notes.unread && answer && answer.ok !== false) await raiseUnreadClose(entity, span, notes.unread); /* ACC-341: after the commit, once per close (the key), never for a refused close */
  return answer;
}
/** the set-off entry of a close: nothing to set off posts nothing (and, with no surplus either, the close is marked nil) */
async function postSetOff(handle, entity, by, parts) {
  const { setOff, hasSurplus, narration, source_ref, carry, span } = parts; if (!setOff.utilised.length && !hasSurplus) await markNilClose(handle, entity, by, source_ref, span); return setOff.utilised.length ? await postOwn(handle, entity, Object.assign({}, setOff.event, { narration, source_ref, tax_close: carry }), by, true, true) : { ok: true, nothing_to_set_off: true };
}
/** ONE period's close inside the caller's transaction: the head balances → the pack's set-off → the set-off entry → what is left to pay; the months lock (M1). `notes.unread` = the note of a close that posted without reading its payments (ACC-341) */
async function closeOne(handle, entity, shop, span, by, notes) {
  const currency = books.curOf(shop),
    pack = books.packOf(shop, span.start); /* pack pinning: the close runs under the version in force on the period's first day */
  const source_ref = 'gstclose:' + span.key,
    narration = ((pack.messages || {}).setOffNarration || 'Tax set-off') + ' ' + span.label;
  const { seen, closed } = await closeState(handle, entity, shop, pack, span, source_ref);
  const carried = await carriedClose(handle, entity, shop, pack, span, seen); /* the figures this close carried, never re-solved */
  if (carried) return carried;
  const { named, setOff, out, position } = await closeFigures(handle, entity, shop, pack, span, { closed });
  if (closed) return closedAnswer(out, seen);
  if (!named.ok) { notes.unread = named.note; out.paid_note = named.note + OLD_BASE_WORDS; } /* ACC-341: said in the answer; the ticket follows the commit */
  await require('./typed-period-gate').refuseUntilPeriodSaid(handle, entity, pack, span, refuse); /* IN-NEW-5 (dated exception 14 Dec 2026): typed rows count, so the filing period is said first; nothing is written before this line */
  await require('./books-start').refuseBeforeBooks(handle, entity, shop, span, 'close'); /* PATTERN-A (W-13): a nil close of a period the books never held is not offered */
  const { surplus, hasSurplus } = surplusOf(pack, out, named, currency);
  const carry = closeCarryOf(currency, pack, named, out);
  const posted = await postSetOff(handle, entity, by, { setOff, hasSurplus, narration, source_ref, carry, span });
  if (!posted.ok) return Object.assign(out, posted);
  if (hasSurplus) await holdSurplus(handle, entity, by, { out, posted, setOff, surplus, named, span, currency, source_ref, carry });
  await require('./books-credit-waits').recordClose(handle, entity, by, source_ref, span.key, position); return Object.assign(out, posted, { locked: await lockCovered(handle, entity, shop, span, by) }); /* CREDIT WAITS: the ONE home of the claimed ids, written by every close */
}
/** the amounts typed per head → { heads (major, the engine's), minor } — a slip below nothing or a fraction of a minor unit is a plain question */
function headAmounts(body, heads, currency, what) {
  const typed = body && typeof body === 'object' ? body : {},
    major = {},
    minor = {};
  heads.forEach((item) => {
    const amount = typed[item + '_minor'] != null ? Number(typed[item + '_minor']) : typed[item] != null ? toMinor(typed[item], currency) : 0;
    if (!Number.isInteger(amount) || amount < 0) throw askRefusal('The ' + what + item.toUpperCase() + ' amount must be a plain amount, not below nothing.');
    if (amount) {
      minor[item] = amount;
      major[item] = toRupees(amount, currency);
    }
  });
  return { heads: major, minor };
}
/** a payment above what is owed: the PACK says what happens (returns.overpay, lib/books-overpay) — refuse/credit read the period's own owed figure (gstStillOwed: the close's calculation less the payments named for it); allow (and a figure that cannot be read) keeps the slip-of-the-finger guard below */
async function refuseOverpayByPack(handle, entity, shop, pack, date, minor, rcmMinor, currency, span) {
  const policy = require('./books-overpay').overpayOf(pack, date, refuse), owed = policy === 'allow' ? null : await gstStillOwed(handle, entity, shop, span);
  if (owed) { const capped = await require('./books-closed-state').capToPeriod({ namedPayments, gstStillOwed, today, taxReturn }, { handle, entity, shop, span }, owed, refuse); return require('./books-overpay').checkAgainstOwed(policy, capped.owed, { minor, rcmMinor }, currency, capped.refuse); }
  return refuseOverpay(handle, entity, shop, pack, date, minor, rcmMinor, currency);
}
/** a slip of the finger (100x) is caught against what the ledger holds — read from the books, never typed */
async function refuseOverpay(handle, entity, shop, pack, date, minor, rcmMinor, currency) {
  const balances = await gstBalances(handle, entity, settledAsOf(shop, date), null, pack);
  const over = Object.keys(minor).filter((headKey) => minor[headKey] > balances.output[headKey]),
    overRcm = Object.keys(rcmMinor).filter((headKey) => rcmMinor[headKey] > balances.rcm[headKey]);
  if (overRcm.length)
    throw refuse(
      'That is more than the reverse-charge tax owed — ' +
        overRcm
          .map((headKey) => headKey.toUpperCase() + ' owed ' + toRupees(balances.rcm[headKey], currency) + ', paid ' + toRupees(rcmMinor[headKey], currency))
          .join('; ') +
        '.'
    );
  if (over.length)
    throw refuse(
      'That is more than the tax owed — ' +
        over
          .map((headKey) => headKey.toUpperCase() + ' owed ' + toRupees(balances.output[headKey], currency) + ', paid ' + toRupees(minor[headKey], currency))
          .join('; ') +
        '. Run the period close first, or correct the amount.'
    );
}
/** ACC-275: one lock per tax head of this shop (key gst|<head>, taken in ONE sorted call): a payment and a close of the same head — or two payments — read the head's balance one at a time */
const lockTaxHeads = (handle, entity, heads) => store.lockTaxHeads(handle, entity, heads);
const { payConflict, sameMinor, replayMismatchWords, replayAnswer } = require('./books-pay-replay'); /* the 409, the per-head equality, its words and the replayed answer */
/** the stored payment as { paid, rcm } by head — the debits of its own entry per ledger role (carried, not recomputed); another currency on the row refuses */
async function storedPayment(handle, entity, seen, pack, currency) {
  const rows = await store.entryDebitsByRole(handle, entity, seen.entry_id),
    stored = { paid: {}, rcm: {} };
  if (rows.some((row) => row.currency !== currency)) throw payConflict('That challan was recorded in another currency than this shop keeps its books in.');
  headsOf(pack).concat(remit.remitHeadsOf(pack)).forEach((x) => { /* B12: a PAYG-only (or GST + PAYG) payment replays as what it stored, never a false conflict */
    const output = rows.find((row) => row.role === x.output),
      reverseCharge = x.rcm && rows.find((row) => row.role === x.rcm);
    if (output) stored.paid[x.head] = output.dr_minor;
    if (reverseCharge) stored.rcm[x.head] = reverseCharge.dr_minor;
  });
  Object.assign(stored.paid, remit.paidRemitOf(pack, rows)); return stored; /* W-32 */
}
/** ACC-275: the challan is already posted → answer the STORED row (never the typed figures), or refuse a different amount or head; checked BEFORE any balance read */
async function replayedPay(handle, entity, ctx) {
  const stored = await storedPayment(handle, entity, ctx.seen, ctx.pack, ctx.currency);
  if (!sameMinor(stored.paid, ctx.paid) || !sameMinor(stored.rcm, ctx.rcm)) throw payConflict(replayMismatchWords(stored, ctx, toRupees));
  return replayAnswer(stored, ctx);
}
/** the payment as typed, checked: its challan reference, the mode it is paid from, its date, the amounts per head (the pack's heads and its remit heads) and the reverse-charge amounts; a plain question where one is missing */
function payRequestOf(shop, pack, span, body) {
  const currency = books.curOf(shop),
    words = payWords(pack);
  const ref = String(body.challan_no || body.payment_ref || '')
    .trim()
    .slice(0, 40);
  if (!ref) throw askRefusal(words.ask);
  const mode = String(body.bank || body.mode || 'bank');
  if (modesOf(shop).indexOf(mode) < 0) throw askRefusal('Paid from where? ' + modeList(modesOf(shop)) + '.');
  const date = dateOf(body, 'date', today(shop)); /* M1: the challan is dated the day it is paid — the period's own months are locked by its close */
  const paid = headAmounts(
    body.amounts,
    headsOf(pack).map((x) => x.head).concat(remit.remitHeadsOf(pack).map((x) => x.head)), /* W-32: PAYG withholding is paid with the BAS */
    currency,
    ''
  );
  const rcmPaid = headAmounts(
    body.rcm,
    rcmHeadsOf(pack),
    currency,
    'reverse-charge '
  ); /* reverse-charge liability paid by the same payment → Dr the rcm ledger · Cr the bank */
  if (!Object.keys(paid.heads).length && !Object.keys(rcmPaid.heads).length) throw askRefusal('How much was paid? Give the amount for at least one tax.');
  return { ref, mode, date, paid, rcmPaid };
}
/** the amounts of the TAX heads only: the GST overpay checks read what the tax owes, never the PAYG withholding paid beside it (that one is judged by its own period, books-remit-heads) */
const taxHeadsOnly = (pack, minor) => Object.fromEntries(headsOf(pack).filter((x) => minor[x.head] !== undefined).map((x) => [x.head, minor[x.head]]));
/** POST /gst/pay { fy, period | period, amounts: { <head>_minor … }, rcm?, bank, challan_no | payment_ref, date? } → the engine's tax payment (Dr output tax per head · Cr the bank) */
async function gstPay(entity, shop, body, by) {
  const pack = books.packOf(shop),
    currency = books.curOf(shop),
    words = payWords(pack),
    span = closeSpan(shop, body, pack);
  const { ref, mode, date, paid, rcmPaid } = payRequestOf(shop, pack, span, body); /* the typed payment, asked in words where it is not clear */
  return withEntity(entity, async (handle) => {
    await lockTaxHeads(handle, entity, Object.keys(paid.minor).concat(Object.keys(rcmPaid.minor))); /* ACC-275: before ANY read, so a pay racing a close or another pay waits */
    await mustBeOpen(handle, entity, shop, date);
    const source_ref = 'gstpay:' + ref;
    const seen = await store.entryBySource(handle, entity, source_ref);
    if (seen) return replayedPay(handle, entity, { seen, pack, currency, paid: paid.minor, rcm: rcmPaid.minor, ref, form: span.form });
    await refuseOverpayByPack(handle, entity, shop, pack, date, taxHeadsOnly(pack, paid.minor), rcmPaid.minor, currency, span); await remit.refuseRemitOverpay(handle, entity, shop, span, paid.minor, refuse); /* W-32: PAYG checked against THIS period's W2 less what was paid naming it */
    const posted = await postOwn(
      handle,
      entity,
      {
        type: eventNameOf(pack, 'tax_payment'),
        mode,
        heads: paid.heads,
        rcm: Object.keys(rcmPaid.heads).length ? rcmPaid.heads : undefined,
        date,
        currency: currency,
        ref,
        narration: words.narration + ' ' + ref,
        source_ref,
        tax_period: span.key /* ACC-336: the period this payment names (b849), never read from its date */
      },
      by,
      false,
      true
    );
    const out = Object.assign(span.form ? { payment_ref: ref } : { challan_no: ref, payment_ref: ref }, { paid_minor: paid.minor });
    return Object.assign(out, Object.keys(rcmPaid.minor).length ? { rcm_paid_minor: rcmPaid.minor } : {}, posted);
  });
}

/* ═══ 5. loans ════════════════════════════════════════════════════════════════════════════════════════════════════ */
const LOAN_ROLE = { secured: 'secured_loan', unsecured: 'unsecured_loan', overdraft: 'bank_od' };
const LOAN_ROLES = Object.keys(LOAN_ROLE).map((item) => LOAN_ROLE[item]);
const OPENING_LOAN = 'acct:'; /* BB-P1-1: the ref of a loan that stood in the opening balances (no loan:<ref> entry): 'acct:<code>' */
const notFound = (words) => Object.assign(new Error(words), { code: 'BOOKS_NOT_FOUND' });
/** the loan's yearly interest rate as typed: none → null, else a percentage from 0 to 100, else a plain question */
function loanRate(body) {
  if (body.rate == null || body.rate === '') return null;
  const rate = Number(body.rate);
  if (!(rate >= 0 && rate <= 100)) throw askRefusal('The interest rate is a percentage a year, between 0 and 100.');
  return rate;
}
/** a typed text, trimmed and cut to `max`; empty is a plain question (`question`) */
function requiredText(value, max, question) {
  const text = String(value || '').trim().slice(0, max);
  if (text) return text;
  throw askRefusal(question);
}
/** what the return was asked with: the period table's answers plus the one option this form takes (BAS: simpler; else the emirate) */
const askedWith = (periodTable, returnsDef, opts) => Object.assign({}, periodTable.asked, returnsDef.id === 'BAS' ? { simpler: opts.simpler } : { emirate: opts.emirate });
/** POST /loans { ref|client_ref, lender, amount, into, rate?, kind? } — a loan TAKEN: Dr where the money came in · Cr the loan account */
async function takeLoan(entity, shop, body, by) {
  const currency = books.curOf(shop);
  const ref = requiredText(body.ref || body.client_ref, 60, 'Give the loan a reference you will know it by (the sanction letter or loan number).');
  if (ref.startsWith(OPENING_LOAN)) throw askRefusal('A loan reference cannot start with "acct:" (that is how a loan of the opening balances is named).');
  const lender = requiredText(body.lender, 120, 'Who is the lender?');
  const amount = amountOf(body, 'amount', currency, { ask: 'How much was the loan?' });
  const into = String(body.into || body.bank || 'bank');
  if (modesOf(shop).indexOf(into) < 0) throw askRefusal('Where did the money come in? ' + modeList(modesOf(shop)) + '.');
  const kind = body.kind == null ? 'secured' : String(body.kind);
  if (!LOAN_ROLE[kind]) throw askRefusal('Is it secured, unsecured or an overdraft?');
  const rate = loanRate(body);
  const date = dateOf(body, 'date', today(shop));
  return postOwn(
    null,
    entity,
    {
      type: 'loan_taken',
      loan: LOAN_ROLE[kind],
      into,
      amount: toRupees(amount, currency),
      date,
      currency: currency,
      ref,
      narration: 'Loan from ' + lender + (rate != null ? ' at ' + rate + '% a year' : ''),
      source_ref: 'loan:' + ref
    },
    by
  );
}
/** FIN-92: the principal of an instalment is not more than the loan still owes (from the books, this loan only, the loan's own currency): 422 BOOKS_REFUSED saying what is outstanding */
async function refuseRepaymentAboveOutstanding(handle, entity, ref, principal, currency, instalmentRef) {
  if (!principal || (await store.entryBySource(handle, entity, instalmentRef))) return; /* the same instalment again is a replay: postEntry answers it, the loan is not judged twice */
  const owed = await store.loanOutstanding(handle, entity, ref, LOAN_ROLES);
  if (owed.currency && owed.currency !== currency) throw refuse('That loan is in ' + owed.currency + ', not ' + currency + ' — the instalment is not converted.', 'BOOKS_REFUSED');
  if (Money.diffMinor(principal, owed.minor, currency) > 0) throw refuse('That is more than the loan still owes — outstanding ' + books.named(Math.max(0, owed.minor), currency) + ', principal given ' + books.named(principal, currency) + '.');
}
/** the loan's own account (a ledger of the loan roles) for an instalment: a loan of the opening balances by its code, else the account the loan entry posted to; refused in words when there is no such loan, it was reversed, or it is not a loan */
async function loanAccountOf(handle, entity, chart, ref) {
  let acct;
  if (ref.startsWith(OPENING_LOAN)) { /* a loan of the opening balances: the loan-role account by code, with an opening balance; the Dr lands on its role (the engine's loan_repaid rule) */
    acct = chart.find((account) => String(account.code) === ref.slice(OPENING_LOAN.length) && LOAN_ROLES.indexOf(account.role) >= 0);
    if (!acct || chart.filter((account) => account.role === acct.role).length > 1 || !(await store.loanOutstanding(handle, entity, ref, LOAN_ROLES)).currency) throw notFound('No loan with that reference.'); /* two accounts of one loan role: the Dr would land on the role's, so neither is taken */
  } else {
    const loan = await store.entryBySource(handle, entity, 'loan:' + ref);
    if (!loan) throw notFound('No loan with that reference.');
    if (await store.entryBySource(handle, entity, 'reverse:' + loan.entry_id)) throw refuse('That loan was reversed, so it takes no instalment. Take the loan again under a new reference.'); /* the loan's reversal, the one reader alreadyReversed uses */
    acct = ((await store.entry(handle, entity, loan.entry_id)).lines || []).map((item) => chart.find((account) => String(account.account_id) === String(item.account_id))).find((item) => item && LOAN_ROLES.indexOf(item.role) >= 0);
    if (!acct) throw refuse('That entry is not a loan.');
  }
  return acct;
}
/** the instalment's reference as stored: FIN-92, the loan is read back as everything before the LAST colon, so this part holds none; FIN-259: a bank line's own reference is kept, its colon written as ~, and never posted where the line cannot be claimed (b971) */
async function instalmentStored(cref) {
  const stored = require('./bank-source-ref').instalmentRef(cref);
  if (stored.includes(':')) throw askRefusal('The instalment reference cannot hold a colon — use the month or the bank number.');
  if (stored !== cref && !(await require('./schema').hasTable('books_bank_line'))) throw askRefusal(require('./not-migrated').waiting('Booking a loan instalment from a bank line', false, 'Nothing was posted.'));
  return stored;
}
/** POST /loans/:ref/emi { principal, interest, from?, date, client_ref } — the bank's split AS GIVEN: Dr the loan · Dr interest · Cr the bank */
async function loanEmi(entity, shop, ref, body, by) {
  const currency = books.curOf(shop);
  const cref = refOf(body);
  if (!cref) throw askRefusal("Give this instalment a reference (the month, or the bank's number) so a second tap does not record it twice.");
  const stored = await instalmentStored(cref);
  const principal = amountOf(body, 'principal', currency, { optional: true, zero: true }) || 0;
  const interest = amountOf(body, 'interest', currency, { optional: true, zero: true }) || 0;
  if (!principal && !interest) throw askRefusal('How much of the instalment was the loan and how much interest? Give the split from the bank.');
  const from = String(body.from || body.bank || 'bank');
  if (modesOf(shop).indexOf(from) < 0) throw askRefusal('Paid from where? ' + modeList(modesOf(shop)) + '.');
  const date = dateOf(body, 'date', today(shop));
  return withEntity(entity, async (handle) => {
    await store.lockLoan(handle, entity, ref); /* before the reads, for EVERY instalment (interest-only too): a reversal of this loan takes the same lock, so the two never interleave */
    const chart = await store.accounts(handle, entity);
    const acct = await loanAccountOf(handle, entity, chart, ref);
    await refuseRepaymentAboveOutstanding(handle, entity, ref, principal, currency, 'emi:' + ref + ':' + stored);
    return postOwn(
      handle,
      entity,
      {
        type: 'loan_repaid',
        loan: acct.role,
        principal: toRupees(principal, currency),
        interest: toRupees(interest, currency),
        from, date, currency: currency,
        ref: ref + '/' + stored,
        narration: 'Instalment on loan ' + ref,
        source_ref: 'emi:' + ref + ':' + stored,
        bank_ref: cref /* read only when it is a bank line's: the line is claimed for this entry (FIN-207) */
      },
      by
    );
  });
}

/** the lender as takeLoan wrote it into the narration ("Loan from <lender>[ at <rate>% a year]") — the narration is the one place the lender is kept, so the read takes it back out; '' when the words are not ours */
const lenderOf = (narration) => String(narration || '').replace(/^Loan from /, '').replace(/ at [0-9.]+% a year$/, '');
/** GET /loans?page&limit → { loans: [{ ref, lender, opening_minor, outstanding_minor, currency, taken_on }], total, page, limit } — the picker's list (bank line → loan instalment); the outstanding is the posted journal's (store.loanBalances, the ONE read FIN-92's cap uses), never worked out here */
async function listLoans(entity, shop, query) {
  const pg = pageLimit.pageArgs({ page: (query || {}).page, limit: (query || {}).limit || store.PAGE_DEFAULT }, store.PAGE_DEFAULT, store.PAGE_MAX); /* DISCIPLINES §2: no page asked = the first page at the default size, as the other books lists (party bills, day book) */
  const read = await withEntity(entity, (handle) => store.loanBalances(handle, entity, LOAN_ROLES, { page: { limit: pg.limit, offset: pg.offset } }));
  const loans = read.rows.map((loan) => ({ ref: loan.ref, lender: loan.acct_name || lenderOf(loan.narration), opening_minor: loan.opening_minor, outstanding_minor: loan.outstanding_minor, currency: loan.currency, taken_on: loan.taken_on }));
  return pageLimit.pageOut('loans', loans, pg, read.total);
}
/**
 * DEC lodged-net (Athi may overturn): GET /gst/lodged → { currency, periods: [{ period, net_minor, closed_at, source }] } — for the periods of a year the owner DECLARED lodged (the year close's recorded word), the net each tax close carried
 * in its own entry (journal_entry.tax_close, b854): what the period owed before payments. closed_at is the day the CLOSE was posted, NOT a lodgement date (nothing stores one: the books stay "Prepared, not lodged"). A period with no
 * carried close (nothing to set off, or closed before b854) is left out: never worked out here. A refund period carries net 0 (the close holds surplus apart as carried_minor).
 */
async function lodgedPeriods(entity, shop) {
  const currency = books.curOf(shop);
  return withEntity(entity, async (handle) => {
    const rows = await store.periods(handle, entity, null),
      states = await returnStatesFor(handle, entity, shop, rows),
      past = require('./books-year-past'),
      lodged = [];
    /* the declaration is read off the period's MONTHS (the year close's own words), never off `how`: a period closed by its own set-off entry reads how 'set_off' and would never be found (real Postgres, LG-2) */
    for (const year of states.values()) for (const item of year.periods) if (item.closed && (await past.howYearClosed(handle, entity, shop, item, rows)) === 'declared_lodged') lodged.push(item);
    const ready = await store.taxColumnsReady();
    const closes = lodged.length && ready.close ? await store.taxClosesOf(handle, entity, lodged.map((item) => 'gstclose:' + item.key)) : [];
    const byRef = new Map(closes.map((row) => [row.source_ref, row]));
    const periods = (await lodgedEntries(handle, entity, shop, lodged, byRef)).sort((first, second) => (first.period < second.period ? -1 : 1));
    return { currency, periods, note: 'closed_at is the day the tax close was posted, not the lodgement date; ' + PREPARED.toLowerCase() };
  });
}
/** the lodged periods as their entries, each period once, in the order read: a posting made after the close is said (RC2: the stored net stays what was shown), a pack version that moved since the close is a loud receipt (ACC-420) */
async function lodgedEntries(handle, entity, shop, lodged, byRef) {
  const pack = books.packOf(shop), seen = new Set(), periods = [];
  for (const item of lodged) {
    const row = byRef.get('gstclose:' + item.key), entry = seen.has(item.key) ? null : await require('./books-period-taxed').lodgedEntry(handle, entity, pack, item, row);
    if (entry) seen.add(item.key);
    else continue;
    const receipt = require('./books-pack-pin').lodgedCheck(row.tax_close.pack_version, books.packOf(shop, item.start).version, item.key);
    periods.push(receipt ? Object.assign(entry, { pack_mismatch: receipt }) : entry);
  }
  return periods;
}
/* ═══ 6. accruals ═════════════════════════════════════════════════════════════════════════════════════════════════ */
const ACCRUALS = ['outstanding', 'prepaid', 'accrued_income', 'income_in_advance'];
/** the first day of the period after the one `date` falls in — where the accrual turns back */
function reversalDate(shop, date) {
  const pack = books.packOf(shop),
    packs = engines.packs(),
    fiscalYear = packs.fiscalYearOf(date, pack),
    periodNo = packs.periodOf(date, pack);
  return books.addDays(packs.periodRange(fiscalYear, periodNo, pack).end, 1);
}
/** POST /accruals { ref|client_ref, kind, class, amount, date } — at a period end; it comes back on the first day of the next period (reverses_on) */
async function accrue(entity, shop, body, by) {
  const currency = books.curOf(shop);
  const ref = String(body.ref || body.client_ref || '')
    .trim()
    .slice(0, 60);
  if (!ref) throw askRefusal('Give the accrual a reference (e.g. ELEC-2026-09).');
  const kind = String(body.kind || '');
  if (ACCRUALS.indexOf(kind) < 0) throw askRefusal('Is it an outstanding expense, a prepaid expense, income accrued, or income received in advance?');
  const ledgerClass = String(body.class || '').trim();
  if (!ledgerClass) throw askRefusal('Which expense or income ledger is it for?');
  const amount = amountOf(body, 'amount', currency, { ask: 'How much?' });
  const date = dateOf(body, 'date', today(shop));
  const posted = await postOwn(
    null,
    entity,
    {
      type: 'accrual',
      kind,
      class: ledgerClass,
      amount: toRupees(amount, currency),
      date,
      currency: currency,
      ref,
      narration:
        String(body.narration || '')
          .trim()
          .slice(0, 200) || 'Accrual ' + ref,
      source_ref: 'accrual:' + ref
    },
    by
  );
  return Object.assign({ ref, kind, reverses_on: reversalDate(shop, date) }, posted);
}
/** the posted accrual entry and its lines, each with its ledger account (acct); a plain "not found" when there is no accrual under that reference */
async function accrualWithLines(handle, entity, ref) {
  const head = await store.entryBySource(handle, entity, 'accrual:' + ref);
  if (!head) throw Object.assign(new Error('No accrual with that reference.'), { code: 'BOOKS_NOT_FOUND' });
  const full = await store.entry(handle, entity, head.entry_id),
    chart = await store.accounts(handle, entity);
  const lines = (full.lines || []).map((item) => Object.assign({}, item, { acct: chart.find((account) => String(account.account_id) === String(item.account_id)) || {} }));
  return { full, lines };
}
/** the kind of an accrual from the ledger roles its entry touched, and the role that stays fixed on a reversal (the other side is the class): { kind, fixed } */
function accrualKindOf(roles) {
  const fixed = ['prepaid_expenses', 'accrued_income', 'income_in_advance'].find((role) => roles.indexOf(role) >= 0) || null;
  return { kind: fixed === 'prepaid_expenses' ? 'prepaid' : fixed || 'outstanding', fixed };
}
/** POST /accruals/:ref/reverse { date?, client_ref? } — the engine's own reversal (reverse: true, reverses: ref); due from the first day of the next period */
async function reverseAccrual(entity, shop, ref, body, by) {
  const currency = books.curOf(shop);
  return withEntity(entity, async (handle) => {
    const { full, lines } = await accrualWithLines(handle, entity, ref),
      { kind, fixed } = accrualKindOf(lines.map((item) => item.acct.role));
    const other = lines.find((item) => (fixed ? item.acct.role !== fixed : item.dr_minor > 0)) || lines[0];
    const dueOn = reversalDate(shop, engines.ymd(full.posting_date));
    const date = dateOf(body, 'date', dueOn);
    if (date < dueOn) throw refuse('This accrual turns back on ' + dueOn + ', the first day of the next month — not before.');
    if (date > today(shop)) throw refuse('This accrual turns back on ' + date + ' — it is not due yet.');
    return postOwn(
      handle,
      entity,
      {
        type: 'accrual',
        kind,
        class: other.acct.code,
        amount: toRupees(full.total_minor, currency),
        date,
        currency: currency,
        reverse: true,
        reverses: ref,
        ref: ref + '/rev',
        narration: 'Reversal of accrual ' + ref,
        source_ref: 'accrual-rev:' + ref
      },
      by,
      true
    );
  });
}

/* ═══ 7. contra ═══════════════════════════════════════════════════════════════════════════════════════════════════ */
/** POST /contra { from, to, amount, date, client_ref } — cash ↔ bank ↔ UPI (the engine refuses the same account on both sides) */
/** the engine's contra event for a typed move — ONE builder, read by the POST /contra route and by the "＋ Entry" preview */
function contraEvent(shop, body) {
  const currency = books.curOf(shop);
  const from = String(body.from || '').trim(),
    to = String(body.to || '').trim();
  if (!from || !to) throw askRefusal('Moved from where, to where? cash, bank, upi or card.');
  const amount = amountOf(body, 'amount', currency, { ask: 'How much was moved?' });
  const date = dateOf(body, 'date', today(shop));
  const ref = refOf(body);
  return {
    type: 'contra',
    from,
    to,
    amount: toRupees(amount, currency),
    date,
    currency: currency,
    narration:
      String(body.narration || '')
        .trim()
        .slice(0, 200) || 'Moved from ' + from + ' to ' + to,
    source_ref: require('./bank-source-ref').sourceRefOf('contra', ref)
  };
}
/** a typed move with no words of its own is worded with the two accounts' NAMES ("Moved from Cash on hand to Business bank account"), never their codes; a typed narration wins, a key the chart does not know stays as typed */
function contraNarrated(body, nameOf) {
  if (String(body.narration || '').trim()) return body;
  return Object.assign({}, body, { narration: 'Moved from ' + nameOf(body.from) + ' to ' + nameOf(body.to) });
}
/** the name of the account a key (a code or a role) points at in the shop's chart index, else the key as typed */
function chartNameOf(chartIndex) {
  return (key) => {
    const typed = String(key == null ? '' : key).trim(),
      found = chartIndex.byCode.get(typed) || chartIndex.byRole.get(typed);
    return found && found.name ? found.name : typed;
  };
}
async function contra(entity, shop, body, by) {
  if (String(body.narration || '').trim()) return postOwn(null, entity, contraEvent(shop, body), by);
  /* no words typed: ONE transaction reads the chart for the names and posts the entry on the same handle */
  return withEntity(entity, async (handle) => {
    const worded = contraNarrated(body, chartNameOf(await books.chartOf(handle, entity)));
    return postOwn(handle, entity, contraEvent(shop, worded), by);
  });
}

/* ═══ THE SHOP'S OWN RETURN (BAS1, engines v1.39.0) — BAS (AU) · VAT201 (AE): a READ of the posted books, dispatched to the pack by gst-returns.returnFor ═══
   Nothing is recomputed here: the period's movements are the account_balance rows the writer already keeps (one per account per month), summed by code and
   handed to the engine by ROLE; the engine's `roles` on each box are joined back to the shop's chart so every figure opens the ledgers it counts.
   India is refused by name — its GSTR-1 / 3B are read from the frozen invoices on the rail (routes/tax.js GET /api/tax/gstr), not from the ledgers. */
const gstReturns = () => require('./gst-returns');
const PREPARED = 'Prepared, not lodged';
/**
 * FIN-174 · periodsOfYear(pack, fiscalYear, frequency) → gst-returns.periodsFor's answer for ONE financial year ({ ok, form, periods } | { ok: false, why }): the ONLY door to the engine's BAS period table
 * outside this file (guard: tests/fin174-one-period-generator.test.cjs). The To do's overdue row, the firm's rows, the credit-wait due days and the books-start outside row all ask it, so no reader builds a table of its own.
 */
const periodsOfYear = (pack, fiscalYear, frequency) => gstReturns().periodsFor(pack, { fy: fiscalYear, frequency: frequency === 'monthly' ? 'monthly' : 'quarterly' });
/** Australia's BAS periods (quarterly or monthly) for the financial year that holds the day, the one before, and any past year the books hold */
function basPeriods(pack, query, onDay, bookYears) {
  const packs = engines.packs(), fiscalYear = packs.fiscalYearOf(onDay, pack),
    prev = packs.fiscalYearOf(books.addDays(packs.fyRange(fiscalYear, pack).start, -1), pack),
    frequency = query.frequency === 'monthly' ? 'monthly' : 'quarterly',
    out = [];
  for (const y of require('./books-year-past').pastReturnYears(bookYears, prev, fiscalYear)) {
    const table = periodsOfYear(pack, y, frequency);
    if (!table.ok) throw refuse(table.why);
    out.push(...table.periods);
  }
  return { periods: out, asked: { frequency } };
}
/** the UAE's VAT201 periods by the FTA stagger (asked, never guessed): the year before and this one; none and a question when the stagger is not given */
function vatPeriods(pack, query, onDay) {
  const stagger = query.stagger == null || query.stagger === '' ? null : String(query.stagger).toLowerCase(),
    year = Number(onDay.slice(0, 4)),
    out = [];
  if (!stagger) {
    const none = gstReturns().periodsFor(pack, { year });
    return { periods: [], asked: { stagger: null }, needs: 'stagger', why: none.why };
  }
  for (const y of [year - 1, year]) {
    const table = gstReturns().periodsFor(pack, { stagger, year: y });
    if (!table.ok) throw refuse(table.why);
    out.push(...table.periods);
  }
  return { periods: out, asked: { stagger: /^\d$/.test(stagger) ? Number(stagger) : stagger } };
}
/** the pack's period table (gst-returns.periodsFor), for the year that holds `day` and the one before — AU by financial year, AE by the FTA stagger (never guessed) */
function returnPeriods(pack, query, onDay, bookYears) {
  const returnsId = (pack.returns || {}).id;
  if (returnsId === 'BAS') return basPeriods(pack, query, onDay, bookYears);
  if (returnsId === 'VAT201') return vatPeriods(pack, query, onDay);
  return ownPeriods(pack, onDay, query);
}
/** W-48: a pack that asks its shop the return period (returns.periodChoices) and has no usable answer yet → { periods: [], needs, why, code? }, said not guessed; null = the table can be built */
function periodNeeds(returnsDef, asked) {
  const name = returnsDef.short || returnsDef.id;
  if (!asked.frequency) return { periods: [], asked: {}, needs: 'period', why: 'Pick how often the ' + name + ' is filed under Country setup, Return period: the periods are not guessed.' };
  if (asked.frequency === '6-monthly' && !asked.balance_month) {
    return { periods: [], asked: { frequency: asked.frequency }, needs: 'balance_month', code: NEEDS_BALANCE_MONTH, why: 'A six-monthly return ends in the balance-date month and six months on, and the balance month is not stored yet, so no period is guessed.' };
  }
  return null;
}
/** one year's period table of a pack that names its own, as the engine answers it (the caller refuses it in words when it is not ok) */
function ownYearTable(pack, asked, year) {
  return gstReturns().periodsFor(pack, { year, frequency: asked.frequency, stagger: asked.stagger, balance_month: asked.balance_month });
}
/** the choices of the asked return period handed back with the answer (a pack that asks none echoes none) */
function askedEcho(wants, asked) {
  return wants ? { frequency: asked.frequency, stagger: asked.stagger || null } : {};
}
/** the sentence for a period table the engine refused: the asked return period is not one the pack offers, else the table's own reason */
function unknownPeriodWords(returnsDef, table, wants) {
  return wants ? 'That return period is not one the ' + (returnsDef.short || returnsDef.id) + ' pack offers.' : table.why;
}
/** of next year's table only the periods already started; any other year's whole */
const startedOnly = (rows, nextYear, onDay) => (nextYear ? rows.filter((row) => row.start <= onDay) : rows);
/** R5: any other pack that names its periods (a new country's returns.periods reads { year }) — the year before, this one, and of the next year only those already started (a pack that keys a period by the year it ENDS in, New Zealand, has December's there); none → no periods */
function ownPeriods(pack, onDay, query) {
  const returnsDef = pack.returns || {};
  if (typeof returnsDef.periods !== 'function') return { periods: [], asked: {} };
  const asked = query || {},
    year = Number(onDay.slice(0, 4)),
    periods = [],
    wants = Array.isArray(returnsDef.periodChoices) && returnsDef.periodChoices.length > 0;
  const waiting = wants ? periodNeeds(returnsDef, asked) : null;
  if (waiting) return waiting;
  for (const y of [year - 1, year, year + 1]) {
    const table = ownYearTable(pack, asked, y);
    if (!table.ok) throw refuse(unknownPeriodWords(returnsDef, table, wants), wants ? 'RETURN_PERIOD_UNKNOWN' : undefined);
    periods.push(...startedOnly(table.periods, y > year, onDay));
  }
  return { periods, asked: askedEcho(wants, asked) };
}
const { settledOf, eventNameOf } = require('./books-period-taxed');
/** the period's ledger MOVEMENTS by account — the monthly balance rows (party-less grain) of every month from `start` to `end`, summed by code; roles from the chart */
async function movementsBetween(handle, entity, ctx, start, end, paygFrequency) {
  const packs = engines.packs(),
    shopCurrency = require('./books').curOf(ctx.s), /* the shop's currency: every movement below is added and taken off in it (CUR-1) */
    months = [],
    byCode = Object.create(null);
  for (let d = start.slice(0, 7) + '-01'; d <= end; d = nextMonth(d)) months.push({ fy: packs.fiscalYearOf(d, ctx.pack), period: Number(packs.periodOf(d, ctx.pack)) });
  for (const fiscalYear of Array.from(new Set(months.map((item) => item.fy)))) {
    if (ctx.years.length && ctx.years.indexOf(fiscalYear) < 0) continue; /* a year with no rows at all: nothing moved */
    (await store.yearRows(handle, entity, fiscalYear))
      .map((item) => engines.balanceOf(item, store.ZERO))
      .forEach((item) => {
        if (item.party || !months.some((month) => month.fy === fiscalYear && month.period === Number(item.period)))
          return; /* the account grain only — the party rows are the same money again */
        const totals = byCode[item.code] || (byCode[item.code] = { dr: 0, cr: 0 });
        totals.dr = moneyOps.addMinor(totals.dr, item.dr_minor, shopCurrency);
        totals.cr = moneyOps.addMinor(totals.cr, item.cr_minor, shopCurrency);
      });
  }
  /* W2-BOOKS: the period's own set-off and statutory payment entries move the tax ledgers but are not sales or purchases — the form's boxes leave them out
     (1A is the GST on sales, not what was left after the set-off). ONE reader of them: books-period-taxed.settledOf — the Ledger page's "left out" line reads the same one. */
  const settled = await settledOf(handle, entity, ctx.pack, start, end);
  Object.keys(settled.byCode).forEach((code) => {
    const sums = byCode[code];
    if (sums) {
      sums.dr = moneyOps.diffMinor(sums.dr, settled.byCode[code].dr, shopCurrency);
      sums.cr = moneyOps.diffMinor(sums.cr, settled.byCode[code].cr, shopCurrency);
    }
  });
  const rows = Object.keys(byCode)
    .sort()
    .map((code) => {
      const account = ctx.chart.find((x) => String(x.code) === code) || {};
      return { code, role: account.role || null, name: account.name || null, dr_minor: byCode[code].dr, cr_minor: byCode[code].cr };
    });
  const asks = await require('./books-period-taxed').addTaxedRows(handle, entity, ctx, start, end, rows, paygFrequency); /* the taxed income on a non-sales ledger (AU G1) and the postings that carried the tax (AE box 9) */
  return Object.assign({ rows, asks, leftOut: settled.entries }, await require('./books-movedin-tax').relabel(handle, entity, ctx, start, end, rows)); /* BAS-FROM-IMPORT-1: the moved-in journals' GST read as output / input rows, held entries out */
}
/**
 * GET /returns?period&frequency&simpler&stagger&emirate → { currency, pack, form, name, short, authority, portal, prepared, asked, periods: [{ period, label, start, end, due,
 *   frequency, ended }], period, boxes: [{ code, label, amount_minor, tax_minor, roles, accounts: [{ code, name }], note }], payable_minor, refund_minor, net_minor, notes, cite,
 *   emirates? · staggers? (AE: the pack's own tables for the pickers) · needs: 'stagger' + why (AE, until the FTA stagger is given — nothing is guessed) }.
 * The chosen period: `period` as the pack names it ('2026-Q1' · '2026-07' · '2026-02/2026-04'), else the latest one that has ended, else the first. `simpler` (AU): '0' asks the
 * full BAS (G2 G3 G10 G11); default Simpler BAS. India → 422 RETURN_FROM_RAIL (its GSTR is read from the rail, GET /api/tax/gstr).
 */
/** the period a return is read for: the one named, else the one holding `on`, else THE ONE DEFAULT (AT-03): the EARLIEST period that has ended and is not yet closed (the one needing action first, overdue or unlodged - P2-4, 28 Nov; a part period is never the default while one needs action), else the one running today, else the latest that has ended, else the first */
function choosePeriod(periods, query, on, shopDay) {
  return namedPeriod(periods, query && query.period) || holding(periods, on) || needsAction(periods) || holding(periods, shopDay) || periods.filter((item) => item.ended).pop() || periods[0];
}
/** P2-4: the EARLIEST ended, unclosed period the books hold (a period the books carry a state for); a table with no states at all (a period before the books began carries none) falls back to the latest ended, unclosed one */
function needsAction(periods) {
  const due = periods.filter((item) => item.ended && !item.closed && !item.before_books);
  return due.find((item) => item.state !== undefined) || due.pop();
}
/** the period that holds a day (none when no day is given) */
const holding = (periods, day) => (day ? periods.find((item) => item.start <= day && day <= item.end) : null);
/** of these periods: the first that has entries, and every one with none */
async function sortByEntries(open, hasEntries) {
  let first = null;
  const empty = [];
  for (const item of open) {
    if (!(await hasEntries(item))) empty.push(item);
    else first = first || item;
  }
  return { first, empty };
}
const endedOpen = (periods) => periods.filter((item) => item.ended && !item.closed && !item.before_books && item.state !== undefined);
const namedEmpty = (empty) => (empty.length ? { period: empty[0].period, label: empty.map((item) => item.label).join(', '), count: empty.length } : null);
/** the period the page opens on. Nothing named: the first ended, still-open one that HAS entries, else the running one; every ended, open one with none stays named (late_empty) */
async function openedPeriod(periods, query, onDay, shopDay, hasEntries) {
  const period = choosePeriod(periods, query, onDay, shopDay), running = !(query && query.period) && !onDay && holding(periods, shopDay);
  if (!running || !period || !period.ended) return { period, lateEmpty: null };
  const open = endedOpen(periods), { first, empty } = await sortByEntries(open.length ? open : [period], hasEntries);
  return { period: first || running, lateEmpty: namedEmpty(empty) };
}
/** has a period any entry at all */
const entriesReader = (handle, entity, ctx) => async (item) => !!(await movementsBetween(handle, entity, ctx, item.start, item.end)).rows.length;
/** the form's own options from the query: BAS simpler (default on), VAT201 emirate */
function returnOptions(returnsDef, query) {
  const opts = {};
  if (returnsDef.id === 'BAS') opts.simpler = !(query && (query.simpler === '0' || query.simpler === 'false' || query.simpler === false));
  if (returnsDef.id === 'VAT201') opts.emirate = query && query.emirate ? String(query.emirate) : null;
  return opts;
}
/** the form's boxes, each with the ledgers it counts: the box's ROLES in the form's order (the amount ledgers, then the tax ledger), each once, plus the ledgers of the rows a row-only role sits on (W-40) */
function boxesOf(chart, filedBoxes, rows) {
  const accountsOf = (roles) =>
    require('./books-box-rows').withRowLedgers(
      roles.reduce((nestedOut, role) => nestedOut.concat(chart.filter((item) => !item.is_group && item.role === role).map((item) => ({ code: String(item.code), name: item.name }))), []),
      roles, rows, chart
    );
  return filedBoxes.map((item) => ({
    code: item.code,
    label: item.label,
    amount_minor: item.amount_minor,
    tax_minor: item.tax_minor,
    roles: item.roles,
    accounts: accountsOf(item.roles),
    note: item.note
  }));
}
/** pack pinning: the pack in force on the period's own first day (a return is read under the version it belongs to); ctx.pack follows it */
function packInForceOn(shop, ctx, pack, period) {
  const pinned = books.packOf(shop, period.start);
  if (pinned.version === pack.version) return pack;
  ctx.pack = require('./books-engines').packWith(pinned, ctx.chart);
  return ctx.pack;
}
/**
 * ACC-290 part A (read-only): "A$X of 0% sales need a GST kind". The pack's `returns.unknownKind` row names the plain sales role; the books are asked once for the 0% lines on it.
 * → null when the pack has no such row (not yet adopted, or no ledger return) or nothing is waiting; else { kind, role, count, total_minor, currency, kinds, boxes, ask, why } —
 * the count (JOURNAL lines) and the total in the shop's currency, plus `items` (the catalogue's 0% slabs and items still to answer, a separate figure) and `slabs` [{ id, name, suggested }] (a suggestion from the slab's own name, never saved). Never defaults the 0% to a free kind (DECISIONS.md:1497) and never posts.
 */
async function unknownKindNeed(handle, entity, pack, period, currency, charges) {
  const row = pack.returns && pack.returns.unknownKind;
  if (!row || charges !== true) return null; /* a shop that charges no tax (unregistered, composition, no tax id) or has not said sends rate 0 on EVERY line: nothing is asked of it (critic change 3b); shopChargesTax answers true only for a shop that does */
  const found = await store.zeroRateSales(handle, entity, period.start, period.end, row.role, currency);
  if (!found.lines || !(found.total_minor > 0)) return null; /* a reclass journal nets the amount to nothing: the note is gone (change 4) */
  const waiting = await store.zeroRateKindless(handle, entity);
  const slabs = waiting.slabs.map((slab) => Object.assign({ id: slab.id, name: slab.name }, { suggested: require('./supply-kind').suggestFromName(slab.name, pack.id) }));
  return {
    kind: row.id, role: row.role, count: found.lines, total_minor: found.total_minor, currency, kinds: row.kinds.slice(), boxes: row.boxes.slice(), ask: row.ask, why: row.why,
    items: waiting.slab_count + waiting.item_count, slabs
  };
}
/** the optional keys of a return's answer: closed_state (BAS-CLOSED-STATE-1: a period closed by its own close says what was paid for it and when; words and the Close button come from it) and needs_answer (omitted when nothing waits, as `needs` is: the contract lists it optional) */
async function withOptionalKeys(out, read) {
  if (read.lateEmpty) out.late_empty = read.lateEmpty;
  const closedState = await require('./books-closed-state').closedStateOf({ closeSpan, namedPayments, gstStillOwed, today }, read.handle, read.entity, read.shop, read.query, read.period, out); if (closedState) out.closed_state = closedState; if (read.need) out.needs_answer = read.need; if (out.period && out.period.handled_outside) out.outside_words = require('./books-start').outsideWords(read.shop); return out; /* MOVEIN-PAST-YEAR-2: the one sentence why a moved-in period is read-only */
}
const askedDay = (query, callerHandle, shop) => { const given = query && /^\d{4}-\d{2}-\d{2}$/.test(String(query.on || '')) ? String(query.on) : null; return callerHandle || (given && given <= today(shop)) ? given : null; }; /* the day a return is asked for (?on=YYYY-MM-DD) or null. AT-03: a day AFTER today is a future period (the grant view sends the end of the year under review): not a pick, so choosePeriod's one default decides; a caller inside its own transaction keeps the day it asked for */
/* PR1 (2026-10-13), additive: `q.on` (YYYY-MM-DD) asks for the period that CONTAINS that day (the parallel-run compare holds a snapshot's period end), and `h0` runs
   the read inside the caller's own transaction (the compare reads its statements and this return in one) — without either, unchanged */
async function taxReturn(entity, shop, query, callerHandle, inner) {
  const currency = books.curOf(shop),
    pack0 = books.packOf(shop),
    on = askedDay(query, callerHandle, shop),
    asOfDay = on || today(shop);
  const unregistered = (await require('./country-setup').registrationOfShop(entity)) === 'unregistered'; /* GREY-AU (U-F-09): the shop SAID so (never 'unknown'); read before the transaction, as the till does */
  if (!pack0.returns || !pack0.returns.id) return require('./books-return-registration').noLedgerReturn(pack0, unregistered, currency, PREPARED, noReturnRefusal);
  /** the return read inside one transaction: periods (owed from the books start), the chosen period's movements, the engine's boxes, then the answer with its notes and pickers */
  const readReturn = async (handle) => {
    const ctx = await books.ledgerCtx(handle, entity); let pack = ctx.pack,
      returnsDef = pack.returns;
    query = await heldAnswersInto(handle, entity, pack, query); /* AE-F-03: the Emirate and the VAT period the owner gave at setup; a value the screen sends still wins */
    const base = { currency: currency, pack: pack.id, form: returnsDef.id, name: returnsDef.name, short: returnsDef.short, authority: returnsDef.authority, portal: returnsDef.portal, prepared: PREPARED };
    if (inner && inner.window) return require('./books-cash-ground').windowRead({ handle, entity, ctx, pack, base, window: inner.window, currency, moved: await movementsBetween(handle, entity, ctx, inner.window.start, inner.window.end) }); /* CTRY-149: an internal window read (own turnover), basis forced to accrual; no route can send it */
    if (unregistered) return require('./books-return-registration').unregisteredAnswer(base, pack.id, returnsDef); /* no BAS to lodge: the sentence, the page greys Close with it */
    const periodTable = returnPeriods(pack, query || {}, asOfDay, ctx.years);
    const monthRows = await store.periods(handle, entity, null); /* 1138: the ONE books-start rule (first month holding an entry) */
    const owed = await require('./books-return-registration').owedPeriods(handle, entity, periodTable.periods, (await require('./books-start').owedDataFromOf(handle, entity, shop, monthRows)).day); /* MOVEIN-PAST-YEAR-2: the BAS list shows the moved-in periods too (read-only, handled_outside); RW-05 · PATTERN-A: the books' start (lib/books-start), the registration day: nothing before either is shown as owed */
    const periods = require('./books-start').markOutside(require('./books-year-past').withStates(owed.table, await returnStatesFor(handle, entity, shop, monthRows), today(shop), require('./books-start').floorOf(owed.start, shop)), shop); /* PAST-YEARS: each period carries its close state */
    if (periodTable.needs) return withPickers(Object.assign(base, needsAnswer(periodTable, periods, returnsDef)), returnsDef); /* W-51: the choices come with the question, so a shop that has chosen nothing can pick */
    const opened = await openedPeriod(periods, query, on, asOfDay, entriesReader(handle, entity, ctx));
    let period = opened.period;
    if (!period) throw refuse('No ' + returnsDef.short + ' period is known for ' + asOfDay + '.');
    pack = packInForceOn(shop, ctx, pack, period); returnsDef = pack.returns; /* pack pinning: the period is read under the version in force on its own first day */
    const movements = await movementsBetween(handle, entity, ctx, period.start, period.end, query && query.payg_period); /* W1 / W2 read the shop's held PAYG frequency */
    const need = await unknownKindNeed(handle, entity, pack, period, currency, await shopChargesTax(handle, entity, shop)); /* the to-do reads this same door (EGM-T1): one definition of "the shop charges tax" */
    const basis = await require('./books-return-tax-basis').optionsFor(handle, entity, ctx, pack, period); if (basis.refusal) throw refuse(basis.refusal); /* the shop's dated tax basis: cash reads the documents and their payments */
    const opts = Object.assign(optionsWithNeed(returnOptions(returnsDef, query), need), basis.opts);
    const booksNet = require('./books-return-bridge').booksNetOf(pack, movements.rows, currency); /* the posted GST before the re-tag: the bridge's left side */ const position = await require('./books-credit-waits').onRows(movements.rows, basis, { handle, entity, shop, pack, end: period.end, periods, asOfDay, spans: [period] }); /* CREDIT WAITS: a purchase over the threshold with no tax invoice held leaves this return until it is held; the period's own days: a refund against a waiting purchase leaves with it only in the month of the refund */ const ledgerRows = movements.rows.filter((item) => item.role);
    const filed = gstReturns().returnFor(pack, period.period, ledgerRows, opts); if (!filed.ok) throw refuse(filed.why);
    const { marked, based, boxes } = require('./books-box-rows').returnBoxes({ pack, period, ledgerRows, opts, currency, need }, boxesOf(ctx.chart, filed.boxes, ledgerRows));
    const groundWords = async () => require('./books-cash-ground').noteWords(handle, entity, shop, pack, asOfDay, !!basis.opts); /* CTRY-149: a shop read on cash: the ground missing, or both limits looking over: words only */ const notes = await require('./books-return-tax-basis').notesAsked(inner, async () => require('./books-return-tax-basis').notesWith(notesOf(filed, movements, returnsDef.id, await groundWords()), { marked, based, ledgerRows, currency, cash: !!basis.opts, handle, entity, period, position, chart: ctx.chart })); /* FABLE-1130-17: words only, no figure moves */
    const out = require('./books-box-rows').returnAnswer(base, { asked: askedWith(periodTable, returnsDef, opts), periods, period, stage: require('./books-year-past').returnStage(period, PREPARED), moved_in: movements.moved_in, boxes, notes, filed }); /* YE-F-06: ONE stage word from the period's state */
    await require('./books-return-tax-basis').addBasisKeys(out, { position, basis, filed, handle, entity, pack, currency, period, boxes, shop, booksNet, asOfDay, inner }); /* the credit claimed with no tax invoice held (carried, figures unchanged) · credit_waiting: omitted for a pack with no creditWaits · tax_basis on every answer, cash_waiting when documents are held */
    await withOptionalKeys(out, { handle, entity, shop, query, period, need, lateEmpty: opened.lateEmpty }); /* the empty open periods, the closed state and the unanswered-kind need, each omitted when there is nothing to say */
    return withPickers(out, returnsDef);
  };
  return callerHandle ? readReturn(callerHandle) : withEntity(entity, (handle) => require('./books-credit-waits').withKeptReads(handle, () => readReturn(handle))); /* RETURNS SPEED: a return only reads, so the books' lines and figures its parts share are read once, not once per part */
}
module.exports = {
  periodsOfYear, // FIN-174: the one door to the engine's BAS period table
  paidFigures, // MSC-003: what the payments named for a period leave to pay, per head and reverse-charge head (the unit test asks it)
  refuseUnfinished,
  modesOf, // ACC-300: the one payment-mode list (the country pack's)
  modeList,
  isCalendarDay, // RAIL-135: the chit lists' ?date_from / ?date_to read a day with this one reader
  amountOf,
  dateOf,
  dateGiven,
  monthGiven,
  refOf,
  toRupees,
  today,
  contraEvent,
  contraNarrated,
  chartNameOf,
  listAssets,
  addAsset,
  disposeAsset,
  runDepreciation,
  setAssetMethod,
  chosenAtCreate,
  newAssetAnswer,
  previewMissedYears,
  postMissedYears,
  methodsToChoose,
  depreciationSchedule,
  closingStock,
  gstClose,
  returnPeriods,
  openedPeriod,
  choosePeriod, // AT-03: the one default period (tests/at0204-default-period.test.cjs)
  unknownKindNeed,
  headNets, // one head's nets to set off (cash basis unattributed GST, credit-waits hold): the one-hold test reads it
  returnStateFor,
  returnStatesFor, postedCloses,
  shopChargesTax,
  gstPay,
  payRequestOf,
  takeLoan,
  loanEmi,
  listLoans,
  lodgedPeriods,
  accrue,
  reverseAccrual,
  contra,
  reversalDate,
  ask: askRefusal, refuse,
  gstBalances,
  gstStillOwed,
  closeSpan, namedPayments,
  closeFigures,
  balancesOf,
  gstPayableAt,
  itcCarriedInto,
  boxesOf, /* the tie guard (tests/au-box-tie.test.cjs) reads the ledgers each box lists */
  movementsBetween, // ONE-FIGURE RC1: the return's own reading of a ledger (books-period-taxed.returnReading runs it)
  taxReturn
};
