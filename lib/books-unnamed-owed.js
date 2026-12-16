'use strict';
/**
 * CARD      16-finance/collections-and-dues
 * lib/books-unnamed-owed.js — THE ONE reader of what is owed to suppliers / by customers that the old books did not name (a moved-in "Trade Payables" / "Trade Receivables" ledger whose lines carried no contact).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      unnamedLedgersOf(chartRows) → { creditors, debtors } the role-less ledgers named like a payables / receivables account that sit in the control ledger's own group (move-in-names.isUnnamedOf)
 * CALLED BY lib/books-dues.js (unnamedNets, read by controlTotals: Home's To pay / To collect · controlOf: the Payables / Collections page's `unnamed_minor`)
 * FLOW      chart rows ──▶ the unnamed ledgers of each side ──▶ Store.accountNet each ──▶ one signed figure per side. A debit balance on the payables side is an advance, never a negative debt. The party list is NOT touched: list total + unnamed is the books' figure.
 */
const { isUnnamedOf } = require('./move-in-names');
/** the "not named" ledgers of each side from the chart rows → { creditors: [row], debtors: [row] } (the caller reads their balances: books-dues owns the net reads) */
function unnamedLedgersOf(rows) {
  const index = { byRole: new Map(rows.filter((row) => row.role).map((row) => [row.role, row])) };
  return { creditors: rows.filter((row) => isUnnamedOf(index, row, 'creditors')), debtors: rows.filter((row) => isUnnamedOf(index, row, 'debtors')) };
}
module.exports = { unnamedLedgersOf };
