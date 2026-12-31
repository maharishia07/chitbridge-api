'use strict';
/**
 * lib/books-practice-bank.js — ACC-675: for the firm's client list, each client's bank against its books: the statements kept (last six whole months), the bank's closing on the newest one, the books on that day, and the difference.
 * OWNER     cb-finance
 * RISK      money
 * OWNS      read(grants, today, eachInSlices, ways) → { months, tiles, of(client) } · clientView · tilesOf
 * CALLED BY lib/books-practice.js practice(), only when the request asks (bank_books=1): the same list, one more statement per client, no second list and no second address.
 * FLOW      live grants that show costs ──▶ one statement per client under its own walls (db.query.asEach) ──▶ accounts with their newest kept statement ──▶ clientView ──▶ tiles
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 *
 * ⚠️ NO SECOND BALANCE: the books figure is books-closing.closingSql (closingAsAt in set form), the start of an account's history is bank-statement-file.startsColumns, the lines still to answer are
 * books-todo-bank-lines.openOf. The one new figure here is "bank minus books": the closing read from the kept file (none in it: the one signed off for that day) less the books on the file's last day, signed, both as the sign-off compares them
 * (money in the account positive, overdrawn or owed negative). It is NOT the signed difference_minor (what a sign-off leaves unexplained).
 */
const store = require('./books-store');
const closing = require('./books-closing');
const { countingOf } = require('./bank-statement-closing');
const moneyOps = require('./books-money-ops');
const files = require('./bank-statement-file');
const bankLines = require('./books-todo-bank-lines');
const { SHOWN_ONLY_ROLES } = require('./cash-roles');

const MONTHS_SHOWN = 6;
const DAY_MS = 86400000;

/** the statement of ONE client ($1 the client, $2 first day of the months shown, $3 their last day, $4 today); `columns` = which optional columns are there */
function statementSql(columns) {
  const bankAccount = files.bankLedgerSql('la', '$1::uuid'); /* shown: cash-roles.isBankLedger */
  const askedFor = files.statementAskedSql('la', '$1::uuid', columns.log); /* asked: cash-roles.isAskedForStatement */
  const shownToo = store.inRolesSql('la', '$1::uuid', SHOWN_ONLY_ROLES);
  const log = require('./bank-rec-log');
  const signedClosing = columns.log ? require('./bank-rec-reopen').signedClosingSql('$1::uuid', 'la.account_id', 'f.period_to', 'f.currency') : null;
  const ownClosing = columns.closing ? 'f.closing_minor' : 'NULL::bigint';
  const closingOf = signedClosing ? `COALESCE(${ownClosing}, ${signedClosing})` : ownClosing; /* the file's own closing; none in the file = the one signed for that day */
  const sameDay = `(SELECT jsonb_agg(jsonb_build_object('period_from', f.period_from::text, 'seq', f.seq, 'closing_minor', ${ownClosing}, 'signed_minor', ${signedClosing || 'NULL::bigint'})) FROM bank_statement_file f WHERE f.entity_id = $1::uuid AND f.account_id = la.account_id AND f.period_to = n.period_to)`; /* every statement of the day; WHOSE closing counts is lib/bank-statement-closing's to say */
  return `SELECT $1::uuid AS entity_id, ${store.currencyOfSql('$1::uuid')} AS currency, (${store.currencyCountSql('$1::uuid')}) AS currencies,
    (SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.code), '[]'::jsonb) FROM (
      SELECT la.account_id, la.code, la.name, la.active, ${askedFor} AS asked, ${bankAccount} AS ledger, m.label, COALESCE(n.period_to, m.period_to)::text AS statement_to, m.period_to::text AS newest_to, n.closing_minor::text AS closing_minor, ${sameDay} AS ends, COALESCE(n.currency, m.currency) AS statement_currency,
        (${closing.closingSql('$1::uuid', 'la.account_id', 'COALESCE(n.period_to, $4::date)')})::text AS books_minor,
        (SELECT jsonb_agg(jsonb_build_array(f.period_from::text, f.period_to::text)) FROM bank_statement_file f WHERE f.entity_id = $1::uuid AND f.account_id = la.account_id AND f.period_to >= $2::date AND f.period_from <= $3::date) AS spans,
        ${files.startsColumns('$1::uuid', 'la')}
      FROM ledger_account la
      LEFT JOIN LATERAL (SELECT f.label, f.period_to, f.currency FROM bank_statement_file f WHERE f.entity_id = $1::uuid AND f.account_id = la.account_id ORDER BY f.period_to DESC, f.seq DESC LIMIT 1) m ON true
      LEFT JOIN LATERAL (SELECT f.period_to, ${closingOf} AS closing_minor, f.currency FROM bank_statement_file f
        WHERE f.entity_id = $1::uuid AND f.account_id = la.account_id${columns.closing ? ` AND (f.closing_minor IS NOT NULL${signedClosing ? ` OR ${signedClosing} IS NOT NULL` : ''})` : ''} ORDER BY f.period_to DESC, f.closing_minor IS NULL, f.period_from DESC, f.seq DESC LIMIT 1) n ON ${columns.closing ? 'true' : 'false'}
      WHERE la.entity_id = $1::uuid AND ((la.is_group IS NOT TRUE AND (${bankAccount} OR ${shownToo})) OR m.period_to IS NOT NULL)) a) AS accounts,
    ${columns.log ? '(SELECT json_agg(z) FROM (' + log.LATEST_SQL('$1::uuid', null, columns.evidence) + ') z)' : 'NULL::json'} AS latest,
    ${columns.counts ? bankLines.countsColumns('$1::uuid') : 'NULL::json AS files, NULL::json AS signed'}`;
}

