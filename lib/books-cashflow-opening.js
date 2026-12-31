/**
 * lib/books-cashflow-opening.js — today's money split (drawer · bank) and the overdraft figure and sentence (split out of lib/books-cashflow.js, no behaviour change).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      splitOpening(opening) · overdraftOf(opening) · overdraftByKind(opening, currency) · overdraftFigures(opening, currency) · overdraftWords(parts, currency)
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
  /* a channel row adds several ledgers: it says what is overdrawn in them when its net hides it (cash-channels.channelRows) */
  return moneyOps.sumMinor(opening || [], currency, (ledger) => (ledger.overdrawn_minor > 0 ? ledger.overdrawn_minor : Number(ledger.balance_minor) < 0 ? moneyOps.diffMinor(0, Number(ledger.balance_minor), currency) : 0));
}
/**
 * overdraftByKind(opening, currency) → { bank_minor, cash_minor, other_minor } — the overdrawn amount split by WHAT the ledger is, read from its channel role (cash-roles.channelOf already set row.role on every opening row), never from the sign alone:
 * a bank in credit is OVERDRAWN, a cash drawer in credit is SHORT (a cash-in entry is missing), a row with no role is named by neither. The three add up to overdraftOf.
 */
function overdraftByKind(opening, currency) {
  const part = (test) => overdraftOf((opening || []).filter(test), currency);
  const kind = (ledger) => ledger.role;
  return { bank_minor: part((ledger) => kind(ledger) === 'bank'), cash_minor: part((ledger) => kind(ledger) === 'cash'), other_minor: part((ledger) => kind(ledger) !== 'bank' && kind(ledger) !== 'cash') };
}
/** the two keys the cash view carries: { overdraft_minor, overdraft_words } (the figure is the whole overdraft, the words name each kind) */
function overdraftFigures(opening, currency) {
  const overdraft_minor = overdraftOf(opening, currency);
  return { overdraft_minor, overdraft_words: overdraftWords(overdraftByKind(opening, currency), currency) };
}
/**
 * the sentence that names each negative balance by its account kind (null when there is none): a bank → "overdrawn bank", a cash drawer → "cash drawer short by ..." (23 Dec 2026 AE path check: a 12.00 drawer short was called a bank overdraft).
 * A cash-flow note rides on the bank part only (IAS 7.8 counts an overdraft repayable on demand as cash; the Balance Sheet lists it as a liability).
 */
function overdraftWords(parts, currency) {
  const said = [], over = (minor) => moneyOps.signMinor(minor) > 0;
  if (over(parts.bank_minor)) said.push('Includes an overdrawn bank balance of ' + money(parts.bank_minor, currency) + ', counted as cash here as the cash flow statement does; the Balance Sheet lists it as a liability.');
  if (over(parts.cash_minor)) said.push('Your cash drawer is short by ' + money(parts.cash_minor, currency) + ': more has gone out than was put in, so a cash-in entry may be missing.');
  if (over(parts.other_minor)) said.push('An account is overdrawn by ' + money(parts.other_minor, currency) + '.');
  return said.length ? said.join(' ') : null;
}

module.exports = { splitOpening, overdraftOf, overdraftByKind, overdraftFigures, overdraftWords };
