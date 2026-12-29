'use strict';
/**
 * lib/home-facts-bank.js — the Home Bank card: the LAST SIGNED STATEMENT as carried, else what is waiting, else the bank entries already posted.
 * OWNS      bankCard · bankEntriesPosted · statementLines (no route, no state)
 * CALLED BY lib/home-facts.js (the `bank` card of GET /api/facts/:card), which passes its own small helpers as `helpers`
 * FLOW      bankRead (latest signed · unsigned · chart or posted count, ONE withEntity) -> statementLines -> { lines, figures, state }
 * CARD      28-platform-and-operations/home-facts
 * The statement's date and account come from lib/bank-rec-log.latest (the newest signed run, the log GET /api/books/bank/log reads); the UNEXPLAINED line comes from lib/bank-rec-log.unexplained (bank-hard, 29 Nov: the one rule To do, the practice list and the Bank home read, the newest signed row of EACH account, per currency, CUR-1). With two bank accounts the card used to print only the newest-signed account's difference.
 * "Lines to add" is NOT shown: it is not carried, and a figure is never recomputed here. No statement -> a plain status, never a zero.
 */
const bankLog = require('./bank-rec-log');
const BankStatus = require('./bank-status');
const booksStore = require('./books-store');
const money = require('./money');

/** how many live entries (not reversed, not reversals) touch the shop's bank account(s): one trip, a count the ledger carries */
async function bankEntriesPosted(handle, entity, helpers) {
  const found = await handle.query(
    `SELECT COUNT(DISTINCT h.entry_id) AS n FROM journal_line l JOIN journal_entry h ON h.entry_id = l.entry_id JOIN ledger_account a ON a.account_id = l.account_id
      WHERE l.entity_id = $1 AND h.entity_id = $1 AND a.role = 'bank' AND h.reverses_entry_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = $1 AND r.reverses_entry_id = h.entry_id)`,
    [entity]
  );
  return helpers.toNumber(found.rows[0] && found.rows[0].n);
}

/** the bank facts in one transaction: { row (last signed), waiting (loaded, not signed), posted (entries, only when neither), chart } */
async function bankRead(entity, helpers) {
  const facts = { row: null, waiting: null, posted: 0, chart: [], signedNoRun: false, unexplained: null };
  await helpers.withEntity(entity, async (handle) => {
    facts.row = await bankLog.latest(handle, entity);
    facts.waiting = await bankLog.unsigned(handle, entity);
    if (!facts.row) facts.signedNoRun = (await bankLog.signedAccounts(handle, entity)).length > 0; /* RW2-03: signed months exist, none in the unbroken run */
    if (facts.row) { facts.chart = await booksStore.accounts(handle, entity); facts.unexplained = await bankLog.unexplained(handle, entity); }
    else if (!facts.waiting) facts.posted = await bankEntriesPosted(handle, entity, helpers);
  });
  return facts;
}

/** the unexplained lines of the one rule (lib/bank-rec-log.unexplainedOf by_currency): "Nothing unexplained" when empty, else one Bank-page line per currency, never added across */
function unexplainedLines(owed) {
  if (!owed.length) return [{ text: 'Nothing unexplained', value: 0 }];
  return owed.map((one) => (BankStatus.namesNoFigure(one.why)
    ? { text: BankStatus.wordsOf(one.why, null, one.later_statement), why: one.why, value: null, later_statement: one.later_statement || null, tone: 'dn' } /* FABLE-1130C-01: words and the file, no money */
    : { text: bankLog.WHY_WORDS[one.why || 'unexplained'].replace('{a}', '{money}'), why: one.why || 'unexplained', value: one.unexplained_minor, money: { amount: money.round(one.unexplained_minor / Math.pow(10, money.decimals(one.currency)), one.currency), currency: one.currency }, tone: 'dn' }));
}

