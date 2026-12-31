/**
 * lib/bank-limit.js — AN AGREED LIMIT on an account (an overdraft now; a card takes it as it is): what is drawn, what is left, how far past.
 * OWNER     cb-settings
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * FLOW      limit, end day, ledger balance, today ──▶ state ──▶ drawn, left, past
 * RISK      money
 * OWNS      state({ limit_minor, limit_until, balance_minor, today }) → { limit_minor, until, drawn_minor, left_minor, past_minor, ended }
 * CALLED BY lib/bank-accounts.js (the list and the opened account)
 * ⚠️ balance_minor is the ledger's debits less credits: below zero is money owed. The limit is never counted as money the shop has: no total reads it.
 * ⚠️ An ended limit leaves nothing to use, and everything drawn is past it.
 */
'use strict';

function state(given) {
  const limit = given.limit_minor;
  if (!Number.isSafeInteger(limit) || limit <= 0) return null;
  const drawn = Math.max(0, -(Number(given.balance_minor) || 0));
  const until = given.limit_until || '';
  const ended = !!until && until < given.today;
  const room = ended ? 0 : limit;
  return { limit_minor: limit, until, drawn_minor: drawn, left_minor: Math.max(0, room - drawn), past_minor: Math.max(0, drawn - room), ended };
}

module.exports = { state };
