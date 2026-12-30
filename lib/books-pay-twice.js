// OWNER     cb-people
// RISK      money
// OWNS      the word of warning when wages or super are typed as an expense paid from money while the same is still owed from an earlier pay entry (the cost would be counted twice)
'use strict';
/**
 * lib/books-pay-twice.js — a preview flag, never a refusal. What is owed is lib/books-bs-read owedAt (the figure GET /bs shows), at the expense's own date: the date "Pay staff" judges at.
 * The class is what the person picked (a role, a code or a shop ledger), resolved to the pack's ledger; a shop's own wages ledger has no role and is not warned.
 * NOT covered: money dated before the pay entry, a pay run entered after the money, a journal, the statement batch, saved rules, repeating entries and an entry held for the owner.
 * FLOW      previewed event (expense paid from money) → the class as a pack ledger → owedAt(event date) → { code, message } | null
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * CALLED BY lib/books-manual.js judgeComposed
 */
const { signMinor } = require('./books-money-ops');

/** the expense class (ledger role) → what may already be owed for it, in the order asked: super owed by an accrual sits in the wages payable */
const CHECKS = { wages: ['wages_payable_minor'], salary: ['wages_payable_minor'], superannuation: ['super_payable_minor', 'wages_payable_minor'] };
const NAMES = { wages_payable_minor: 'wages', super_payable_minor: 'super' };

/** an expense that left a money account or bank (a supplier on credit moves no money) */
const paidFromMoney = (event) => !!event && event.type === 'expense' && !!event.paid_from;

/** → { code: 'WAGES_STILL_OWED', message } or null */
async function flagOf(entity, settings, event) {
  if (!paidFromMoney(event)) return null;
  return require('../db').withEntity(entity, async (handle) => {
    const books = require('./books'), engines = require('./books-engines');
    const chart = await books.chartOf(handle, entity);
    const account = engines.packs().accountOf(engines.packWith(books.packOf(settings), chart.chart), event.class);
    const keys = account && CHECKS[account.role];
    if (!keys) return null;
    const owed = await require('./books-bs-read').owedAt(handle, entity, settings, event.currency, event.date);
    const key = owed && keys.find((one) => owed[one] !== null && signMinor(owed[one]) > 0);
    if (!key) return null;
    const amount = require('./money-words').moneyWords(owed[key], event.currency);
    return { code: 'WAGES_STILL_OWED', message: amount + ' of ' + NAMES[key] + ' is still owed from an earlier pay entry. If this pays it, use Pay staff on the Bank page’s line instead, or the cost is counted twice.' };
  });
}

module.exports = { flagOf };