/** the difference of the card: { diff, lines }. Two or more bank accounts signed: the one rule's lines and no single row figure; one account: its carried remainder in the Bank page's words (RW1-04: absolute, "A$354.32 unexplained", never "Difference -A$354.32") */
function differenceOf(row, unexplained) {
  if (unexplained && unexplained.count >= 1) return { diff: null, lines: unexplainedLines(unexplained.by_currency) };
  const diff = row.difference_minor;
  if (diff == null) return { diff, lines: [] };
  const major = money.round(Math.abs(diff) / Math.pow(10, money.decimals(row.currency)), row.currency);
  return { diff, lines: [diff === 0 ? { text: 'Nothing unexplained', value: 0 } : { text: '{money} unexplained', value: Math.abs(diff), money: { amount: major, currency: row.currency }, tone: 'dn' }] };
}

/** the lines of a signed statement: its day and account, the difference (or "Nothing unexplained"), and the unsigned one beside it */
function statementLines(row, chart, unsignedLine, unexplained) {
  const account = chart.find((item) => String(item.account_id) === String(row.account_id)) || null,
    statementDay = bankLog.evidenceFields(row).signed_to || null, /* the Bank page's own day: signed_to, one definition */
    { diff, lines: owed } = differenceOf(row, unexplained);
  const lines = [{ text: 'Last statement {when}' + (account && account.name ? ' · ' + account.name : ''), at: statementDay }, ...owed];
  if (unsignedLine) lines.push(unsignedLine);
  return { lines, figures: { statement: { date: statementDay, account: account ? account.name : null, difference_minor: diff, currency: row.currency }, status: unexplained ? bankLog.statusSlice(unexplained) : null } };
}

/** the answer when no statement is signed: the worked-on one, the posted entries, or "no statement loaded yet" (never a zero) */
function noSignedStatement(facts, unsignedLine, helpers) {
  const { waiting, posted } = facts;
  /* RW2-03: months ARE signed off (the Bank page counts them) but none in an unbroken run from the first bank entry: the ONE phrase of the trial balance's bank line, never "not started" */
  if (facts.signedNoRun) return { lines: [{ text: bankLog.NO_RUN_WORDS }].concat(unsignedLine ? [unsignedLine] : []), figures: { statement: null, signed_no_run: true, unsigned: unsignedLine ? { at: unsignedLine.at } : null }, state: 'in_use' };
  if (waiting) return { lines: [unsignedLine], figures: { statement: null, unsigned: { at: unsignedLine.at } }, state: 'in_use' };
  /* l16 home-fix: bank entries already in the books (posted from bills, payments, the day's takings) are use of the Bank area even before a statement is loaded: said, never "Not started" */
  if (posted) return { lines: [{ text: helpers.plural(posted, 'bank entry', 'bank entries') + ' in your books · no statement loaded yet', value: posted }], figures: { statement: null, posted }, state: 'in_use' };
  return { lines: [{ text: 'No statement loaded yet' }], figures: { statement: null }, state: 'not_started' };
}

/** the Home Bank card: { lines, figures, state } for ctx.entity, or the not-provisioned answer */
async function bankCard(ctx, helpers) {
  /* requirement 21: the card says the bank record (signed date, account, difference), so it asks the bank page's own gate and cost stop; a refused seat is told why, with no figure */
  if (ctx.req) {
    const readers = require('./books-readers'), cost = require('./cost');
    const refused = !readers.mayReadBooks(ctx.req, 'bank') ? readers.READ_MONEY_WORDS : (await cost.isCostBlind(ctx.req, ctx.entity)) ? cost.COST_BLIND_READ_SAY : null;
    if (refused) return { lines: [{ text: refused, value: 0 }], figures: {}, state: 'not_started', may: { ok: false, why: 'books_money', say: refused } };
  }
  let facts;
  try {
    facts = await bankRead(ctx.entity, helpers);
  } catch (failure) {
    if (helpers.notProvisioned(failure)) return helpers.notStarted('the ledger is not provisioned');
    throw failure;
  }
  /* a statement loaded and worked on but not signed: its day, said plainly (the figure lives on the device, never recomputed here) */
  const unsignedLine = facts.waiting ? { text: 'Worked on {when} · not signed off yet', at: require('./books-hooks').dayOf(facts.waiting.at, 'UTC') } : null;
  if (!facts.row) return noSignedStatement(facts, unsignedLine, helpers);
  return statementLines(facts.row, facts.chart, unsignedLine, facts.unexplained);
}

module.exports = { bankCard, bankEntriesPosted, statementLines, noSignedStatement };
