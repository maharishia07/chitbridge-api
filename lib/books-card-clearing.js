/**
 * books-card-clearing.js — card and EFTPOS money the acquirer has not yet paid into the bank: the ONE read of how much sits unsettled in the card clearing ledger and for how long.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      openCard(handle, entity, chart, shopDay, currency) → every card ledger's open takings, however young (W-56: GET /bank/rail books.card_sales, the engine's "is there anything to clear?") · unsettledCard(handle, entity, accounts, shopDay, currency) → { threshold_days, accounts: [{ account_id, code, name, currency, balance_minor, aged_minor, since, age_days }] }; the FIFO age of a debit balance
 * CALLED BY routes/books.js GET /bank/statement-files (the Bank home flags it for the owner and the shop's auditor alike: both read that route) · lib/books-todo (the To do row card_not_settled, the same reader)
 * FLOW      the transit-role ledgers (card · UPI; chart) → their posted days, net per day → settled money (credits) clears the OLDEST takings first → what is left, and its oldest day → age against the shop's day
 * CARD      14-accounting/README
 * ⭐ P2-11 (28 Nov walk): A$924.00 sat in 1520 from July to September and no screen drew the eye to it. A card takings debit that is not matched by a settlement within CARD_SETTLE_DAYS is flagged.
 *   The age runs from the posting day of the oldest takings still unsettled (first in, first out: a later settlement pays the oldest takings). A ledger with a credit balance is never flagged BY THESE TWO (fifoOf, unsettledCard); a credit (payouts with no sales behind them, walk P-11) is read by unmatchedClearing / unmatchedOf below: the To do row clearing_not_cleared, the trial balance and the P&L sentence all read that one function.
 * ⚠️ NOT LAW, NOT A SWITCH: a card acquirer pays in a few working days; CARD_SETTLE_DAYS = 7 is a reading aid, the same for every shop. The books are not changed by it.
 */
'use strict';

const MoneyOps = require('./books-money-ops');
const { TRANSIT_ROLES } = require('./cash-roles'); /* the ONE list of clearing (transit) roles: card · upi */

const CARD_SETTLE_DAYS = 7;
const DAY_MS = 86400000;
const daysBetween = (from, to) => Math.round((Date.parse(String(to).slice(0, 10) + 'T00:00:00Z') - Date.parse(String(from).slice(0, 10) + 'T00:00:00Z')) / DAY_MS);

/** the transit-role (card · UPI settlement) ledgers of the chart that the page lists (a group is no ledger); the roles are lib/cash-roles TRANSIT_ROLES, never a literal here */
const cardLedgers = (chart) => (chart || []).filter((item) => TRANSIT_ROLES.includes(item.role) && !item.is_group);

/**
 * one ledger's days (oldest first, each { day, net_minor }: debit minus credit) → the takings still unsettled, first in first out → { balance_minor, aged_minor, since, age_days }
 * (balance 0 and no day when nothing is unsettled). A credit balance is nothing unsettled.
 */
function openDaysOf(days, currency) {
  const open = [];
  for (const row of days) {
    let dayNet = Number(row.net_minor) || 0;
    if (dayNet > 0) open.push({ day: row.day, minor: dayNet });
    while (dayNet < 0 && open.length) {
      const take = Math.min(open[0].minor, MoneyOps.diffMinor(0, dayNet, currency));
      open[0].minor = MoneyOps.diffMinor(open[0].minor, take, currency);
      dayNet = MoneyOps.addMinor(dayNet, take, currency);
      if (open[0].minor === 0) open.shift();
    }
  }
  return open;
}
function fifoOf(days, shopDay, currency) {
  const open = openDaysOf(days, currency);
  const balance = MoneyOps.sumMinor(open, currency, (item) => item.minor);
  if (!balance) return { balance_minor: 0, aged_minor: 0, since: null, age_days: 0 };
  const aged = MoneyOps.sumMinor(open.filter((item) => daysBetween(item.day, shopDay) > CARD_SETTLE_DAYS), currency, (item) => item.minor);
  return { balance_minor: balance, aged_minor: aged, since: open[0].day, age_days: Math.max(0, daysBetween(open[0].day, shopDay)) };
}

