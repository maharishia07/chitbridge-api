'use strict';
/**
 * lib/cash-roles.js - the ONE list of the ledgers that ARE cash (ONE-FIGURE RC9, 28 Nov 2026 drift exit; docs/one-figure/cash-roles.json guards it).
 * OWNER     cb-accounting
 * OWNS      inRoleGroup (the group rule over chart rows; its SQL twin is books-store-sql.cashLedgerSql) · isBankLedger · isCashOrBankLedger (the one tests over chart rows: bank-rec-log.bankOnly, books-pay-account.settledIn) · channelOf (which channel a ledger is: by role, else by its cash / bank group) · CHANNELS (role → kind cash | bank | transit) · POSITION_ROLES (cash · bank: THE cash position) · TRANSIT_ROLES (upi · card: settlement groups, apart) · CASH_ROLES (cash · bank · upi · card: the roles every pack posts a receipt or a payment to) · MONEY_ROLES (those, plus the overdraft ledger a settlement can also move)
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
/** the ledger holds the role, or (a shop's own or moved-in account carries no role) sits in the SAME group as the ledger that does; a group head never is one. Over chart rows { role, parent_id, is_group } */
/* NOTE: the three copies of the group rule (this, books-store-sql.groupMemberSql, engines posting.js isCashOrBankLedger_) answer the same question; a sub-account one level deeper is refused by all */
function inRoleGroup(chart, account, role) {
  const main = (chart || []).find((item) => item.role === role);
  const sibling = !!(main && main.parent_id != null && account.parent_id != null && String(account.parent_id) === String(main.parent_id));
  return !account.is_group && (account.role === role || (sibling && (account.role == null || CASH_ROLES.indexOf(account.role) >= 0))); /* a sibling is role-less or a cash channel (card, UPI): a Sales, Debtors or Suspense ledger never rides in on the group. Mirrors books-store-sql.groupMemberSql and the engine's isCashOrBankLedger_ */
}
/** ⭐ THE ONE "IS THIS A BANK LEDGER" TEST (BA-F-07; bank-rec-log.bankOnly is built on it): the role ledger or a sibling under its group */
const isBankLedger = (chart, account) => inRoleGroup(chart, account, 'bank');
/** ⭐ THE ONE "IS A STATEMENT ASKED OF THIS ACCOUNT" TEST (Period end, the firm's list; the Bank page's own rule): a bank ledger, and a clearing channel (card, UPI) only once a statement is kept or signed for it (`held`). SQL twin: bank-statement-file.statementAskedSql */
const isAskedForStatement = (chart, account, held) => isBankLedger(chart, account) && (!TRANSIT_ROLES.includes(account.role) || !!held);
/** ⭐ SHOWN, NEVER ASKED: ledgers the firm's list shows with their books figure while no page yet takes and signs their statement (the overdraft; it joins isBankLedger's accounts on all pages at once) */
const SHOWN_ONLY_ROLES = Object.freeze(['bank_od']);
/** ⭐ THE ONE "CAN A PAYMENT SETTLE IN THIS LEDGER" TEST (Fable finding 1, 22 Dec 2026): a ledger of the cash position (POSITION_ROLES: cash, bank), by role or by group like the engine's cashBank_, never Suspense. A refund is a manual journal the engine's own check never sees, so books-pay-account.settledIn asks this before anything is written. */
const isCashOrBankLedger = (chart, account) => account.role !== 'suspense' && POSITION_ROLES.some((role) => inRoleGroup(chart, account, role));
module.exports = { inRoleGroup, isBankLedger, isAskedForStatement, SHOWN_ONLY_ROLES, isCashOrBankLedger, CASH_ROLES, POSITION_ROLES, TRANSIT_ROLES, CHANNELS, MONEY_ROLES, channelOf };
