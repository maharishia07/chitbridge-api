'use strict';
/**
 * lib/books-parties-check.js — the Ledger page's "parties agree" figure, said by the server (13 Dec 2026, STEERING §3 r14: the web never adds a figure up; cap-books.js bkLgFigs summed the parties itself).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      partiesCheckOf(handle, entity, held) → { agree, amount_minor, entries, list_minor, ledger_minor, currency } | null · keysOf(handle, entity, held) → { parties_check } | {} (the route's one call)
 * CALLED BY routes/books.js GET /ledger/:account?parties_check=1 (a control account, no ?party)
 * FLOW      the side's party list total (books-dues.partyDues → ctx.listTotal, the ONE list figure /dues?control=1 shows as tb_control.list_minor) against the ledger's own closing_minor (books-closing, already read by the route); nothing is added here
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * Signs are the rows' own: a customer owing is positive, a supplier owed is negative, as the ledger closes. amount_minor = ledger less list (0 = agrees), as the page worked it out before.
 * Opt-in: the list read is a full dues read, so a plain ledger open never pays it.
 */
const Dues = require('./books-dues');
const MoneyOps = require('./books-money-ops');
const ROLE_OF = { debtors: 'debtors', creditors: 'creditors' };
const noNames = async () => new Map(); /* the check needs the list's total, never a name */
/**
 * held = { req, account (the chart row), asOf (the ledger's `to`), closingMinor (the route's closing_minor), currency, lines (the reply's lines: entries naming no party are counted) }
 * null for an account that is not a control account.
 */
async function partiesCheckOf(handle, entity, held) {
  const role = ROLE_OF[held.account && held.account.role];
  if (!role) return null;
  const read = await Dues.partyDues(handle, entity, { req: held.req, books: held.req.books, fin: false, sides: [role], asOf: held.asOf, partyNames: noNames, needsOf: null });
  const listMinor = Number(read.ctx.listTotal[role] || 0);
  const amountMinor = MoneyOps.diffMinor(held.closingMinor, listMinor, held.currency);
  const entries = (held.lines || []).filter((line) => !line.party_id && !line.party_name).length;
  return { agree: amountMinor === 0, amount_minor: amountMinor, entries, list_minor: listMinor, ledger_minor: held.closingMinor, currency: held.currency };
}
/** the ledger route's one call: { parties_check } when asked (?parties_check=1), on a control account, with no ?party; {} otherwise. held = { req, account, party, asOf, base (the reply so far: its closing_minor), lines, currency } */
async function keysOf(handle, entity, held) {
  if (held.req.query.parties_check !== '1' || held.party) return {};
  return { parties_check: await partiesCheckOf(handle, entity, { req: held.req, account: held.account, asOf: held.asOf, closingMinor: held.base.closing_minor, currency: held.currency, lines: held.lines }) };
}
module.exports = { partiesCheckOf, keysOf };
