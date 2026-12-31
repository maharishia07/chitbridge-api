// @stage tested
// CALLED BY lib/books-event-guard.posted · lib/books-action.postEvent (an entry held for the owner's OK, at accept)
// @stage-note [BOOKS · BANK] money in from a statement line, recorded as a sale or as the owner's money, is asked "is it already in the books?" before it is written.
'use strict';
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-money-in-guard.js - the same money is not counted twice
 * OWNS      askIfMoneyStands(entity, built, opts): wraps the post's own look (inside the posting transaction) · the refusal BANK_MONEY_STANDS
 *           THREE PLACES THE MONEY MAY ALREADY STAND, in this order: an entry of the same amount on that bank account · takings not yet in the bank (card / UPI clearing, then cash in hand: a day's takings
 *           or the whole balance of exactly this amount) · an open customer invoice (same amount, else one of the payer the bank's words name). Each names its way on; several are counted, never guessed.
 *           LAST, a SALE only: card takings open on or before that day of at least this amount ("is this deposit part of them?"; the way on is the card settlement with its fee). Smaller open takings ask nothing.
 * FLOW      a built event that says `money_in` { account, minor } and names a bank line ──▶ lock that bank account (the key posting by rules holds) ──▶ lib/bank-line-in-books ──▶ money of the same
 *           amount is there: refused with the entry, nothing written. "No, this is another one" = the same key as for a payment, `another_than: [entry_id]`, kept in the change log with who said it.
 * The line's own reference posted before is the reference guard's answer, not this one's.
 * OWNER     cb-accounting
 * RISK      money (a sale or capital counted twice)
 */
const DAYS = { typed: 45, line: 3 }; /* how far to look: the same as posting by rules */
const WORDS = 'This money looks already in the books. Nothing was posted. Open the entry named; if this is other money, say so.';
/** how each hold is left, said in words; every way is a door the Bank page already has */
const WAYS = {
  clear_takings: 'Takings of this amount are waiting to reach the bank. Answer this line as those takings paid in, or say it is other money.',
  move_cash: 'This amount of takings is still in cash in hand. Answer this line as cash paid into the bank, or say it is other money.',
  match_invoice: 'There is an open invoice this money may pay. Match the invoice, or say it is other money.'
};
/** the rows' figures added in one currency: each row is read in its own, and only that currency's total is taken */
function totalIn(rows, currency, pick) {
  const split = require('./books-money-ops').totalsByCurrency(rows, pick, (row) => row.currency);
  const held = split.by_currency.find((bucket) => bucket.currency === currency);
  return held ? held.minor : 0;
}
/** a ledger's takings offered as where the money stands: its number and name, the day and the figure */
const standingOn = (one, day, minor) => ({ entry_id: one.account_id, entry_no: one.code + ' ' + (one.name || ''), posting_date: day, amount_minor: minor, currency: one.currency });
/** a sale that is no more than the card takings still open may be part of them: asked once, the figure named */
const partWords = (found, currency) => 'Card takings of ' + require('./money-words').moneyWords(totalIn(found, currency, (one) => one.amount_minor), currency) + ' are not banked yet. Is this deposit part of them? Clear them, or say it is other money.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** the chart account a key names: a ledger code, else a role */
const accountOf = (chart, key) => chart.find((one) => !one.is_group && String(one.code) === String(key)) || chart.find((one) => !one.is_group && one.role === key) || null;

/** the look inside the posting transaction: the bank account first (locked), then the other places the money may stand */
async function lookFirst(handle, entity, event, moneyIn) {
  const line = require('./bank-source-ref').bankRefOfEvent(event);
  const account = accountOf(await require('./books-store').accounts(handle, entity), moneyIn.account);
  if (!account) return; /* the writer refuses an unknown account in its own words */
  await require('./xact-lock').lockKeys(handle, entity, ['bankrule|' + account.account_id]);
  const there = await require('./bank-line-in-books').lineInBooks(handle, entity, { ref: line, account_id: account.account_id, side: 'in', amount_minor: moneyIn.minor, date: event.date, days: DAYS, taken: (event.ask || {}).another_than });
  if (there && there.why === 'posted_before') return;
  if (!there) return lookBeyondBank(handle, entity, event, moneyIn);
  const existing = [{ entry_id: there.entry_id, entry_no: there.entry_no, posting_date: there.posting_date, amount_minor: moneyIn.minor, currency: event.currency }];
  throw Object.assign(new Error(WORDS), { code: 'BANK_MONEY_STANDS', refused: true, existing });
}
/** ledgers of these roles whose open takings are exactly the figure: one day's, or all of what is open */
async function takingsOfAmount(handle, entity, event, moneyIn, ledgers) {
  const open = await require('./books-card-clearing').takingsOpen(handle, entity, ledgers, event.date, event.currency);
  return open.flatMap((one) => {
    const day = one.days.find((each) => each.minor === moneyIn.minor);
    if (!day && one.balance_minor !== moneyIn.minor) return [];
    return [standingOn(one, (day || one.days[0]).day, moneyIn.minor)];
  });
}
/** a sale only: the card takings open on or before the deposit's day that together are at least the deposit (a card payout less its fee) */
async function takingsCovering(handle, entity, event, moneyIn, ledgers) {
  if (!moneyIn.sale) return [];
  const read = await require('./books-card-clearing').takingsOpen(handle, entity, ledgers, event.date, event.currency);
  const open = read.filter((one) => one.currency === event.currency); /* takings in another currency are never part of this deposit */
  if (totalIn(open, event.currency, (one) => one.balance_minor) < moneyIn.minor) return [];
  return open.map((one) => standingOn(one, one.days[0].day, one.balance_minor));
}
/** the open customer invoices this money fits: the same figure first, else the payer the bank's words name; one row per invoice */
async function invoicesOf(handle, entity, event, moneyIn) {
  const bankOpen = require('./bank-open');
  const open = await bankOpen.openOf(handle, entity, 'customer', event.currency);
  if (!open.length) return [];
  const parties = bankOpen.partiesOf(await require('./books-daybook').partyNames(handle, entity), false);
  const fitting = bankOpen.docsFitting(open, parties, { amount_minor: moneyIn.minor, words: moneyIn.words });
  const found = fitting.same.length ? fitting.same : fitting.payer;
  if (!found.length) return [];
  const numbers = await require('./books-store').billNos(handle, entity, found.map((doc) => doc.ref));
  return found.map((doc) => ({ entry_id: UUID.test(doc.ref) ? doc.ref : doc.party, entry_no: numbers[doc.ref] || doc.ref, posting_date: doc.date, amount_minor: doc.open_minor, currency: event.currency }));
}
/** not on the bank account: takings not yet paid in, then an open invoice. The first place that has it answers; what the person already called other money is left out */
async function lookBeyondBank(handle, entity, event, moneyIn) {
  const chart = await require('./books-store').accounts(handle, entity);
  const answered = new Set((event.ask || {}).another_than || []);
  const clearing = require('./books-card-clearing');
  const places = [
    ['clear_takings', () => takingsOfAmount(handle, entity, event, moneyIn, clearing.cardLedgers(chart))],
    ['move_cash', () => takingsOfAmount(handle, entity, event, moneyIn, chart.filter((one) => one.role === 'cash' && !one.is_group))],
    ['match_invoice', () => invoicesOf(handle, entity, event, moneyIn)],
    ['part_of_takings', () => takingsCovering(handle, entity, event, moneyIn, clearing.cardLedgers(chart))]
  ];
  let saidOther = false; /* the person already called it other money than what one of these places holds: the softer question is not put on top of it */
  for (const [way, find] of places) {
    if (way === 'part_of_takings' && saidOther) continue;
    const all = await find(), found = all.filter((one) => !answered.has(one.entry_id));
    saidOther = saidOther || found.length < all.length;
    if (!found.length) continue;
    const words = (way === 'part_of_takings' ? partWords(found, event.currency) : WAYS[way] + (found.length > 1 ? ' ' + found.length + ' of them fit.' : '')) + ' Nothing was posted.';
    throw Object.assign(new Error(words), { code: 'BANK_MONEY_STANDS', refused: true, existing: found.map((one) => Object.assign({ way, count: found.length }, way === 'part_of_takings' ? { total_minor: totalIn(found, event.currency, (each) => each.amount_minor) } : {}, one)) });
  }
}
/** who said it is other money, beside the entry it was said for */
async function keepAnswer(handle, entity, event, written) {
  const others = (event.ask || {}).another_than;
  if (others && others.length) await require('./books-store').logChange(handle, entity, { by: event.by, table_name: 'journal_entry', row_id: written.entry_id, field: 'another_than', old: null, new: others.join(',') });
}
/** money from a statement line is the owner's capital only where the business has an owner's capital: a company or a trust is refused in words (the ledgers for a director's money are not decided). Not said = not refused. */
async function refuseCompanyCapital(entity, body) {
  if (!/^bank:/.test(String((body || {}).client_ref || ''))) return;
  const setup = await require('../db').withEntity(entity, (handle) => require('./country-setup').profile(handle, entity, { constitution: false }));
  if (setup.takes_drawings === false) throw require('./books-period').refuse("This business keeps no owner's capital (a company or a trust). Money from a director or shareholder is a loan or share capital: record it as a loan, or ask your accountant. Nothing was posted.");
}
/** opts → the same, asking first. A door's own look and record stay, after these. */
function askIfMoneyStands(entity, built, opts) {
  if (!built.money_in || !require('./bank-source-ref').bankRefOfEvent(built.ev)) return;
  const before = opts.before, after = opts.after;
  opts.before = async (handle) => {
    await lookFirst(handle, entity, built.ev, built.money_in);
    if (before) await before(handle);
  };
  opts.after = async (handle, written) => {
    await keepAnswer(handle, entity, built.ev, written);
    if (after) await after(handle, written);
  };
}

module.exports = { askIfMoneyStands, refuseCompanyCapital, WORDS };
