'use strict';
/**
 * lib/books-overpay.js — what a tax payment above what the period owes does, as the PACK says (returns.overpay): refuse | credit | allow
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      overpayOf(pack) → 'refuse' | 'credit' | 'allow' (a pack that says nothing, or something unknown, reads allow: today's slip-of-the-finger guard stays) ·
 *           checkAgainstOwed(policy, owed, paid, currency, refuse) → throws the refusal in words ("You owe A$89.00. This is A$0.01 more.") or returns
 * CALLED BY lib/books-period.refuseOverpay (gstPay)
 * FLOW      pack.returns.overpay ──▶ overpayOf ──▶ refuse: the period's OWN owed figure (books-period.gstStillOwed: the one close calculation less the payments named for it) against the typed amounts, per head
 * CARD      14-accounting/README
 * ⭐ No figure is worked out here: the owed figure is the close's own, the words use lib/money-words (symbol per currency, the currency's own digits). No country name: the pack decides.
 */
const moneyOps = require('./books-money-ops');
const POLICIES = ['refuse', 'credit', 'allow'];
/** the pack's policy for a payment above what is owed; allow when the pack is silent */
function overpayOf(pack) {
  const value = pack && pack.returns && pack.returns.overpay;
  return POLICIES.indexOf(value) >= 0 ? value : 'allow';
}
/** one head's sentence: what is owed, and how much the typed amount is over it */
function sentence(owedMinor, paidMinor, currency) {
  const words = require('./money-words').moneyWords;
  return 'You owe ' + words(owedMinor, currency) + '. This is ' + words(moneyOps.diffMinor(paidMinor, owedMinor, currency), currency) + ' more.';
}
/**
 * the typed payment against the period's owed figure: owed = { heads: { gst_minor }, rcm: { head } } (gstStillOwed), paid = { minor, rcmMinor } by head.
 * 'credit' is a legal value no pack uses yet: it refuses in words until the credit has a home. A head over what it owes refuses; with two heads each is named.
 */
function checkAgainstOwed(policy, owed, paid, currency, refuse) {
  if (policy === 'credit') throw refuse('Paying more than is owed and keeping the extra as a credit is not available yet. Pay what is owed.', 'BOOKS_PAYMENT_OVER');
  const parts = [];
  const scan = (typed, owedMap, suffix) => Object.keys(typed || {}).forEach((head) => {
    const have = owedMap && Object.prototype.hasOwnProperty.call(owedMap, head + suffix) ? owedMap[head + suffix] : 0;
    if (typed[head] > have) parts.push({ head, text: sentence(have, typed[head], currency) });
  });
  scan(paid.minor, owed.heads, '_minor');
  scan(paid.rcmMinor, owed.rcm, '');
  if (!parts.length) return;
  throw refuse(parts.length === 1 ? parts[0].text : parts.map((part) => part.head.toUpperCase() + ': ' + part.text).join(' '), 'BOOKS_PAYMENT_OVER');
}
module.exports = { overpayOf, checkAgainstOwed, POLICIES };
