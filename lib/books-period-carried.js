'use strict';
/**
 * lib/books-period-carried.js — A CLOSED TAX PERIOD REPLAYED FROM ITS OWN CARRIED FIGURES (b854): what was paid since the close, and what was reversed.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      paidSinceClose · noteReversed · subtractPaidSince (the replay steps of carriedClose; the figures a close carried are never re-derived).
 * CALLED BY lib/books-period.js (carriedClose) — built once with its pack readers, so the one reader of tax heads stays there.
 * FLOW      stored close figures + the payments named after it → the answer less what was paid since → the still-to-pay total added up again
 * CARD      16-finance/month-and-year-end
 */
const Money = require('./money');
/**
 * reverseChargeStill(heads, owedOf, paidOf, forwardTotal, currency) → { map, total (forwardTotal plus these heads) } (MSC-003): the reverse-charge tax of each head still to pay = max(0, owed - paid).
 * ⭐ NO rcm_minor IS A KNOWN NOTHING, never "not known": books-period setOffOf hands the engine reverse charge ONLY when a reverse-charge ledger holds an amount (hasRcm), so an ordinary month's close has no rcm_minor at all and each head owes 0.
 * A head that IS there with no amount refuses (the strict helpers; Athi 14 Dec: no value is never 0): `owedOf` and `paidOf` read through books-period lineAmount.
 */
function reverseChargeStill(heads, owedOf, paidOf, forwardTotal, currency) {
  const map = {};
  let total = forwardTotal;
  heads.forEach((head) => {
    map[head] = Math.max(0, Money.diffMinor(owedOf(head), paidOf(head), currency));
    total = Money.addMinor(total, map[head], currency);
  });
  return { map, total };
}
/** the replay steps of a closed period, built once with the pack readers books-period holds */
module.exports = ({ headsOf, rcmHeadsOf, minorMap, lineAmount }) => {
  /** the payments named for a tax head after its close, added up per head: { since: output-tax heads, sinceRcm: reverse-charge heads } */
  function paidSinceClose(pack, payRows) {
    const since = {},
      sinceRcm = {};
    payRows.forEach((payRow) => {
      const x = headsOf(pack).find((y) => y.output === payRow.role || y.rcm === payRow.role),
        bucket = x.output === payRow.role ? since : sinceRcm;
      bucket[x.head] = (bucket[x.head] || 0) + payRow.dr_minor;
    });
    return { since, sinceRcm };
  }
  const rcmStillOf = (pack, rcmMinor, paidOf, forwardTotal, currency) => reverseChargeStill(rcmHeadsOf(pack), (head) => lineAmount(rcmMinor, head), paidOf, forwardTotal, currency); /* MSC-003: the pack's reverse-charge heads, then the one helper above */
  /** a payment counted at the close that was reversed since: the figures stand, the answer says the tax is owed again in the books (and the mismatch is logged) */
  function noteReversed(answer, stored, live, entity, span) {
    const gone = (stored.paid_entries || []).filter((id) => live.entries.indexOf(id) < 0);
    if (!gone.length) return;
    answer.paid_note = 'A payment counted when this period was closed has been reversed since. The close figures stand as they were; the tax is owed again in the books.';
    require('./logger').warn('tax_close.mismatch', { entity_id: entity, close: span.key, reversed_entries: gone });
  }
  /** a closed period replayed: the payments named since the close come off the figures it carried (forward heads and reverse charge), and the still-to-pay total is added up again */
  function subtractPaidSince(answer, pack, stored, since, sinceRcm, currency) {
    const heads = headsOf(pack).map((x) => x.head);
    answer.paid_since_close_minor = minorMap(since, heads, '_minor');
    let total = 0;
    heads.forEach((head) => {
      answer.still_to_pay_minor[head + '_minor'] = Math.max(0, Money.diffMinor(answer.still_to_pay_minor[head + '_minor'] || 0, since[head] || 0, currency));
      total = Money.addMinor(total, answer.still_to_pay_minor[head + '_minor'], currency);
    });
    const paidOf = (head) => Money.addMinor(lineAmount(stored.paid_rcm, head), lineAmount(sinceRcm, head), currency);
    const reverseCharge = rcmStillOf(pack, answer.rcm_minor, paidOf, total, currency); /* MSC-003: the one per-head figure (books-period rcmStillOf), less what was paid since */
    answer.still_to_pay_rcm_minor = reverseCharge.map;
    answer.still_to_pay_total_minor = reverseCharge.total;
  }
  return { paidSinceClose, noteReversed, subtractPaidSince, rcmStillOf };
};
