'use strict';
/**
 * lib/own-transfer.js - requirement 5 step 0: ONE MOVE BETWEEN TWO OWN BANK ACCOUNTS IS ONE ENTRY; the other side of it is ASKED ABOUT, never posted unasked and never refused flatly.
 * OWNS      askOf(body, kind) (the three fields of a request) · guard(handle, entity, event) (inside the posting transaction) · guardOtherAnswer (a bank line answered as something else: is it a move's other side?) · takeSame(entity, built) ("same transfer": claims, posts nothing)
 *           · sideFor(handle, entity, entryId, accountKey) (which side a claim is) · otherAccount(handle, entity, event) (a replay naming another account)
 * OWNER     cb-accounting
 * CALLED BY lib/books-manual (the contra builder and post) · lib/books-event-guard (the posting writer) · lib/bank-line-accept (the Bank page's marks)
 * FLOW      a contra from a bank line ──▶ lock both accounts (the rules door's own key, in order) ──▶ is the same money between them already in the books within 14 days? ──▶ not answered: 409
 *           naming the entries ──▶ "another one": posts ──▶ "same one": the line claims the standing entry for its account
 * CARD      14-accounting/books-posting
 * RISK      money (a second entry for one movement of money)
 *
 * An account that was not stated is stored as unknown. Nothing here words a tax or a fee.
 */
const { isBankLedger, TRANSIT_ROLES } = require('./cash-roles');
const { refuse } = require('./bank-rec-log');
const { toMinor } = require('./books-cashflow');

/** days either side of the entry's own day in which the same money between the same two accounts is asked about */
const WINDOW_DAYS = 14;
const MOST_NAMED = 5;
const MOST_ANSWERED = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEYS = ['line_account', 'same_entry', 'another_than'];
const STANDS_WORDS = 'This move between your two accounts looks already in the books. Nothing was posted. Open the entry named; if this is a second, separate move, record it from the Bank page.';
const WRONG_WORDS = 'The account named for this bank line is not one side of this move. Nothing was posted.';

const fault = (code, message, more) => Object.assign(new Error(message), { code, refused: true }, more);
const wrongAccount = () => fault('BANK_LINE_ACCOUNT_WRONG', WRONG_WORDS, { field: 'line_account' });
const isId = (value) => typeof value === 'string' && UUID.test(value);
const isIdList = (value) => Array.isArray(value) && value.length <= MOST_ANSWERED && value.every(isId);
const bankLineRef = (event) => require('./bank-source-ref').bankRefOfEvent(event);

/** same_entry is one entry's id, another_than a list of them */
function refuseAnswerShapes(body) {
  if (body.same_entry !== undefined && !isId(body.same_entry)) throw refuse('same_entry is the id of one entry.');
  if (body.another_than !== undefined && !isIdList(body.another_than)) throw refuse('another_than is a list of entry ids.');
}
/** the three fields as sent → { line_account, same_entry, another_than } | null. Only a move (contra) that names its bank line carries them: anywhere else they are refused, never ignored. */
function askOf(body, kind) {
  const given = KEYS.filter((key) => body[key] !== undefined);
  if (!given.length) return null;
  if (kind !== 'contra' || !/^bank:/.test(String(body.client_ref || ''))) throw refuse(given.join(', ') + ' belong to a move between accounts recorded from a bank line (client_ref bank:...); nothing was posted.');
  refuseAnswerShapes(body);
  return { line_account: String(body.line_account || '').trim(), same_entry: body.same_entry || '', another_than: body.another_than || [] };
}

/** the account a key (a code, else a role) names in the chart */
function accountOf(chart, key) {
  const typed = String(key || '').trim();
  return chart.find((one) => !one.is_group && String(one.code) === typed) || chart.find((one) => !one.is_group && one.role === typed) || null;
}

