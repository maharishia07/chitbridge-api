/**
 * lib/books-pay-replay.js — a tax payment sent twice under the same challan: the words and the checks (extracted from books-period.js, W-32 readability)
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      payConflict · sameMinor · minorWords · replayMismatchWords · replayAnswer: the 409 for a changed amount, the equality of two per-head amounts, the words for them, and the answer that replays the stored entry
 * CALLED BY books-period.js (replayedPay, storedPayment)
 * FLOW      the stored payment (per head) + the typed one ──▶ sameMinor ──▶ replayAnswer (the stored row, never the typed figures) or payConflict(replayMismatchWords)
 * CARD      16-finance/month-and-year-end
 */
'use strict';

/** a payment that disagrees with the one already stored under its challan is a conflict, never a replay (409 BOOKS_CONFLICT) */
const payConflict = (reason) => Object.assign(new Error(reason), { code: 'BOOKS_CONFLICT', status: 409 });

/** two per-head minor amounts are the same payment: the same heads, the same figures */
const sameMinor = (left, right) => Object.keys(left).length === Object.keys(right).length && Object.keys(left).every((head) => left[head] === right[head]);

/** "CGST 10.00, SGST 10.00" for a per-head minor amount (toRupees is the books' one reader of minor units); "nothing" when empty */
function minorWords(minor, currency, toRupees) {
  return (
    Object.keys(minor)
      .sort()
      .map((head) => head.toUpperCase() + ' ' + toRupees(minor[head], currency))
      .join(', ') || 'nothing'
  );
}

/** the sentence of the 409: the challan was recorded for the stored figures, not the typed ones */
function replayMismatchWords(stored, ctx, toRupees) {
  const withRcm = (paid, rcm) => minorWords(paid, ctx.currency, toRupees) + (Object.keys(rcm).length ? ' and reverse charge ' + minorWords(rcm, ctx.currency, toRupees) : '');
  return 'Challan ' + ctx.ref + ' was already recorded for ' + withRcm(stored.paid, stored.rcm) + ' — not ' + withRcm(ctx.paid, ctx.rcm) + '. Use a new challan number for a further payment.';
}

/** the answer of a replayed payment: the STORED figures and entry, flagged duplicate and replayed */
function replayAnswer(stored, ctx) {
  const out = Object.assign(ctx.form ? { payment_ref: ctx.ref } : { challan_no: ctx.ref, payment_ref: ctx.ref }, { paid_minor: stored.paid });
  return Object.assign(out, Object.keys(stored.rcm).length ? { rcm_paid_minor: stored.rcm } : {}, {
    ok: true,
    duplicate: true,
    replayed: true,
    entry_id: ctx.seen.entry_id,
    entry_no: ctx.seen.entry_no,
    posting_date: ctx.seen.posting_date
  });
}

module.exports = { payConflict, sameMinor, minorWords, replayMismatchWords, replayAnswer };
