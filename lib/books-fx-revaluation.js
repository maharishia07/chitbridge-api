/* lib/books-fx-revaluation.js — the period-end revaluation of open foreign balances: the preview, and the post with its reversal
 * CARD      16-finance/fx-rates
 * OWNS      the period-end revaluation of open foreign balances: revaluation (the preview) and revalue (the post and its reversal)
 * CALLED BY lib/fx-rates.js (revaluation, revalue: the one door the routes read)
 * FLOW      a period's last day ──▶ open foreign balances at their closing rates ──▶ CBPosting.fxRevaluation ──▶ one entry and its reversal on the next day
 * OWNER     cb-finance
 * RISK      money
 * ⭐ IAS 21 ¶23 and the packs' equivalents: at a period's last day the open foreign receivables and payables stand at the closing rate (the newest rate on or
 *   before that day, within the period), reversed on the next period's first day, in ONE transaction. The owner presses it; a currency with no closing rate is
 *   NAMED and nothing is revalued. Every figure is the engine's.
 */
'use strict';
const books = require('./books');
const booksEngines = require('./books-engines');
const booksStore = require('./books-store');
const fxRates = require('./fx-rates');

/* ── the period-end revaluation ── */
const MONETARY = [
  'debtors',
  'creditors'
]; /* the open party balances; a foreign BANK ledger is not told apart from the shop's own bank yet — said, not guessed */
/** the closing rate of every currency the balances are in, the latest one inside the period → { rates: code -> rate, info: code -> the rate row } */
async function closingRates(handle, entity, balances, functional, range) {
  const rates = {};
  const info = {};
  for (const code of Array.from(new Set(balances.map((item) => item.txn_currency))).sort()) {
    const found = await fxRates.rateOn(handle, entity, code, functional, range.end, { since: range.start });
    if (!found) continue;
    rates[code] = found.rate;
    info[code] = found;
  }
  return { rates, info };
}
/** the engine's revaluation rows with the ledger's code, the party's name and where each rate came from */
function namedRows(rows, chartIndex, info, names) {
  return rows.map((row) => {
    const account = chartIndex.byRole.get(row.account) || {};
    const rateInfo = info[row.txn_currency] || {};
    return Object.assign({}, row, {
      code: account.code || null,
      party_id: row.party,
      party: names[row.party] || null,
      rate_date: rateInfo.date || null,
      rate_source: rateInfo.source || null
    });
  });
}
/** what is held in another currency on the ledgers that are revalued (none of them in the chart: nothing is read) */
async function monetaryBalances(handle, entity, chartIndex, functional, asOf) {
  const ids = MONETARY.map((role) => chartIndex.byRole.get(role))
    .filter(Boolean)
    .map((account) => account.account_id);
  return ids.length ? booksStore.foreignBalances(handle, entity, { asOf, functional, account_ids: ids }) : [];
}
/** the balances as the engine reads them: the ledger's role and the party, both amounts in major units */
function revaluationItems(balances, chartIndex, functional) {
  const money = require('./money');
  const major = (minor, currency) => minor / Math.pow(10, money.decimals(currency));
  return balances.map((item) => ({
    account: chartIndex.byId.get(String(item.account_id)).role,
    party: item.party_id,
    txn_currency: item.txn_currency,
    balance_txn: major(item.txn_minor, item.txn_currency),
    carrying: major(item.fn_minor, functional)
  }));
}
/**
 * revaluation(h, entity, s, fy, period) → { ready, date, reverses_on, functional, rows: [{ account, code, party_id, party, txn_currency, balance_txn_minor,
 *   carrying_minor, rate, rate_date, rate_source, target_minor, diff_minor }], missing: [sentence], gain_minor, posted: { entry_no } | null }
 * The rows are CBPosting.fxRevaluation's — the screen paints them.
 */