/** the two ends of a move, and whether both are bank accounts */
async function endsOf(handle, entity, event) {
  const chart = await require('./books-store').accounts(handle, entity);
  const from = accountOf(chart, event.from), to = accountOf(chart, event.to);
  return { chart, from, to, banks: !!(from && to && isBankLedger(chart, from) && isBankLedger(chart, to)) };
}

/** the side the stated account is: the account row, or null when none was stated; another account is refused */
function sideOf(ends, stated) {
  if (!stated) return null;
  const account = accountOf(ends.chart, stated);
  const end = account && [ends.from, ends.to].find((one) => one && one.account_id === account.account_id);
  if (!end) throw wrongAccount();
  return end;
}

const hasSides = () => require('./schema').hasColumn('books_bank_line', 'account_id');

/**
 * a clearing channel (card, UPI) of which no statement is kept or signed has no other side that could arrive: a move to or from it that already holds a bank line is another line's money (two equal
 * settlements are two settlements), so it is not asked about. An entry with no bank line (typed by hand) still is. Between two banks nothing changes. → the account ids this is true of
 */
async function loneEnds(handle, entity, accounts) {
  const channels = accounts.filter((one) => TRANSIT_ROLES.includes(one.role)).map((one) => one.account_id);
  if (!channels.length) return [];
  if (!(await require('./schema').hasColumn('bank_statement_file', 'account_id'))) return channels;
  const held = require('./bank-statement-file').statementHeldSql('a', '$1', await require('./bank-rec-log').ready());
  const lone = await handle.query(`SELECT a.account_id FROM ledger_account a WHERE a.entity_id = $1 AND a.account_id = ANY($2::uuid[]) AND NOT ${held}`, [entity, channels]);
  return lone.rows.map((row) => row.account_id);
}
/** THE ONE place the clause above is written, for both looks: `n` = the parameter holding loneEnds */
const spentSql = (n) => `AND NOT ((f.account_id = ANY($${n}::uuid[]) OR t.account_id = ANY($${n}::uuid[])) AND EXISTS (SELECT 1 FROM books_bank_line h WHERE h.entity_id = j.entity_id AND h.entry_id = j.entry_id))`;

const standingSql = (sides) => `SELECT j.entry_id::text AS entry_id, j.entry_no, j.posting_date::text AS posting_date, f.cr_minor::text AS amount_minor,
    ${sides ? 'EXISTS (SELECT 1 FROM books_bank_line b WHERE b.entity_id = j.entity_id AND b.entry_id = j.entry_id AND b.account_id = $8)' : 'FALSE'} AS side_taken
  FROM journal_entry j
  JOIN journal_line f ON f.entity_id = j.entity_id AND f.entry_id = j.entry_id AND f.account_id = $2 AND f.cr_minor > 0
  JOIN journal_line t ON t.entity_id = j.entity_id AND t.entry_id = j.entry_id AND t.account_id = $3 AND t.dr_minor > 0
  WHERE j.entity_id = $1 AND j.posting_date BETWEEN $4::date - ${WINDOW_DAYS} AND $4::date + ${WINDOW_DAYS} AND (f.cr_minor = $5 OR ($6::boolean AND f.cr_minor > $5))
    AND j.reverses_entry_id IS NULL AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = j.entity_id AND r.reverses_entry_id = j.entry_id)
    AND j.source_ref IS DISTINCT FROM $7
    ${sides ? spentSql(9) : ''}
  ORDER BY abs(j.posting_date - $4::date), j.created_at LIMIT ${MOST_NAMED}`;

/**
 * the moves already in the books that this one may be. The same amount; on the STATED receiving side also a LARGER move whose receiving side has no line yet, for this may be
 * what arrived after a bank's fee. With no account said, only the same amount is asked about: else any smaller move would be asked about beside any larger one.
 */