/** the card-role ledgers' takings still unsettled, however young: [{ account_id, code, name, currency, balance_minor, aged_minor, since, age_days }], none for a ledger with nothing open. The ONE read: unsettledCard (the Bank home flag) and the bank rail's card_sales (W-56) both take it. */
/** the posted days of these ledgers to `asOf`, net per day (debit minus credit); with a currency, only the lines in it */
async function daysOf(handle, entity, ledgers, asOf, currency) {
  const found = await handle.query(
    `SELECT l.account_id, h.posting_date::text AS day, SUM(l.dr_minor - l.cr_minor)::bigint AS net_minor
       FROM journal_line l JOIN journal_entry h ON h.entry_id = l.entry_id AND h.entity_id = l.entity_id
      WHERE l.entity_id = $1 AND l.account_id = ANY($2::uuid[]) AND h.posting_date <= $3::date AND ($4::text IS NULL OR l.currency = $4)
      GROUP BY l.account_id, h.posting_date ORDER BY h.posting_date`,
    [entity, ledgers.map((item) => item.account_id), asOf, currency || null]
  );
  return (item) => found.rows.filter((row) => row.account_id === item.account_id);
}
/** each of these ledgers' takings still unsettled in `currency`, day by day (first in, first out): [{ account_id, code, name, currency, balance_minor, days: [{ day, minor }] }]; none for a ledger with nothing open */
async function takingsOpen(handle, entity, ledgers, asOf, currency) {
  if (!ledgers.length) return [];
  const rowsOf = await daysOf(handle, entity, ledgers, asOf, currency);
  return ledgers
    .map((item) => {
      const days = openDaysOf(rowsOf(item), currency);
      const [held] = MoneyOps.totalsByCurrency(days, (day) => day.minor, () => currency).by_currency; /* the read above took only this currency's lines */
      return { account_id: item.account_id, code: String(item.code), name: item.name || null, currency, balance_minor: held ? held.minor : 0, days };
    })
    .filter((item) => item.days.length);
}
async function openCard(handle, entity, chart, shopDay, currency) {
  const ledgers = cardLedgers(chart);
  if (!ledgers.length) return [];
  const rowsOf = await daysOf(handle, entity, ledgers, shopDay);
  return ledgers
    .map((item) => Object.assign({ account_id: item.account_id, code: String(item.code), name: item.name || null, currency }, fifoOf(rowsOf(item), shopDay, currency)))
    .filter((item) => item.balance_minor > 0);
}

/** the card-role ledgers' takings not yet settled to the bank, older than the settle window: { threshold_days, accounts: [...openCard rows with aged_minor > 0] } (the ONE reader the Bank home flag reads) */
async function unsettledCard(handle, entity, chart, shopDay, currency) {
  const open = await openCard(handle, entity, chart, shopDay, currency);
  return { threshold_days: CARD_SETTLE_DAYS, accounts: open.filter((item) => item.aged_minor > 0) };
}

/**
 * W-23/W-25 · the ONE read of a clearing account in CREDIT: a transit ledger (card · UPI) whose net balance at `asOf` is a credit — money that came in with no sale behind it yet. Not an overdraft: the engine presents it
 * "not yet matched to sales" (engines ledger-present R10). → [{ account_id, code, name, currency, unmatched_minor }] (the credit, positive); the trial balance row and the To do copy this, never re-read it.
 */
