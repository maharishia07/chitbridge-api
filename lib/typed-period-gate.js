// lib/typed-period-gate.js — marking a month's return as filed needs the filing period said first, while typed sales and bank income count (IN-NEW-5, dated exception 14 Dec 2026)
// OWNER     cb-accounting
// OWNS      refuseUntilPeriodSaid (the one check the tax close runs) · periodNotSaid (the same question, read-only, for a return's answer)
// CALLED BY lib/books-period.js gstClose (the lodge door: POST /api/books/gst/close) · lib/offrail-itc.js resultOf (the gap named in the return)
// RISK      tax: a refusal at the lodge door. It reads and writes nothing else; no figure moves.
// FLOW      gstClose ──▶ refuseUntilPeriodSaid ──▶ periodNotSaid (pack row · month · held answer · the month's typed rows) ──▶ refuse(words, code)
// CARD      14-accounting/gst-returns
// DATED EXCEPTION (14 Dec 2026, coordinator): the refusal covers only a month that holds typed sales or bank income and only once they count (typed-sales.COUNTED_FROM).
//   It goes away with the engine PR that gives India's pack the choices (monthly, quarterly), because until then NO door can write the answer
//   (country-asks.periodAsk asks nothing of a pack that states no returns.periodChoices or two returns.frequencies; PUT country-setup refuses the key).
'use strict';
const typedSales = require('./typed-sales');
const offrail = require('./offrail-itc');
const { returnRulesFor } = require('./pack-words');

const NOT_SAID = 'FILING_PERIOD_NOT_SAID';
const monthOf = (day) => String(day).slice(0, 7);
const nextMonthDay = (month) => {
  const year = Number(month.slice(0, 4)), monthNo = Number(month.slice(5, 7));
  return (monthNo === 12 ? year + 1 : year) + '-' + String(monthNo === 12 ? 1 : monthNo + 1).padStart(2, '0') + '-01';
};
/** the gap as the answers name it ({ needs, code, why }, the shape of a period table that cannot be built): null for a pack with no row or a month before the start */
function gapOf(pack, month) {
  const rules = returnRulesFor(pack);
  if (!rules || !rules.filingPeriodWords || month < typedSales.COUNTED_FROM) return null;
  return { needs: 'period', code: NOT_SAID, why: rules.filingPeriodWords };
}
/** the gap for a return's answer: only with typed rows read and no answer held (undefined otherwise, so the key is omitted) */
function gapWhenUnsaid(pack, month, typedCount, said) {
  return typedCount && !said ? gapOf(pack, month) || undefined : undefined;
}
/**
 * → null when nothing stands in the way, else { code, why }: the pack states the rule (a pack-words row), the month counts typed rows (from COUNTED_FROM), the shop holds
 * typed rows in it, and the shop has not said monthly or quarterly. A country with no row, a nil month, a month before the start: null.
 */
async function periodNotSaid(db, shopId, pack, span) {
  const month = monthOf(span.start);
  if (!gapOf(pack, month)) return null;
  if (await offrail.heldFrequencyOf(shopId, db)) return null;
  const roles = offrail.outputRolesOf(pack).map((item) => item.role);
  const held = await offrail.typedRows(db, shopId, roles, month + '-01', nextMonthDay(month));
  return held.length ? gapOf(pack, month) : null;
}
/** the refusal the close throws (refuse(why, code) is books-period's own) */
async function refuseUntilPeriodSaid(db, shopId, pack, span, refuse) {
  const gap = await periodNotSaid(db, shopId, pack, span);
  if (gap) throw refuse(gap.why, gap.code);
}
module.exports = { NOT_SAID, gapOf, gapWhenUnsaid, periodNotSaid, refuseUntilPeriodSaid };
