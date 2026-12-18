/**
 * lib/books-cashflow-opening.js — today's money split (drawer · bank) and the overdraft figure and sentence (split out of lib/books-cashflow.js, no behaviour change).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      splitOpening(opening) · overdraftOf(opening) · overdraftFigures(opening, currency) · overdraftWords(minor, currency)
 * CALLED BY lib/books-cashflow.js
 * FLOW      opening ledgers -> drawer/bank split; cash-role ledgers in credit -> overdraft minor + its sentence (docs/one-figure/cash-overdraft.json)
 * CARD      16-finance/cash-position
 */
'use strict';
const moneyOps = require('./books-money-ops'); /* the books' one minor-unit door */
const money = (minor, currency) => require('./money-words').moneyWords(minor, currency);

/**
 * splitOpening(opening, currency) → { drawer_minor, bank_minor } — WALK2 W32: today's money in the shopkeeper's two places, the cash drawer (role cash) and
 * everything else (bank · UPI · card); the two sum to project()'s opening_minor.
 */
function splitOpening(opening, currency) {
  const sumOf = (ledgers) => moneyOps.sumMinor(ledgers, currency, (ledger) => ledger.balance_minor);
  const drawer_minor = sumOf(opening.filter((ledger) => ledger.role === 'cash'));
  return { drawer_minor, bank_minor: moneyOps.diffMinor(sumOf(opening), drawer_minor, currency) };
}
/**
 * ⭐ DRIFT 8 · overdraftOf(opening) → minor units a bank (or other cash-role) ledger is OVERDRAWN by — THE ONE READER of the overdraft on the cash view (docs/one-figure/cash-overdraft.json).
 * WHICH SCREEN SAYS WHAT (the standard, decided 28 Nov 2026): an overdraft repayable on demand that is part of cash management is a component of CASH AND CASH EQUIVALENTS in the cash flow
 * statement (IAS 7 para 8), so this view counts it as cash (opening_minor is NET, unchanged); the BALANCE SHEET shows it as a LIABILITY, never offset against cash (IAS 1 para 32; the engine's R9
 * moves a ledger in credit to its bank_od line). Both read the same ledger balance; this says the sentence so neither looks wrong. A ledger in credit = a cash-role balance below zero (the R9 test).
 */
function overdraftOf(opening, currency) {
  /* a junk balance (text, null) counts as no overdraft, never a made-up figure (tests/books-cashflow-parts) */
  return moneyOps.sumMinor(opening || [], currency, (ledger) => (Number(ledger.balance_minor) < 0 ? moneyOps.diffMinor(0, Number(ledger.balance_minor), currency) : 0));
}
/** the two keys the cash view carries: { overdraft_minor, overdraft_words } */
function overdraftFigures(opening, currency) {
  const overdraft_minor = overdraftOf(opening, currency);
  return { overdraft_minor, overdraft_words: overdraftWords(overdraft_minor, currency) };
}
/** the sentence that names the overdraft where the figure is counted as cash (null when there is none) */
function overdraftWords(overdraft_minor, currency) {
  if (!(overdraft_minor > 0)) return null;
  return 'Includes a bank overdraft of ' + money(overdraft_minor, currency) + ', counted as cash here as the cash flow statement does; the Balance Sheet lists it as a liability.';
}

module.exports = { splitOpening, overdraftOf, overdraftFigures };
