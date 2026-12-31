// @stage tested
// CALLED BY lib/books-event-guard.posted · lib/books-action.postEvent (an entry held for the owner's OK, at accept)
// @stage-note [BOOKS · BANK] money in from a statement line, recorded as a sale or as the owner's money, is asked "is it already in the books?" before it is written.
'use strict';
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-money-in-guard.js - the same money is not counted twice
 * OWNS      askIfMoneyStands(entity, built, opts): wraps the post's own look (inside the posting transaction) · the refusal BANK_MONEY_STANDS
 * FLOW      a built event that says `money_in` { account, minor } and names a bank line ──▶ lock that bank account (the key posting by rules holds) ──▶ lib/bank-line-in-books ──▶ money of the same
 *           amount is there: refused with the entry, nothing written. "No, this is another one" = the same key as for a payment, `another_than: [entry_id]`, kept in the change log with who said it.
 * The line's own reference posted before is the reference guard's answer, not this one's.
 * OWNER     cb-accounting
 * RISK      money (a sale or capital counted twice)
 */
const DAYS = { typed: 45, line: 3 }; /* how far to look: the same as posting by rules */
const WORDS = 'This money looks already in the books. Nothing was posted. Open the entry named; if this is other money, say so.';

/** the chart account a key names: a ledger code, else a role */
const accountOf = (chart, key) => chart.find((one) => !one.is_group && String(one.code) === String(key)) || chart.find((one) => !one.is_group && one.role === key) || null;

async function lookFirst(handle, entity, event, moneyIn) {
  const line = require('./bank-source-ref').bankRefOfEvent(event);
  const account = accountOf(await require('./books-store').accounts(handle, entity), moneyIn.account);
  if (!account) return; /* the writer refuses an unknown account in its own words */
  await require('./xact-lock').lockKeys(handle, entity, ['bankrule|' + account.account_id]);
  const there = await require('./bank-line-in-books').lineInBooks(handle, entity, { ref: line, account_id: account.account_id, side: 'in', amount_minor: moneyIn.minor, date: event.date, days: DAYS, taken: (event.ask || {}).another_than });
  if (!there || there.why === 'posted_before') return;
  const existing = [{ entry_id: there.entry_id, entry_no: there.entry_no, posting_date: there.posting_date, amount_minor: moneyIn.minor, currency: event.currency }];
  throw Object.assign(new Error(WORDS), { code: 'BANK_MONEY_STANDS', refused: true, existing });
}
/** who said it is other money, beside the entry it was said for */
async function keepAnswer(handle, entity, event, written) {
  const others = (event.ask || {}).another_than;
  if (others && others.length) await require('./books-store').logChange(handle, entity, { by: event.by, table_name: 'journal_entry', row_id: written.entry_id, field: 'another_than', old: null, new: others.join(',') });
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

module.exports = { askIfMoneyStands, WORDS };
