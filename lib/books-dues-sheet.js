/**
 * lib/books-dues-sheet.js — the standing "owed to you" / "you owe" folded out of ONE balance sheet (ACC-577). Pure: no read, no clock, no database.
 *
 * OWNS      standingOnSheet(sheet, holding, currency): to collect, to pay, the part no party is named for, and what parties paid ahead
 * CALLED BY lib/books-dues.js controlTotals, which reads the sheet (the one reader of the standing)
 * FLOW      the sheet's asset and liability ledger entries ──▶ each control's own lines + its not-named ledgers ──▶ the figures; an advance line stands apart
 * CARD      16-finance/receivables-and-payables
 */
'use strict';
const MoneyOps = require('./books-money-ops');

/** the sheet's ledger entries of one side, flat, with the engine's own mark `parties` (set only on the line it makes from parties who paid ahead) */
function entriesOf(lines) {
  return (lines || []).reduce((all, line) => all.concat(line.accounts || []), []);
}
/** minor units of some entries added up */
function addedUp(entries, currency) {
  return entries.reduce((total, entry) => MoneyOps.addMinor(total, entry.amount_minor, currency), 0);
}
/** what the parties of one control paid ahead: the line the engine makes from them (rule R8), never a real ledger of the same role → { minor, name } */
function aheadOf(entries, role, currency) {
  const made = entries.filter((entry) => entry.role === role && entry.parties != null);
  return { minor: addedUp(made, currency), name: made.length ? made[0].name : '' };
}
/** what the "not named" ledgers of one side add to it: an entry on its own side adds, one the sheet prints on the other side takes away */
function unnamedOn(ledgers, own, other, currency) {
  const codes = new Set(ledgers.map((ledger) => String(ledger.code)));
  const named = (entry) => codes.has(String(entry.code));
  return MoneyOps.addMinor(addedUp(own.filter(named), currency), -addedUp(other.filter(named), currency), currency);
}
/** the sheet of one day, and the chart's not-named ledgers by side → the figures books-dues.controlTotals answers */
function standingOnSheet(sheet, holding, currency) {
  const assets = entriesOf(sheet.assets),
    liabilities = entriesOf(sheet.liabilities);
  const unnamed = { debtors: unnamedOn(holding.debtors, assets, liabilities, currency), creditors: unnamedOn(holding.creditors, liabilities, assets, currency) };
  const customer = aheadOf(liabilities, 'customer_advance', currency),
    supplier = aheadOf(assets, 'supplier_advance', currency);
  return {
    to_collect_minor: MoneyOps.addMinor(addedUp(assets.filter((entry) => entry.role === 'debtors'), currency), unnamed.debtors, currency),
    to_pay_minor: MoneyOps.addMinor(addedUp(liabilities.filter((entry) => entry.role === 'creditors'), currency), unnamed.creditors, currency),
    unnamed_to_collect_minor: unnamed.debtors,
    unnamed_to_pay_minor: unnamed.creditors,
    customer_ahead_minor: customer.minor,
    customer_ahead_name: customer.name,
    supplier_ahead_minor: supplier.minor,
    supplier_ahead_name: supplier.name
  };
}

module.exports = { standingOnSheet };