async function standing(handle, entity, event, ends, side) {
  const sides = await hasSides();
  const amount = toMinor(event.amount, event.currency) + toMinor(event.fee || 0, event.currency); /* what LEFT: a move with a bank's fee is compared by the whole of it */
  const mayBeFeeShort = !!side && side.account_id === ends.to.account_id;
  const values = [entity, ends.from.account_id, ends.to.account_id, event.date, amount, mayBeFeeShort, event.source_ref || null].concat(sides ? [(side || ends.to).account_id, await loneEnds(handle, entity, [ends.from, ends.to])] : []);
  const rows = (await handle.query(standingSql(sides), values)).rows;
  return rows.filter((row) => Number(row.amount_minor) === amount || !row.side_taken).map((row) => ({
    entry_id: row.entry_id, entry_no: row.entry_no, posting_date: row.posting_date, amount_minor: Number(row.amount_minor), currency: event.currency,
    from: ends.from.code, to: ends.to.code, may_be_same: !(side && row.side_taken)
  }));
}

const stands = (existing) => fault('BANK_TRANSFER_STANDS', STANDS_WORDS, { existing });

/** both accounts' locks, the ONE key the rules door takes per account, in one order */
const lockEnds = (handle, entity, ends) => require('./xact-lock').lockKeys(handle, entity, ['bankrule|' + ends.from.account_id, 'bankrule|' + ends.to.account_id]);

/** the entries the person has said this is another payment than */
const answeredOf = (event) => new Set((event.ask || {}).another_than || []);
/**
 * inside the posting transaction, after the replay check: a contra from a bank line between two bank accounts is asked about when the books may hold it already, and the claim its writer makes is
 * told which side it is (event.claim_side). Mutates the event: the writer of the same transaction reads it.
 */
async function guard(handle, entity, event) {
  if (!bankLineRef(event)) return;
  if (event.type !== 'contra') return guardOtherAnswer(handle, entity, event);
  const ends = await endsOf(handle, entity, event);
  if (!ends.from || !ends.to) return; /* the writer refuses an unknown account in its own words */
  const side = sideOf(ends, (event.ask || {}).line_account);
  if (side) event.claim_side = { account_id: side.account_id, transfer: ends.banks };
  if (!ends.banks) return;
  await lockEnds(handle, entity, ends);
  const answered = answeredOf(event);
  const found = await standing(handle, entity, event, ends, side);
  if (found.some((one) => !answered.has(one.entry_id))) throw stands(found);
}

/** moves between two own banks within WINDOW_DAYS with the side of account $2 ($6: money in) not yet claimed by a statement line, for exactly this amount */
const freeSideSql = (sides) => `SELECT w.n::int AS line_no, m.* FROM unnest($2::uuid[], $4::bigint[], $6::boolean[]) WITH ORDINALITY AS w(account_id, amount_minor, money_in, n) CROSS JOIN LATERAL (
  SELECT abs(j.posting_date - $5::date) AS days, j.created_at, j.entry_id::text AS entry_id, j.entry_no, j.posting_date::text AS posting_date, f.account_id::text AS from_id, t.account_id::text AS to_id
  FROM journal_entry j
  JOIN journal_line f ON f.entity_id = j.entity_id AND f.entry_id = j.entry_id AND f.account_id = ANY($3::uuid[]) AND f.cr_minor > 0
  JOIN journal_line t ON t.entity_id = j.entity_id AND t.entry_id = j.entry_id AND t.account_id = ANY($3::uuid[]) AND t.dr_minor > 0 AND t.account_id <> f.account_id
  WHERE j.entity_id = $1 AND j.posting_date BETWEEN $5::date - ${WINDOW_DAYS} AND $5::date + ${WINDOW_DAYS}
    AND (CASE WHEN w.money_in THEN t.account_id = w.account_id AND t.dr_minor = w.amount_minor ELSE f.account_id = w.account_id AND f.cr_minor = w.amount_minor END)
    AND j.reverses_entry_id IS NULL AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = j.entity_id AND r.reverses_entry_id = j.entry_id)
    AND j.source_ref IS DISTINCT FROM $7
    ${sides ? 'AND NOT EXISTS (SELECT 1 FROM books_bank_line b WHERE b.entity_id = j.entity_id AND b.entry_id = j.entry_id AND b.account_id = w.account_id) ' + spentSql(8) : ''}
  ORDER BY abs(j.posting_date - $5::date), j.created_at LIMIT ${MOST_NAMED}) m
  ORDER BY w.n, m.days, m.created_at`;