async function unmatchedClearing(handle, entity, chart, asOf, currency) {
  const ledgers = cardLedgers(chart);
  if (!ledgers.length) return [];
  const found = await handle.query(
    `SELECT l.account_id, SUM(l.dr_minor - l.cr_minor)::bigint AS net_minor
       FROM journal_line l JOIN journal_entry h ON h.entry_id = l.entry_id AND h.entity_id = l.entity_id
      WHERE l.entity_id = $1 AND l.account_id = ANY($2::uuid[]) AND h.posting_date <= $3::date
      GROUP BY l.account_id`,
    [entity, ledgers.map((item) => item.account_id), asOf]
  );
  const balanceOf = new Map((found.rows || []).map((row) => [row.account_id, Number(row.net_minor)]));
  return ledgers.filter((item) => balanceOf.get(item.account_id) < 0).map((item) => ({ account_id: item.account_id, code: String(item.code), name: item.name || null, currency, unmatched_minor: -balanceOf.get(item.account_id) }));
}
/** unmatchedClearing over the shop's own chart, never failing its caller: a read that cannot be made (no table, a stub) leaves the flag out and says so in the log — the trial balance and the To do still answer */
async function unmatchedOf(handle, entity, asOf, currency) {
  try {
    return await unmatchedClearing(handle, entity, await require('./books-store').accounts(handle, entity), asOf, currency);
  } catch (failure) {
    require('./logger').fellBack('clearing accounts in credit could not be read: the flag is left out', failure);
    return [];
  }
}
/** the To do row "clearing_not_cleared": names the account(s), carries the credit per account (the page draws the amount in its money unit); no journal, no auto-clear */
function addUnmatchedRow(addRow, unmatched) {
  if (!unmatched || !unmatched.length) return;
  const first = unmatched[0];
  addRow('clearing_not_cleared', unmatched.length, first.code + ' ' + (first.name || '') + (unmatched.length > 1 ? ' and ' + (unmatched.length - 1) + ' more hold' : ' holds') + ' money in credit that no sale is behind. Match the payouts to sales, or ask your accountant.', { label: 'Open Bank', screen: 'bank', call: 'GET /api/books/bank/statement-files' }, unmatched.map((item) => ({ code: item.code, currency: item.currency, unmatched_minor: item.unmatched_minor })));
}
/** verifier (e) / V2-06: the takings past the settle window for the owner's To do, by THE reader the Bank home flag reads (unsettledCard); a read that fails leaves the row out, never the To do */
async function unsettledOf(handle, entity, shopDay, currency) {
  try {
    return (await unsettledCard(handle, entity, await require('./books-store').accounts(handle, entity), shopDay, currency)).accounts;
  } catch (failure) {
    require('./logger').fellBack('card takings not yet settled could not be read: the To do row is left out', failure);
    return [];
  }
}
/** '2026-07-12' → '12 Jul 2026' */
const { dayWords } = require('./books-lock-note');
/** the To do row "card_not_settled": the same accounts the Bank home flags; the sentence carries no figure (the page draws each amount in its money unit from `items`) */
function addUnsettledRow(addRow, accounts) {
  if (!accounts || !accounts.length) return;
  const first = accounts[0],
    named = first.code + ' ' + (first.name || '') + (accounts.length > 1 ? ' and ' + (accounts.length - 1) + ' more' : '');
  addRow('card_not_settled', accounts.length, 'Card takings in ' + named.trim() + ' have not reached the bank after ' + CARD_SETTLE_DAYS + ' days, the oldest from ' + dayWords(first.since) + ' (' + first.age_days + ' days). Check the payouts on your bank statement, or ask your card provider.', { label: 'Open Bank', screen: 'bank', call: 'GET /api/books/bank/statement-files' }, accounts.map((item) => ({ code: item.code, currency: item.currency, aged_minor: item.aged_minor, since: item.since, age_days: item.age_days })));
}

module.exports = { takingsOpen, cardLedgers, unsettledCard, openCard, unmatchedClearing, unmatchedOf, addUnmatchedRow, unsettledOf, addUnsettledRow, fifoOf, CARD_SETTLE_DAYS };
