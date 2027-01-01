// @stage tested
// CALLED BY lib/bank-rules-post.js (the switch, and the ledger again at every posting)
// @stage-note [BOOKS · BANK] Which written rule may be switched on to post by itself, and to which ledger.
'use strict';
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rules-may-post.js - may this rule post by itself? (requirement 7, FIN-266; money in and the bank's own words 31 Dec 2026)
 * OWNS      notSwitchable(rule, limit, chart, pack) · mustKnowTaxKinds(list, pack, day) · ledgerFor(chart, answer, side) · BANK_WORDS
 * FLOW      switch a rule on (bank-rules-post switchOn) → notSwitchable → a sentence, or null · every posting → ledgerFor again
 * ⭐ A REFUSAL IS A SENTENCE: the rule then only suggests, and a person accepts.
 * OWNER     cb-finance
 * RISK      money (what may be written with nobody pressing)
 */
const Match = require('./bank-recon-match');
const Entry = require('./bank-entry-rated');
const { refuse } = require('./bank-rec-log');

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
/** money in: only the named income ledgers */
const isRuleIncome = (found) => /income/i.test(String(found.nature || '')) && INCOME_FOR_RULES.includes(found.role);
/** money out: an expense ledger that is none of the ledgers a rule never posts to */
const isRuleExpense = (found) => /expense/i.test(String(found.nature || '')) && !NOT_FOR_RULES.test((String(found.role || '') + ' ' + String(found.name || '')).replace(/_/g, ' '));
/** the ledger a rule's answer names, when a rule may post to it → the account, or null */
function ledgerFor(chart, answer, side) {
  const found = chart.find((account) => account.role === answer.class) || chart.find((account) => account.code === answer.class);
  if (!found || found.is_group || found.active === false) return null;
  return (side === 'in' ? isRuleIncome : isRuleExpense)(found) ? found : null;
}
/** an expense going out, or other income coming in: the two kinds of entry a rule may write */
const isPostingKind = (side, answer) => (side === 'out' && answer.type === 'expense') || (side === 'in' && answer.type === 'other_income');
/** money in is held by a month's total as well: the payer writes the words of the line */
const hasMonthTotals = (when) => [when].concat(when.any_of || []).every((set) => set.month_total_to_minor != null);
const isLimit = (limit) => Number.isSafeInteger(limit) && limit > 0;

/** what the rule itself says against posting, or null */
function whyNotTheRule(rule, pack) {
  const when = rule.when || {};
  if (!isPostingKind(rule.side, rule.answer || {})) return 'Only money out to an expense, or other income coming in, posts by itself. This rule suggests, a person accepts.';
  if (when.match === 'any') return 'Choose "all conditions" first: a rule with "any condition" only suggests.';
  return needsAWord(when, pack) ? null : 'Give the rule a word of at least 3 letters that the line must have. A bank\'s own word, like PAYMENT or CARD, is not enough.';
}
/** what the limits still lack, or null */
function whyNotTheLimit(rule, limit) {
  if (!isLimit(limit)) return 'Say the most one line may be.';
  return rule.side === 'in' && !hasMonthTotals(rule.when || {}) ? 'Say the most this rule may take in one month: money coming in needs it.' : null;
}
/** the highest amount a rule takes may not stand under what it posts by itself: the page's own sentence, or null. One set, all conditions: the rules the page shows as steps */
function upperUnder(when, limit, currency) {
  if (when.any_of || when.match === 'any' || when.amount_to == null || !(limit > when.amount_to)) return null;
  const Money = require('./money');
  return 'The next amount must be above ' + Money.formatMoney({ amount: Money.toMajor(limit, currency), currency }) + '.';
}
/** why a rule may not be switched on, or null */
function notSwitchable(rule, limit, chart, pack) {
  const why = whyNotTheRule(rule, pack) || whyNotTheLimit(rule, limit);
  return why || (ledgerFor(chart, rule.answer || {}, rule.side) ? null : 'A rule does not post to that account by itself.');
}

/** a written rule saved with a tax kind the country does not name would never post and say nothing: refused at save. Reverse-charge kinds are kept, their lines wait for a person. A pack that names no kinds refuses nothing */
function mustKnowTaxKinds(list, pack, day) {
  const kinds = Entry.taxKinds(pack, day), known = new Set(kinds.map((kind) => kind.id));
  if (!kinds.length) return;
  const asked = (Array.isArray(list) ? list : []).map((item) => item && item.act === 'save' && item.answer && item.answer.tax_kind).filter(Boolean);
  const odd = asked.find((kind) => !known.has(kind) && !/rcm|reverse|import/i.test(String(kind)));
  if (odd) throw refuse('There is no tax kind "' + String(odd).slice(0, 40) + '" here. Choose one of: ' + kinds.map((kind) => kind.name).join(', ') + '. Nothing was changed.');
}

module.exports = { mustKnowTaxKinds, notSwitchable, ledgerFor, upperUnder, BANK_WORDS, INCOME_FOR_RULES };