/** any move between two own banks within WINDOW_DAYS: asked first, so a line with none near costs no preview */
const NEAR_SQL = `SELECT 1 FROM journal_entry j
  JOIN journal_line f ON f.entity_id = j.entity_id AND f.entry_id = j.entry_id AND f.account_id = ANY($2::uuid[]) AND f.cr_minor > 0
  JOIN journal_line t ON t.entity_id = j.entity_id AND t.entry_id = j.entry_id AND t.account_id = ANY($2::uuid[]) AND t.dr_minor > 0 AND t.account_id <> f.account_id
  WHERE j.entity_id = $1 AND j.posting_date BETWEEN $3::date - ${WINDOW_DAYS} AND $3::date + ${WINDOW_DAYS} AND j.reverses_entry_id IS NULL LIMIT 1`;

/** the one query every written bank line pays: is there any OTHER entry near with the same account, side and amount as a line just written? Almost always no, and nothing more is read */
const TWIN_SQL = `SELECT 1 FROM journal_line n
  JOIN journal_line m ON m.entity_id = n.entity_id AND m.account_id = n.account_id AND m.entry_id <> n.entry_id AND m.dr_minor = n.dr_minor AND m.cr_minor = n.cr_minor
  JOIN journal_entry j ON j.entity_id = m.entity_id AND j.entry_id = m.entry_id AND j.posting_date BETWEEN $3::date - ${WINDOW_DAYS} AND $3::date + ${WINDOW_DAYS} AND j.reverses_entry_id IS NULL
  WHERE n.entity_id = $1 AND n.entry_id = $2 LIMIT 1`;

/** said where the database cannot yet keep which side a line has taken (before b988): the question comes again for another equal line, and "another payment" still posts it */
const UNKEPT_WORDS = ' An update of this server is due: until then it cannot remember which side of a move is taken, so it may ask again for another line of the same amount.';

const sideWords = (one, names) => 'This money looks like one side of a move already in your books: entry ' + one.entry_no + ' of ' + one.posting_date + ', from ' + names[one.from] + ' to ' + names[one.to] + '. Nothing was posted. Answer the line as that transfer, or say it is another payment.';

/** the shop's own banks, when some move between two of them is near the event's day; else null */
async function banksNear(handle, entity, event) {
  const chart = await require('./books-store').accounts(handle, entity);
  const banks = chart.filter((one) => !one.is_group && isBankLedger(chart, one));
  if (banks.length < 2) return null;
  const ids = banks.map((one) => one.account_id);
  if (!(await handle.query(NEAR_SQL, [entity, ids, event.date])).rows.length) return null;
  return { banks, ids };
}
/** the unclaimed sides among the standing moves that these lines would repeat, less the ones answered */
async function freeSides(handle, entity, event, { banks, ids, mine, sql }) {
  const answered = answeredOf(event);
  const code = (id) => (banks.find((one) => String(one.account_id) === String(id)) || {}).code;
  const lone = (await hasSides()) ? [await loneEnds(handle, entity, banks)] : [];
  const wanted = mine.map((line) => {
    const moneyIn = require('./books-money-ops').signMinor(Number(line.dr_minor)) === 1;
    return { account_id: line.account_id, amount: Number(moneyIn ? line.dr_minor : line.cr_minor), moneyIn };
  });
  const values = [entity, wanted.map((one) => one.account_id), ids, wanted.map((one) => one.amount), event.date, wanted.map((one) => one.moneyIn), event.source_ref || null, ...lone];
  const rows = (await handle.query(sql, values)).rows; /* one read for every line of the entry */
  const found = rows.filter((row) => !answered.has(row.entry_id)).map((row) => ({ entry_id: row.entry_id, entry_no: row.entry_no, posting_date: row.posting_date, amount_minor: wanted[row.line_no - 1].amount, currency: event.currency, from: code(row.from_id), to: code(row.to_id), may_be_same: true }));
  return found;
}
/**
 * a bank line answered as ANYTHING ELSE (income, an expense, a receipt, a rule): where that money is the unclaimed side of a move between own accounts already in the books, it is asked, never posted
 * unasked (a written entry is judged inside its own transaction: the refusal undoes it): else the bank holds it twice. Same account, same side, same amount (books' money), within WINDOW_DAYS. "another one" (another_than) posts; "same transfer" is the contra with same_entry.
 */
