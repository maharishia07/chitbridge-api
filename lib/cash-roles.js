'use strict';
/**
 * lib/cash-roles.js - the ONE list of the ledgers that ARE cash (ONE-FIGURE RC9, 28 Nov 2026 drift exit; docs/one-figure/cash-roles.json guards it).
 * OWNER     cb-accounting
 * OWNS      channelOf (which channel a ledger is: by role, else by its cash / bank group) · CHANNELS (role → kind cash | bank | transit) · POSITION_ROLES (cash · bank: THE cash position) · TRANSIT_ROLES (upi · card: settlement groups, apart) · CASH_ROLES (cash · bank · upi · card: the roles every pack posts a receipt or a payment to) · MONEY_ROLES (those, plus the overdraft ledger a settlement can also move)
 * CALLED BY books-cashflow (the cash view's opening) · books-store (the counter's takings, the day book's tenders) · books-period-taxed (the money side of a tax settlement) · folder-inventory (the receipts folder) · books-practice (via books-cashflow)
 * RISK      money
 * FLOW      none: two frozen constants, required once, read many times (no input, no state, no I/O)
 * CARD      16-finance/cash-position
 * Leaf module: it requires nothing, so every reader can import it. A fifth hand-typed list of these roles fails tests/one-figure-cash.test.cjs.
 */
/* The owner 29 Nov 2026: the cash POSITION is cash on hand + bank accounts; a settlement / clearing channel (card 1520, UPI collections 1510, a wallet or gateway) holds money not yet in the bank: it is its own GROUP (kind 'transit'), always shown, never summed into cash unless the owner picks it for the headline (policy_flags.cash_headline_includes). A new channel is one row here (AASB 107: cash = on hand + demand deposits; leaders keep undeposited/clearing apart from the bank balance). */
const CHANNELS = Object.freeze([
  Object.freeze({ role: 'cash', kind: 'cash' }),
  Object.freeze({ role: 'bank', kind: 'bank' }),
  Object.freeze({ role: 'upi', kind: 'transit' }),
  Object.freeze({ role: 'card', kind: 'transit' })
]);
const CASH_ROLES = Object.freeze(CHANNELS.map((channel) => channel.role)); /* cash · bank · upi · card: every channel a receipt or a payment is posted to (the counter's tenders) */
const POSITION_ROLES = Object.freeze(CHANNELS.filter((channel) => channel.kind !== 'transit').map((channel) => channel.role));
const TRANSIT_ROLES = Object.freeze(CHANNELS.filter((channel) => channel.kind === 'transit').map((channel) => channel.role));
const MONEY_ROLES = Object.freeze(CASH_ROLES.concat('bank_od'));
/**
 * channelOf(account, kinds) → 'cash' | 'bank' | 'upi' | 'card' | null — THE one answer to "which channel is this ledger" (a role is held by ONE ledger per shop, so a shop's own or moved-in bank accounts carry no role).
 * A ledger with a cash role keeps it (card / UPI settlement ledgers sit in the bank group and stay transit); a role-less ledger counts by its GROUP, the way the posting engine and the Bank page read it: pack.chart.kinds.cash → cash, kinds.bank → bank. No kinds = roles only. The overdraft group is a liability and stays out.
 */
function channelOf(account, kinds) {
  if (!account) return null;
  if (account.role) return CASH_ROLES.indexOf(account.role) >= 0 ? account.role : null;
  if (!kinds || !account.group) return null;
  if (account.group === kinds.cash) return 'cash';
  return account.group === kinds.bank ? 'bank' : null;
}
module.exports = { CASH_ROLES, POSITION_ROLES, TRANSIT_ROLES, CHANNELS, MONEY_ROLES, channelOf };
