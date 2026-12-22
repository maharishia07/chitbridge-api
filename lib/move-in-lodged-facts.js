// @stage tested
// @stage-note [BOOKS · MOVE IN · LODGED FACTS] the two stored facts rule u reads about a receipt and its reversal: the day the owner said the receipt's tax period was lodged, and the day the source system posted each journal. Nothing is inferred.
'use strict';
/**
 * lib/move-in-lodged-facts.js — WHAT IS SAID ABOUT A RECEIPT'S TAX PERIOD AND ABOUT WHEN EACH JOURNAL WAS POSTED (lane rule-u-lodged-1222).
 * OWNER     cb-accounting
 * RISK      money (the facts rule u reads; this file changes no figure)
 * OWNS      factsOf(handle, entity, setting, rows) → Map ref → { lodgedOn?, posted? } for the debtors rows given · periodOf(periods, day) (pure)
 * CALLED BY lib/move-in-assumed-links.js worldOf (the ONE reader of these facts for both planners: the import and the unmatched-receipts list)
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * FLOW      receipts' days ──▶ the shop's tax periods (books-period.returnStateFor, once per fiscal year) ──▶ books-lodged-mark.markOfMonths (the stored lodged_on days read ONCE) ──▶ lodgedOn per receipt;
 *           entries of the reversals (and of the receipts of a lodged period) ──▶ books-source-posted.readMany ──▶ posted
 * ⭐ A fact that is not said is ABSENT (never a guess): a shop with no lodged_on anywhere, a period not said on one shared day, a journal with no source posted date (QuickBooks, rows before b959) gives nothing, and rule u behaves as before.
 */
/** the tax period of a table that holds `day`, or null */
const periodOf = (periods, day) => (periods || []).find((item) => item.start <= day && day <= item.end) || null;

/** the receipts of a lodged period → Map ref → { lodgedOn }: the shop's tax periods (once per fiscal year), each period's stored mark read once, the receipt's day looked up */
async function lodgedReceipts(handle, entity, shop, receipts, days) {
  const out = new Map(), packs = require('./books-engines').packs(), pack = require('./books').packOf(shop), periodRows = await require('./books-store').periods(handle, entity, null);
  const tables = new Map(), marks = new Map();
  for (const row of receipts) {
    const year = packs.fiscalYearOf(row.day, pack);
    if (!tables.has(year)) tables.set(year, (await require('./books-period').returnStateFor(handle, entity, shop, year)).periods || []);
    const period = periodOf(tables.get(year), row.day), key = period && period.start + '/' + period.end;
    if (period && !marks.has(key)) marks.set(key, Mark().markOfMonths(await require('./books-period-lock').monthsCovered(handle, entity, shop, { start: period.start, end: period.end }, periodRows), days));
    if (period && marks.get(key).said && marks.get(key).on) out.set(String(row.ref), { lodgedOn: marks.get(key).on });
  }
  return out;
}
const Mark = () => require('./books-lodged-mark');

/** rows = [{ ref, kind: 'inv'|'pay'|'unpay'|'cn', day, entry_id }] → Map ref → { lodgedOn?, posted? } */
async function factsOf(handle, entity, setting, rows) {
  const Posted = require('./books-source-posted');
  if (!rows.some((row) => row.kind === 'unpay') || !(await Mark().ready()) || !(await Posted.ready())) return new Map();
  const days = await Mark().daysOf(handle, entity), shop = days.size ? setting || (await require('./books').settingOf(handle, entity)) : null;
  if (!shop) return new Map(); /* nothing lodged on a stored day, or no setting: today's rule for every pair */
  const out = await lodgedReceipts(handle, entity, shop, rows.filter((row) => row.kind === 'pay' && row.day), days);
  const wanted = rows.filter((row) => row.entry_id && (row.kind === 'unpay' || out.has(String(row.ref))));
  const posted = await Posted.readMany(handle, entity, wanted.map((row) => row.entry_id));
  wanted.forEach((row) => { if (posted.get(String(row.entry_id))) out.set(String(row.ref), Object.assign(out.get(String(row.ref)) || {}, { posted: posted.get(String(row.entry_id)) })); });
  return out;
}

module.exports = { factsOf, periodOf };