async function guardOtherAnswer(handle, entity, event, entryId) {
  if (event.type === 'contra' || !bankLineRef(event)) return;
  if (entryId && !(await handle.query(TWIN_SQL, [entity, entryId, event.date])).rows.length) return;
  const near = await banksNear(handle, entity, event);
  if (!near) return;
  const { banks, ids } = near;
  const lines = await linesOf(handle, entity, event, entryId);
  const mine = lines.filter((line) => ids.some((id) => String(id) === String(line.account_id)));
  if (!mine.length) return;
  await require('./xact-lock').lockKeys(handle, entity, mine.map((line) => 'bankrule|' + line.account_id).sort());
  const kept = await hasSides();
  const sql = freeSideSql(kept);
  const found = await freeSides(handle, entity, event, { banks, ids, mine, sql });
  const names = Object.fromEntries(banks.map((one) => [one.code, one.name]));
  if (found.length) throw fault('BANK_TRANSFER_STANDS', sideWords(found[0], names) + (kept ? '' : UNKEPT_WORDS), { existing: found });
}

/** the lines to judge: those just written (the writer's own transaction: no second composing), else what the event would post (a held line) */
async function linesOf(handle, entity, event, entryId) {
  if (entryId) return (await handle.query('SELECT account_id::text AS account_id, dr_minor, cr_minor FROM journal_line WHERE entity_id = $1 AND entry_id = $2', [entity, entryId])).rows;
  const composed = await require('./books').previewEntry(handle, entity, event, { ignoreLock: true });
  return composed && composed.ok && !composed.duplicate ? composed.lines : [];
}

/** "another payment", on a bank line that is not a move: the ids already answered, else nothing */
const anotherOf = (body) => (/^bank:/.test(String(body.client_ref || '')) && isIdList(body.another_than) ? { another_than: body.another_than } : undefined);

/** which side a claim on this entry is, for the account named (a code): { account_id, transfer } | null when the entry is no move between that account and another bank */
async function sideFor(handle, entity, entryId, accountKey) {
  if (!accountKey || !(await hasSides())) return null;
  const chart = await require('./books-store').accounts(handle, entity);
  const account = accountOf(chart, accountKey);
  if (!account) return null;
  const lines = (await handle.query('SELECT account_id::text AS account_id FROM journal_line WHERE entity_id = $1 AND entry_id = $2', [entity, entryId])).rows;
  const banks = lines.map((line) => chart.find((one) => String(one.account_id) === line.account_id)).filter((one) => one && isBankLedger(chart, one));
  const mine = banks.some((one) => one.account_id === account.account_id);
  return mine ? { account_id: account.account_id, transfer: banks.length === 2 } : null; /* a move with a bank's fee has a third line and is still a move */
}

/** a replay of a line that was claimed for one account, sent again with another → true */
async function otherAccount(handle, entity, event) {
  const stated = (event.ask || {}).line_account;
  if (!stated || !(await hasSides())) return false;
  const kept = (await handle.query('SELECT a.code FROM books_bank_line b JOIN ledger_account a ON a.entity_id = b.entity_id AND a.account_id = b.account_id WHERE b.entity_id = $1 AND b.bank_line = $2', [entity, bankLineRef(event)])).rows[0];
  return !!kept && String(kept.code) !== stated;
}

