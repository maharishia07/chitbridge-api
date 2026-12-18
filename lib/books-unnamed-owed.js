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
const { isUnnamedOf, partySideOf, controlSideOf } = require('./move-in-names');
/** the "not named" ledgers of each side from the chart rows → { creditors: [row], debtors: [row] } (the caller reads their balances: books-dues owns the net reads) */
function unnamedLedgersOf(rows) {
  const index = { byRole: new Map(rows.filter((row) => row.role).map((row) => [row.role, row])) };
  return { creditors: rows.filter((row) => isUnnamedOf(index, row, 'creditors')), debtors: rows.filter((row) => isUnnamedOf(index, row, 'debtors')) };
}
/** the role-less ledgers of their chart that SIT BESIDE a side's control: not the unnamed ledger, but named like the side (a second "Accounts Receivables", MOVEIN-ROUNDING-1217), non-group, in the control's own group → { creditors: [row], debtors: [row] } */
/** the side's control ledger (role debtors / creditors, not a group) or undefined: the one lookup the open-list door, the sibling reader and the proof's fold share */
const controlOf = (rows, side) => rows.find((row) => row.role === side && !row.is_group);
function siblingLedgersOf(rows) {
  const out = { creditors: [], debtors: [] };
  for (const side of Object.keys(out)) {
    const control = controlOf(rows, side);
    if (control) out[side] = rows.filter((row) => !row.role && !row.is_group && String(row.parent_id) === String(control.parent_id) && (partySideOf(row.name) || controlSideOf(row.name)) === side && !isUnnamedOf({ byRole: new Map([[side, control]]) }, row, side));
  }
  return out;
}
/** the ledgers that HOLD a side's opening balance with no named party: the "not named" ledgers (unnamedLedgersOf) PLUS the siblings (siblingLedgersOf) → { creditors: [row], debtors: [row] }; the one reader the open-bills door clears, the proof folds and the Collections / Payables pages total (ACC-new-1) */
function holdingLedgersOf(rows) {
  const unnamed = unnamedLedgersOf(rows),
    sibling = siblingLedgersOf(rows);
  return { creditors: unnamed.creditors.concat(sibling.creditors), debtors: unnamed.debtors.concat(sibling.debtors) };
}
module.exports = { controlOf, unnamedLedgersOf, siblingLedgersOf, holdingLedgersOf };