async function revaluation(handle, entity, settings, financialYear, period) {
  const pack = books.packOf(settings),
    periodPacks = booksEngines.packs(),
    fn = pack.currency;
  const range = periodPacks.periodRange(financialYear, Number(period), pack);
  if (!range) throw fxRates.askRefusal('That financial year or month is not one the books know.');
  const out = {
    ready: (await fxRates.ready()) && (await fxRates.linesReady()),
    date: range.end,
    reverses_on: books.addDays(range.end, 1),
    functional: fn,
    rows: [],
    missing: [],
    gain_minor: 0,
    posted: null
  };
  if (!out.ready) return out;
  const chartIndex = await chart(handle, entity);
  const bals = await monetaryBalances(handle, entity, chartIndex, fn, range.end);
  const { rates, info } = await closingRates(handle, entity, bals, fn, range);
  const items = revaluationItems(bals, chartIndex, fn);
  const ref = 'fxrev:' + financialYear + ':' + Number(period);
  const rate = booksEngines.posting().fxRevaluation({ pack, functional: fn, date: range.end, ref, items, rates });
  const names = await booksStore.partyNames(
    handle,
    entity,
    bals.map((item) => item.party_id)
  );
  out.rows = namedRows(rate.rows, chartIndex, info, names);
  out.missing = rate.missing.map((item) => item.replace(range.end, fxRates.dayWord(range.end)));
  out.gain_minor = rate.gain_minor;
  out.event = rate.event;
  out.ref = ref;
  out.info = info;
  const seen = await booksStore.entryBySource(handle, entity, ref);
  if (seen) out.posted = { entry_id: seen.entry_id, entry_no: seen.entry_no };
  return out;
}
async function chart(handle, entity) {
  const all = await booksStore.accounts(handle, entity),
    byRole = new Map(),
    byId = new Map();
  all.forEach((item) => {
    if (item.role) byRole.set(item.role, item);
    byId.set(String(item.account_id), item);
  });
  return { byRole, byId };
}
/**
 * revalue(h, entity, s, fy, period, by) → { ok, entry_no, reversal_no, gain_minor } — the revaluation at the period's last day and its reversal on the next
 * period's first day, in the caller's ONE transaction (postEntry on the same handle; idempotent on source_ref). Refused in words: not migrated, a rate
 * missing, nothing to revalue, already done.
 */
async function revalue(handle, entity, settings, financialYear, period, by) {
  const value = await revaluation(handle, entity, settings, financialYear, period);
  if (!value.ready) throw fxRates.notMigrated((await fxRates.ready()) ? 'b392' : 'b391');
  if (value.posted) return { ok: true, duplicate: true, entry_no: value.posted.entry_no, gain_minor: value.gain_minor };
  if (value.missing.length) throw fxRates.askRefusal(value.missing[0]);
  if (!value.event) throw fxRates.askRefusal('Nothing to revalue — every open foreign balance is already at the closing rate.');
  const narr =
    'Revaluation of open foreign balances at the closing rate · ' +
    Object.keys(value.info)
      .map((item) => item + ' ' + value.info[item].rate + ' (' + value.info[item].source + ', ' + fxRates.dayWord(value.info[item].date) + ')')
      .join(' · ');
  const base = Object.assign({}, value.event, { narration: narr, strict_date: true, owner: true, by, fx_stamps: value.info });
  const posted = await books.postEntry(handle, entity, Object.assign({}, base, { source_ref: value.ref }));
  const reversal = await books.postEntry(
    handle,
    entity,
    Object.assign({}, base, {
      date: value.reverses_on,
      ref: value.ref + ':r',
      source_ref: value.ref + ':r',
      reverse: true,
      reverses: value.ref,
      narration: 'Reversal of ' + (posted.entry_no || value.ref) + ' — the revaluation comes back on the first day of the next period'
    })
  );
  return { ok: true, entry_no: posted.entry_no, reversal_no: reversal.entry_no, gain_minor: value.gain_minor, date: value.date, reverses_on: value.reverses_on };
}

module.exports = { revaluation, revalue };
