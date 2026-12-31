// @stage tested
// CALLED BY lib/bank-rules-post.js (the switch, and the ledger again at every posting)
// @stage-note [BOOKS · BANK] Which written rule may be switched on to post by itself, and to which ledger.
'use strict';
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rules-may-post.js - may this rule post by itself? (requirement 7, FIN-266; money in and the bank's own words 31 Dec 2026)
 * OWNS      notSwitchable(rule, limit, chart, pack) · ledgerFor(chart, answer, side) · BANK_WORDS
 * ⭐ A REFUSAL IS A SENTENCE: the rule then only suggests, and a person accepts.
 * OWNER     cb-finance
 * RISK      money (what may be written with nobody pressing)
 */
const Match = require('./bank-recon-match');

/** expense ledgers a rule still never posts to, by the whole word of its role or name (bank charges and private expenses are not among them) */
const NOT_FOR_RULES = /\b(wages?|salar\w*|super\w*|payroll|loans?|tax\w*|gst|vat|assets?|suspense|receivables?|payables?|debtors?|creditors?|drawings|capital)\b/i;
/** money IN posts only to these income ledgers: a named list, so a sale or a sale of scrap can never be among them */
const INCOME_FOR_RULES = ['interest_received', 'commission_received', 'rent_received', 'sundry_income'];
/** words a bank or a company name puts on many lines: alone they name nobody. The pack's own payee wording (lead, via, place) is added to them */
const BANK_WORDS = ['AND', 'BPAY', 'CARD', 'CREDIT', 'DEBIT', 'DIRECT', 'EFT', 'EFTPOS', 'FOR', 'FROM', 'IMPS', 'LIMITED', 'LTD', 'MASTERCARD', 'NEFT', 'ONLINE', 'OSKO', 'PAY', 'PAYMENT', 'PAYMENTS', 'POS', 'PTY', 'PURCHASE', 'PVT', 'RTGS', 'THE', 'TFR', 'TRANSFER', 'UPI', 'VISA'];

const wordsOfPack = (pack) => {
  const payee = (((pack || {}).bank || {}).payeeKey) || {};
  return new Set(BANK_WORDS.concat(...[payee.lead, payee.via, payee.place].map((list) => (list || []).flatMap((one) => Match.separated(one).split(' ')))));
};
/** does this word or phrase name somebody: one word of 3 letters or more that is not a bank's own */
const namesSomebody = (value, generic) => Match.separated(value).split(' ').some((word) => (word.match(/\p{L}/gu) || []).length >= 3 && !generic.has(word));
/** must the line have such a word for this rule to fit? every set ("or when") on its own */
function needsAWord(when, pack) {
  const generic = wordsOfPack(pack);
  const named = (set) => (set.text || []).some((test) => test.op !== 'not' && (test.values || [test.value]).every((value) => namesSomebody(value, generic))); /* several words are "any of them": each must name somebody, or the short one takes almost every line */
  return [when].concat(when.any_of || []).every(named);
}
/** the ledger a rule's answer names, when a rule may post to it → the account, or null */
function ledgerFor(chart, answer, side) {
  const found = chart.find((account) => account.role === answer.class) || chart.find((account) => account.code === answer.class);
  if (!found || found.is_group || found.active === false) return null;
  if (side === 'in') return /income/i.test(String(found.nature || '')) && INCOME_FOR_RULES.includes(found.role) ? found : null;
  if (!/expense/i.test(String(found.nature || ''))) return null;
  return NOT_FOR_RULES.test((String(found.role || '') + ' ' + String(found.name || '')).replace(/_/g, ' ')) ? null : found;
}
/** an expense going out, or other income coming in: the two kinds of entry a rule may write */
const isPostingKind = (side, answer) => (side === 'out' && answer.type === 'expense') || (side === 'in' && answer.type === 'other_income');
/** money in is held by a month's total as well: the payer writes the words of the line */
const hasMonthTotals = (when) => [when].concat(when.any_of || []).every((set) => set.month_total_to_minor != null);

/** why a rule may not be switched on, or null */
function notSwitchable(rule, limit, chart, pack) {
  const when = rule.when || {}, answer = rule.answer || {};
  if (!isPostingKind(rule.side, answer)) return 'Only money out to an expense, or other income coming in, posts by itself. This rule suggests, a person accepts.';
  if (when.match === 'any') return 'Choose "all conditions" first: a rule with "any condition" only suggests.';
  if (!needsAWord(when, pack)) return 'Give the rule a word of at least 3 letters that the line must have. A bank\'s own word, like PAYMENT or CARD, is not enough.';
  if (!Number.isSafeInteger(limit) || limit <= 0) return 'Say the most one line may be.';
  if (rule.side === 'in' && !hasMonthTotals(when)) return 'Say the most this rule may take in one month: money coming in needs it.';
  return ledgerFor(chart, answer, rule.side) ? null : 'A rule does not post to that account by itself.';
}

module.exports = { notSwitchable, ledgerFor, BANK_WORDS, INCOME_FOR_RULES };
