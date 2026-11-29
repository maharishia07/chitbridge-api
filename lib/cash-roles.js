'use strict';
/**
 * lib/cash-roles.js - the ONE list of the ledgers that ARE cash (ONE-FIGURE RC9, 28 Nov 2026 drift exit; docs/one-figure/cash-roles.json guards it).
 * OWNER     cb-accounting
 * OWNS      POSITION_ROLES (cash · bank · upi: THE cash position, no card clearing) · CARD_ROLE · CASH_ROLES (cash · bank · upi · card: the roles every pack posts a receipt or a payment to) · MONEY_ROLES (those, plus the overdraft ledger a settlement can also move)
 * CALLED BY books-cashflow (the cash view's opening) · books-store (the counter's takings, the day book's tenders) · books-period-taxed (the money side of a tax settlement) · folder-inventory (the receipts folder) · books-practice (via books-cashflow)
 * RISK      money
 * FLOW      none: two frozen constants, required once, read many times (no input, no state, no I/O)
 * CARD      16-finance/cash-position
 * Leaf module: it requires nothing, so every reader can import it. A fifth hand-typed list of these roles fails tests/one-figure-cash.test.cjs.
 */
const CASH_ROLES = Object.freeze(['cash', 'bank', 'upi', 'card']);
/* Athi 29 Nov 2026: the cash POSITION is cash on hand + bank accounts only; card settlements (1520, a clearing ledger not yet banked) are their own line, never in it (AASB 107: cash = on hand + demand deposits) */
const CARD_ROLE = 'card';
const POSITION_ROLES = Object.freeze(CASH_ROLES.filter((role) => role !== CARD_ROLE));
const MONEY_ROLES = Object.freeze(CASH_ROLES.concat('bank_od'));
module.exports = { CASH_ROLES, POSITION_ROLES, CARD_ROLE, MONEY_ROLES };