/** an account's state: what can be said about it, never 0 for "cannot tell" */
function stateOf(account, row) {
  if (!account.statement_to) return 'no_statement';
  if (account.closing_minor == null) return 'no_balance';
  if (Number(row.currencies) > 1 || (row.currency && row.currency !== account.statement_currency)) return 'not_comparable';
  return Number(account.closing_minor) === Number(account.books_minor) ? 'agree' : 'differ';
}

/** the months shown that ended before the account's books began: no statement is due for them */
function monthsNotDue(starts, months) {
  return months.filter((month) => !!starts && files.monthBounds(month).last < starts);
}

/** the months shown that the account should have a statement for and has none (bank-statement-file.monthState) */
function missingMonths(account, starts, months, { today, signedTo, signedSpans }) {
  const facts = { starts, active: account.active, spans: account.spans, signed_to: signedTo, signed_spans: signedSpans };
  return months.filter((month) => files.monthState(facts, month, today).missing);
}

/** how the account is called: its code, its name and the label typed for its statements (never a period-shaped one) */
function nameOf(account) {
  const label = account.label && !files.readsAsPeriod(account.label) ? account.label : null;
  return { account_id: account.account_id, code: account.code == null ? null : String(account.code), name: account.name || null, label };
}

/** the newest statement kept: the day it runs to and how old that is */
function statementOf(account, today) {
  const upTo = account.statement_to || null;
  const newer = upTo && account.closing_minor != null && account.newest_to > upTo ? account.newest_to : null; /* a later statement that carries no balance */
  return { statement_to: upTo, days_old: upTo ? Math.round((Date.parse(today) - Date.parse(upTo)) / DAY_MS) : null, newer_without_balance: newer };
}

/** the two balances and, when they can be compared, the bank less the books */
function figuresOf(account, state, currency) {
  const figure = (value) => (value == null ? null : Number(value));
  const compared = state === 'agree' || state === 'differ';
  return { currency, bank_minor: figure(account.closing_minor), books_minor: figure(account.books_minor), bank_minus_books_minor: compared ? moneyOps.diffMinor(Number(account.closing_minor), Number(account.books_minor), currency) : null };
}

/** an account nothing is asked of: an overdraft (cash-roles.SHOWN_ONLY_ROLES) or another ledger holding a file, listed where it has a balance or a file; a card or UPI ledger with no statement yet */
const isShownOnly = (account) => account.asked === false;

/** nothing to show: never used; or only shown, with no balance and no file (a bank ledger not asked, card or UPI, stays listed as before) */
function nothingToShow(account, starts) {
  if (!starts && !account.statement_to) return true;
  return isShownOnly(account) && account.ledger !== true && !account.statement_to && moneyOps.isZeroMinor(account.books_minor, { blank: 'zero' }); /* a ledger with no entry reads blank here: that is nil */
}

