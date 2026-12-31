// @stage tested
// @stage-note [BOOKS · BANK] the tax inside the line a rule posts, split by the engine the Bank page uses; where a person would be asked, the line waits
'use strict';
/**
 * lib/bank-rules-post-tax.js — the tax of an entry a rule writes
 * OWNER     cb-accounting
 * RISK      money (a tax credit claimed, or not claimed, with nobody looking)
 * OWNS      taxFactsOf (what the book says about tax) · taxPlan (a line and a rule's answer → wait with a reason, or the tax inside the line)
 * CALLED BY lib/bank-rules-post.js (the switch and every run)
 * FLOW      registration ──▶ not registered: the whole line is the expense · registered: the rule's tax kind (money in: the tax collected) ──▶ bank-entry.withTax (the engine behind the Bank page) ──▶ the tax inside, else a reason to wait
 * ⭐ NO LAW AND NO DIVISION HERE: the split is the engine's, the threshold is the pack's (tax-credit-rule.creditRule). A pack that cannot hold a credit back until the invoice is confirmed: the line waits.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const REVERSE_KIND = /rcm|reverse|import/i;

/** has this book ever posted on a tax ledger of its pack? */
async function hasTaxPostings(handle, entity, pack) {
  const heads = Object.values(require('./books-remit-heads').taxLedgersOf(pack));
  const roles = heads.flatMap((head) => [head && head.input, head && head.output]).filter(Boolean);
  if (!roles.length) return false;
  const found = await handle.query('SELECT 1 FROM journal_line li JOIN ledger_account la ON la.entity_id = li.entity_id AND la.account_id = li.account_id WHERE li.entity_id = $1 AND la.role = ANY($2::text[]) LIMIT 1', [entity, roles]);
  return found.rows.length > 0;
}

/** → { registration: 'regular' | 'composition' | 'unregistered' | 'unknown', registeredOn, oldTax, pack, currency } */
async function taxFactsOf(handle, entity, pack, currency) {
  const registration = (await require('./country-setup').registrationOfShop(entity)) || 'unknown';
  const standing = require('./tax-facts');
  const { claims } = standing.taxStandingOn({ answer: registration });
  const registeredOn = claims === 'yes' ? await require('./books-return-registration').registrationDayOf(handle, entity, true) : null; /* the owner's own day only, never the day the shop was made here */
  const oldTax = standing.saidNotRegistered(registration) && (await hasTaxPostings(handle, entity, pack));
  return { registration, registeredOn, oldTax, pack, currency };
}

/** the engine's answer for one tax-inclusive line → { tax_minor } | null when it splits nothing it can name */
function splitOf(line, answer, facts) {
  const money = require('./money');
  const event = { type: answer.type === 'other_income' ? 'other_income' : 'expense', class: answer.class, date: line.date, tax_kind: answer.tax_kind, amount: require('./books-cashflow').fromMinor(line.amount_minor, facts.currency) };
  const made = require('./bank-entry').withTax(event, { pack: facts.pack, currency: facts.currency, minor: line.amount_minor, decimals: money.decimals(facts.currency), input_credit: true });
  return made.tax ? { tax_minor: made.tax.tax_minor } : null;
}

/** the reasons a registered business's rule waits for its tax kind → a reason, or null */
function kindWait(line, answer, facts) {
  if (!answer.tax_kind) return 'RULE_WAIT_NO_TAX_KIND';
  const pack = facts.pack;
  if (!Array.isArray(pack.taxHeads) || pack.taxHeads.length !== 1 || typeof pack.supplyKindOf !== 'function') return 'RULE_WAIT_GST';
  if (!pack.supplyKindOf({ supply_kind: answer.tax_kind })) return 'RULE_WAIT_GST';
  return facts.registeredOn && line.date < facts.registeredOn ? 'RULE_WAIT_GST' : null;
}

/** a registered business: the tax inside the line, or why it waits */
function registeredPlan(line, answer, facts) {
  const early = kindWait(line, answer, facts);
  if (early) return { wait: early };
  const split = splitOf(line, answer, facts);
  if (!split) return { wait: 'RULE_WAIT_GST' };
  if (require('./books-money-ops').isZeroMinor(split.tax_minor)) return { tax_minor: 0 };
  if (answer.type === 'other_income') return { tax_minor: split.tax_minor }; /* the business's own supply: it asks no supplier's invoice */
  const needs = require('./tax-credit-rule').creditRule(facts.pack, line.amount_minor, line.date).invoice_required;
  const holds = !!(facts.pack.returns && facts.pack.returns.creditWaits);
  return needs && !holds ? { wait: 'RULE_WAIT_TAX_INVOICE' } : { tax_minor: split.tax_minor };
}

/** → { wait: reason } | { tax_minor } (0: the whole line is the expense) */
function taxPlan(line, answer, facts) {
  if (REVERSE_KIND.test(String(answer.tax_kind || ''))) return { wait: 'RULE_WAIT_GST' };
  const standing = require('./tax-facts');
  if (standing.saidNotRegistered(facts.registration)) return facts.oldTax ? { wait: 'RULE_WAIT_GST' } : { tax_minor: 0 };
  return standing.taxStandingOn({ answer: facts.registration }).claims === 'yes' ? registeredPlan(line, answer, facts) : { wait: 'RULE_WAIT_GST' };
}

module.exports = { taxFactsOf, taxPlan };
