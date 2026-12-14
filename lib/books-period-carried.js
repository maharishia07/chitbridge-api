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
/**
 * reverseChargeStill(heads, rcmMinor, paidOf, forwardTotal) → { map, total (forwardTotal plus these heads), note } (MSC-003): the reverse-charge tax of each head still to pay = max(0, owed - paid). A head missing from a PRESENT rcmMinor is no such tax (a known nothing, 0).
 * A pack with reverse-charge heads whose close kept NO rcm_minor at all is NOT KNOWN (Athi 14 Dec 2026): map null and a plain reason, never 0; the total keeps the value it always had (0 for them), the note says it is not complete.
 */
function reverseChargeStill(heads, rcmMinor, paidOf, forwardTotal) {
  if (heads.length && rcmMinor == null) return { map: null, total: forwardTotal, note: 'This period was closed before its reverse-charge amounts were kept, so what is still to pay on them is not known. The total does not include them.' };
  const map = {};
  let total = forwardTotal;
  heads.forEach((head) => {
    map[head] = Math.max(0, ((rcmMinor || {})[head] || 0) - paidOf(head));
    total += map[head];
  });
  return { map, total, note: null };
}
/** the replay steps of a closed period, built once with the pack readers books-period holds */
module.exports = ({ headsOf, rcmHeadsOf, minorMap }) => {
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
  const rcmStillOf = (pack, rcmMinor, paidOf, forwardTotal) => reverseChargeStill(rcmHeadsOf(pack), rcmMinor, paidOf, forwardTotal); /* MSC-003: the pack's reverse-charge heads, then the one helper above */
  const named0 = (stored, head) => ((stored.paid_rcm || {})[head]) || 0;
  /** a payment counted at the close that was reversed since: the figures stand, the answer says the tax is owed again in the books (and the mismatch is logged) */
  function noteReversed(answer, stored, live, entity, span) {
    const gone = (stored.paid_entries || []).filter((id) => live.entries.indexOf(id) < 0);
    if (!gone.length) return;
    answer.paid_note = 'A payment counted when this period was closed has been reversed since. The close figures stand as they were; the tax is owed again in the books.';
    require('./logger').warn('tax_close.mismatch', { entity_id: entity, close: span.key, reversed_entries: gone });
  }
  /** a closed period replayed: the payments named since the close come off the figures it carried (forward heads and reverse charge), and the still-to-pay total is added up again */
  function subtractPaidSince(answer, pack, stored, since, sinceRcm) {
    const heads = headsOf(pack).map((x) => x.head);
    answer.paid_since_close_minor = minorMap(since, heads, '_minor');
    let total = 0;
    heads.forEach((head) => {
      answer.still_to_pay_minor[head + '_minor'] = Math.max(0, (answer.still_to_pay_minor[head + '_minor'] || 0) - (since[head] || 0));
      total += answer.still_to_pay_minor[head + '_minor'];
    });
    const reverseCharge = rcmStillOf(pack, answer.rcm_minor, (head) => named0(stored, head) + (sinceRcm[head] || 0), total); /* MSC-003: the one per-head figure (books-period rcmStillOf), less what was paid since */
    answer.still_to_pay_rcm_minor = reverseCharge.map;
    if (reverseCharge.note) answer.still_to_pay_rcm_note = reverseCharge.note;
    answer.still_to_pay_total_minor = reverseCharge.total;
  }
  return { paidSinceClose, noteReversed, subtractPaidSince, rcmStillOf };
};