/** the account with the closing that counts for its statement day, and what to say when another closing stands on that day */
function countedOf(account) {
  if (!account.ends) return { account, sameDay: null };
  const { closing_minor, statements } = countingOf(account.ends);
  return { account: { ...account, closing_minor }, sameDay: statements ? { day: account.statement_to, statements } : null };
}

/** one account as the answer carries it, or null when there is nothing to show */
function accountView(raw, row, months, today, { open, signed, spans }) {
  const { account, sameDay } = countedOf(raw);
  const starts = files.inUseFrom(account); /* an account that holds only its opening balance is in use from that day */
  const signedTo = signed.get(String(account.account_id)) || null;
  if (nothingToShow(account, starts)) return null;
  const shown = isShownOnly(account);
  const state = stateOf(account, row);
  const waiting = (!shown && open.get(String(account.account_id))) || { open_lines: 0, uncounted: 0 };
  return {
    ...nameOf(account),
    ...statementOf(account, today),
    ...figuresOf(account, state, account.statement_currency || row.currency || null),
    state,
    same_day: sameDay,
    missing_months: shown ? [] : missingMonths(account, starts, months, { today, signedTo, signedSpans: spans.get(String(account.account_id)) }),
    signed_to: signedTo,
    not_due_months: monthsNotDue(starts, months),
    open_lines: waiting.open_lines,
    uncounted_statements: waiting.uncounted
  };
}