/** the line already has an entry that is not the one named: the books' one refusal of a taken line */
async function refuseElsewhere(handle, entity, line, entryId) {
  const posted = await require('./bank-source-ref').liveEntryOfBankLine(handle, entity, line, {});
  if (posted && posted.entry_id !== entryId) throw require('./books-event-guard').lineTaken(posted);
}

/** inside takeSame's transaction: the named move must still be one this line may be, and its side for this account must be free */
async function claimSame(handle, entity, event, choice) {
  const line = bankLineRef(event);
  await require('./books-store').lockSourceRef(handle, entity, null, line);
  await refuseElsewhere(handle, entity, line, choice.same_entry);
  const ends = await endsOf(handle, entity, event);
  if (!ends.banks) throw stands([]);
  const side = sideOf(ends, choice.line_account);
  await lockEnds(handle, entity, ends);
  const found = await standing(handle, entity, event, ends, side);
  const same = found.find((one) => one.entry_id === choice.same_entry);
  const claims = require('./bank-line-claim');
  const already = await claims.holds(handle, entity, line, choice.same_entry);
  if (!already && !(same && same.may_be_same)) throw stands(found);
  const held = await claims.accept(handle, entity, line, [{ entry_id: choice.same_entry }], side && { account_id: side.account_id, transfer: true });
  if (held) throw held.entry_id ? require('./books-event-guard').lineTaken(held) : stands(found);
  return (await handle.query('SELECT entry_no, posting_date::text AS posting_date FROM journal_entry WHERE entity_id = $1 AND entry_id = $2', [entity, choice.same_entry])).rows[0];
}

/** "Same transfer": the line claims the standing entry and NOTHING is posted (a locked or signed month is untouched) → the door's answer, a duplicate of that entry */
async function takeSame(entity, ...builts) {
  const built = builts[0], ask = built.ev.ask;
  const entry = await require('../db').withEntity(entity, async (handle) => {
    let taken;
    for (const one of builts) taken = await claimSame(handle, entity, one.ev, one.ev.ask); /* two lines of one move: one transaction, both or neither */
    return taken;
  });
  return { kind: built.kind, ok: true, duplicate: true, entry_id: ask.same_entry, entry_no: entry.entry_no, posting_date: entry.posting_date };
}

/** whole days from one statement day to another */
const daysFrom = (first, second) => Math.round((Date.parse(second + 'T00:00:00Z') - Date.parse(first + 'T00:00:00Z')) / 86400000);

/**
 * the other side, found: money that left one own account and arrived in another. Each line is { ref, date 'YYYY-MM-DD', amount_minor, currency }.
 * The same amount in the same money, arriving on the day it left or up to WINDOW_DAYS after. Each line pairs once, in statement order; nothing is posted: a person is shown the pair.
 * → { pairs: [{ out, in, days }], left_only: [lines], arrived_only: [lines] }
 */
function pairsOf(leftLines, arrivedLines) {
  const taken = new Set();
  const pairs = [], leftOnly = [];
  leftLines.forEach((out) => {
    const found = arrivedLines.find((line) => !taken.has(line) && line.currency === out.currency && line.amount_minor === out.amount_minor && daysFrom(out.date, line.date) >= 0 && daysFrom(out.date, line.date) <= WINDOW_DAYS);
    if (!found) return leftOnly.push(out);
    taken.add(found);
    return pairs.push({ out, in: found, days: daysFrom(out.date, found.date) });
  });
  return { pairs, left_only: leftOnly, arrived_only: arrivedLines.filter((line) => !taken.has(line)) };
}

module.exports = { claimSame, askOf, anotherOf, guard, guardOtherAnswer, takeSame, sideFor, otherAccount, pairsOf, WINDOW_DAYS, KEYS };
