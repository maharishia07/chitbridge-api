'use strict';
/**
 * CARD      16-finance/cash-position
 * lib/cash-channels.js — the cash position BY CHANNEL (CARDCASH, the owner 29 Nov 2026): which of the chart's money ledgers are cash (cash on hand, bank accounts) and which are settlement / clearing groups (card 1520, UPI 1510 ...) shown apart.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      channelRows (every channel's ledgers, one row per channel role, all accounts of that role added) · apartFromTransit (cash rows vs settlement groups) · transitFigures (the groups, their sum and the headline the owner picked)
 * CALLED BY lib/books-cashflow (project and read: the ONE place), whose answer GET /api/books/cashflow and the overview cash block return
 * FLOW      balanceAsAt accounts ──▶ channelRows ──▶ apartFromTransit ──▶ transitFigures ──▶ { opening, in_transit, headline_minor }. All sums go through books-money-ops (the engine adds).
 * The roles and their kinds live in lib/cash-roles.js (CHANNELS); a new channel is one row there.
 */
const { CASH_ROLES, TRANSIT_ROLES, channelOf } = require('./cash-roles');
const { sumMinor, addMinor, signMinor } = require('./books-money-ops');

/** what these ledgers come to together, one currency */
const netOf = (accounts, currency) => sumMinor(accounts, currency, (account) => account.net_minor);

/** the ledgers of every channel, ONE row per channel with ALL the chart's accounts of that role added (two card or gateway accounts both count; byRole keeps only the last) */
function channelRows(accounts, currency, kinds) {
  const all = Object.keys(accounts || {}).map((code) => accounts[code]);
  return CASH_ROLES.map((role) => {
    /* the role ledger first (it names the row), then the shop's own / moved-in ledgers of the channel's group (channelOf: the ONE reader) */
    const held = all.filter((account) => channelOf(account, kinds) === role).sort((first, second) => Number(!!second.role) - Number(!!first.role));
    return held.length ? withOverdrawn({ role, code: held[0].code, name: held[0].name, balance_minor: netOf(held, currency) }, held, currency) : null;
  }).filter(Boolean);
}
/** what is overdrawn LEDGER BY LEDGER, carried only when the row's net hides some of it (an account in credit beside an overdrawn one) */
function withOverdrawn(row, held, currency) {
  const overdrawn = Math.abs(netOf(held.filter((account) => signMinor(account.net_minor) === -1), currency));
  return overdrawn > Math.max(0, -row.balance_minor) ? Object.assign(row, { overdrawn_minor: overdrawn }) : row;
}
/** Athi 29 Nov: a settlement / clearing channel (cash-roles TRANSIT_ROLES: card, UPI ...) is NEVER in the cash position or the forecast; it is its own group → { opening (cash + bank rows), in_transit (one row per channel that has a ledger) } */
function apartFromTransit(rows) {
  const held = (rows || []).map((item) => Object.assign({ role: item.role, code: item.code, name: item.name, balance_minor: Number(item.balance_minor || 0) }, item.overdrawn_minor ? { overdrawn_minor: item.overdrawn_minor } : {}));
  return { opening: held.filter((item) => TRANSIT_ROLES.indexOf(item.role) < 0), in_transit: held.filter((item) => TRANSIT_ROLES.indexOf(item.role) >= 0) };
}
/** the figures of ONE definition, always all shown: cash, each in-transit group, their sum, and the HEADLINE = cash + the groups the owner picked (policy_flags.cash_headline_includes; none = cash only). Lodged reports never read headline_minor. */
function transitFigures(in_transit, cash_minor, includes, currency) {
  const picked = (Array.isArray(includes) ? includes : []).filter((role) => TRANSIT_ROLES.indexOf(role) >= 0);
  const pickedRows = in_transit.filter((row) => picked.indexOf(row.role) >= 0);
  return { in_transit, in_transit_minor: sumMinor(in_transit, currency, (row) => row.balance_minor), headline_includes: picked, headline_minor: addMinor(cash_minor, sumMinor(pickedRows, currency, (row) => row.balance_minor), currency) };
}
module.exports = { channelRows, apartFromTransit, transitFigures };