/** the differences of several accounts or clients, per currency (never added across): the size of each, without its sign */
function byCurrency(parts) {
  const sums = new Map();
  for (const part of parts) {
    const one = sums.get(part.currency) || { currency: part.currency, difference_minor: 0, accounts_differing: 0 };
    one.difference_minor = moneyOps.addMinor(one.difference_minor, part.difference_minor, part.currency);
    one.accounts_differing += part.accounts_differing;
    sums.set(part.currency, one);
  }
  return [...sums.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

/** the one word for a client: differ, then statement missing, then no balance, then agree */
function wordFor(accounts, differing, missing) {
  if (!accounts.length) return 'no_bank';
  if (differing.length) return 'differ';
  if (missing) return 'statement_missing';
  return accounts.some((account) => account.state !== 'agree') ? 'no_balance' : 'agree'; /* a signed month with no kept file has no balance to compare */
}

/** a month's square: true = every account due has a statement, false = one is missing (or there is no account), null = no statement was due */
function squareOf(accounts, month) {
  if (!accounts.length) return false;
  if (accounts.every((account) => account.not_due_months.includes(month))) return null;
  return !accounts.some((account) => account.missing_months.includes(month));
}

/** the client's sign-offs by account: `signed` = the day the unbroken run reaches, `spans` = the live sign-offs' own periods */
function signOffsOf(row) {
  const { evidenceFields } = require('./bank-rec-log');
  const signed = new Map(((row && row.latest) || []).map((one) => [String(one.account_id), evidenceFields(one).signed_to]));
  const spans = new Map();
  for (const one of (row && row.signed) || []) spans.set(String(one.account_id), (spans.get(String(one.account_id)) || []).concat(one));
  return { signed, spans };
}

/** one client's row: its accounts, a square per month, its differences per currency and the one word for it. The word, the months and the lines come from the accounts asked (the Bank page's) */
function clientView(row, months, today) {
  const rows = (row && row.accounts) || [];
  const onlyShown = new Set(rows.filter(isShownOnly).map((account) => String(account.account_id)));
  const lines = bankLines.openOf(((row && row.files) || []).filter((file) => !onlyShown.has(String(file.account_id))), (row && row.signed) || []);
  const open = new Map(lines.accounts.map((one) => [String(one.account_id), one]));
  const { signed, spans } = signOffsOf(row);
  const accounts = rows.map((account) => accountView(account, row, months, today, { open, signed, spans })).filter(Boolean);
  const asked = accounts.filter((account) => !onlyShown.has(String(account.account_id)));
  return { ...judged(accounts, dueOf(asked, rows, spans), spans), months: months.map((month) => ({ month, have: squareOf(asked, month) })), open_lines: lines.open, accounts };
}

/** the asked accounts something can be asked of. Left out: one never in use (no entry, no opening, no statement, no sign-off) with no month due from the day it is in use from (bank-statement-file.monthState, as Period end asks) */
function dueOf(asked, rows, spans) {
  const used = new Set(rows.filter((raw) => raw.first_day || raw.opening_day || raw.statement_to).map((raw) => String(raw.account_id)));
  return asked.filter((account) => used.has(String(account.account_id)) || account.missing_months.length > 0 || !!account.signed_to || spans.has(String(account.account_id)));
}

/** the client's word, whether a statement is missing and its differences. With no account asked, the shown ones that hold a file speak; with none, "no statement" */
function judged(accounts, asked, spans) {
  const counted = asked.length ? asked : accounts.filter((account) => account.statement_to);
  const differing = counted.filter((account) => account.state === 'differ');
  const missing = asked.some((account) => account.missing_months.length > 0 || (account.state === 'no_statement' && !account.signed_to && !spans.has(String(account.account_id))));
  const bare = accounts.length ? 'no_statement' : 'no_bank';
  return {
    state: counted.length ? wordFor(counted, differing, missing) : bare,
    statement_missing: missing,
    difference: byCurrency(differing.map((account) => ({ currency: account.currency, difference_minor: Math.abs(account.bank_minus_books_minor), accounts_differing: 1 })))
  };
}

/** the tiles over every client: agree + differ + not_checked + not_shown = clients (each client once); "statement_missing" counts every client short of a statement, a differing one too */
function tilesOf(views, notShown) {
  return {
    clients: views.length + notShown,
    agree: views.filter((view) => view.state === 'agree').length,
    differ: views.filter((view) => view.state === 'differ').length,
    statement_missing: views.filter((view) => view.statement_missing).length,
    not_checked: views.filter((view) => view.state !== 'agree' && view.state !== 'differ').length,
    not_shown: notShown,
    difference: byCurrency([].concat(...views.map((view) => view.difference)))
  };
}

/** which of the columns this statement can use are there on this database */
async function present() {
  const schema = require('./schema');
  if (!(await schema.hasTable('bank_statement_file'))) return null;
  const log = require('./bank-rec-log');
  const signs = await log.ready();
  return {
    log: signs,
    evidence: signs && (await log.evidenceReady()),
    closing: await schema.hasColumn('bank_statement_file', 'closing_minor'),
    counts: (await schema.hasColumn('bank_statement_file_event', 'open_lines')) && (await schema.hasTable('bank_rec_log'))
  };
}

/**
 * read(grants, today, eachInSlices, ways) → { months, tiles, of(entityId) } for every live grant given; null when the statement files are not there yet.
 * A client whose grant (or this person) shows no costs is refused the bank page itself, so here it is only counted ("not_shown"), never read.
 */
async function read(grants, today, eachInSlices, ways) {
  const columns = await present();
  if (!columns) return null;
  const months = files.monthsUpTo(new Date(Date.parse(today.slice(0, 7) + '-01') - DAY_MS).toISOString().slice(0, 7), MONTHS_SHOWN);
  const span = [files.monthBounds(months[0]).first, files.monthBounds(months[months.length - 1]).last, today]; /* today: the day the books are read to when no statement is kept */
  const allowed = grants.filter((grant) => require('./practice-rollup').costsFor(grant));
  const ids = allowed.map((grant) => grant.grantor_entity);
  const found = ids.length ? await eachInSlices(ids, statementSql(columns), (id) => [id].concat(span), ways) : { rows: [] };
  const views = new Map(found.rows.map((row) => [String(row.entity_id), clientView(row, months, today)]));
  return {
    months,
    tiles: tilesOf([...views.values()], grants.length - allowed.length),
    of: (entityId) => views.get(String(entityId)) || { state: 'not_shown' }
  };
}

/** was the bank asked for (bank_books=1 on the client list's read) */
const asked = (query) => !!query && query.bank_books === '1';

/** the words the stored (cached) list may answer: none when the bank was asked, which is read over every live client */
const storedWords = (query) => (asked(query) ? undefined : query);

/** addTo(query, live, today, clients, eachInSlices, ways) → {} or { bank_books }: puts each page client's bank facts on its row and hands back the tiles over every live client */
async function addTo(query, live, today, clients, eachInSlices, ways) {
  const bank = asked(query) ? await read(live.kept, today, eachInSlices, ways) : null;
  if (!bank) return {};
  for (const client of clients) client.bank_books = bank.of(client.entity_id);
  return { bank_books: { as_at: today, months: bank.months, tiles: bank.tiles } };
}

module.exports = { asked, storedWords, addTo, read, clientView, tilesOf, statementSql, MONTHS_SHOWN };
