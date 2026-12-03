/**
 * lib/books-payment-outcome.js — the figure and the sentence of a payment's outcome (M26, SPEC-payments §1.1 step 4), split out of books.js (FIN-146: that file's size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      onAccountOf(payment, mine, refund, applied) · outcomeWords(payment, currency, displayName, settled, applied, onAccount)
 * CALLED BY lib/books.js paymentOutcome (which reads the rows and the engine's outstanding; nothing is read or posted here)
 * CARD      14-accounting/README
 * FLOW      the payment + its own pay:<id> row + what was applied ──▶ onAccountOf (the amount left on account) ──▶ outcomeWords (the shopkeeper's sentence)
 * One calculation: the figures are the engine's, passed in; this file only picks the sign (GB-5: a refund row is +, a usual payment's is −) and builds the words.
 */
'use strict';
const { money, MODE_WORDS } = require('./books-payment-advice');

/** what is left on account: a cheque holds nothing yet; else the payment's own row (a refund's row is +, a usual payment's −), else the amount not applied to bills */
function onAccountOf(payment, mine, refund, applied) {
  if (payment.mode === 'cheque') return 0;
  if (mine) return (refund ? 1 : -1) * mine.outstanding_minor;
  return Math.max(0, payment.amount_minor - applied);
}
/** "Paid ₹5,000 cash to Tally Test. Settled 4 bills (₹3,720.12). ₹1,279.88 left with Tally Test as an advance — they owe you this." */
function outcomeWords(payment, currency, displayName, settled, applied, onAccount) {
  const out = payment.direction === 'out';
  let words = (out ? 'Paid ' : 'Received ') + money(payment.amount_minor, currency) + ' ' + (MODE_WORDS[payment.mode] || payment.mode) + (out ? ' to ' : ' from ') + displayName + '.';
  if (payment.mode === 'cheque') words += ' Held until it clears — the bills are chosen then.';
  else if (settled.length) words += ' Settled ' + settled.length + (settled.length === 1 ? ' bill' : ' bills') + ' (' + money(applied, currency) + ').';
  if (onAccount > 0) words += ' ' + money(onAccount, currency) + (out ? ' left with ' + displayName + ' as an advance — they owe you this.' : ' kept as an advance from ' + displayName + ' — you owe them this.');
  return words;
}
module.exports = { onAccountOf, outcomeWords };
