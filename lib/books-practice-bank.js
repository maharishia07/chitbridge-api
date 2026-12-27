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
 * books-todo-bank-lines.openOf. The one new figure here is "bank minus books": the closing read from the kept file less the books on the file's last day, signed, both as the sign-off compares them
 * (money in the account positive, overdrawn or owed negative). It is NOT the signed difference_minor (what a sign-off leaves unexplained).
 */
const store = require('./books-store');
const closing = require('./books-closing');
const Ops = require('./books-money-ops');
const files = require('./bank-statement-file');
const bankLines = require('./books-todo-bank-lines');

const MONTHS_SHOWN = 6;
const DAY_MS = 86400000;

/** the statement of ONE client ($1 the client, $2 first day of the months shown, $3 their last day); `has` = which optional columns are there */
function statementSql(has) {
  const bankAccount = store.inRolesSql('la', '$1::uuid', ['bank']);
  return `SELECT $1::uuid AS entity_id, ${store.currencyOfSql('$1::uuid')} AS currency, (${store.currencyCountSql('$1::uuid')}) AS currencies,
    (SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.code), '[]'::jsonb) FROM (
      SELECT la.account_id, la.code, la.name, n.label, n.period_to::text AS statement_to, n.closing_minor::text AS closing_minor, n.currency AS statement_currency,
        CASE WHEN n.period_to IS NULL THEN NULL ELSE (${closing.closingSql('$1::uuid', 'la.account_id', 'n.period_to')})::text END AS books_minor,
        (SELECT jsonb_agg(jsonb_build_array(f.period_from::text, f.period_to::text)) FROM bank_statement_file f WHERE f.entity_id = $1::uuid AND f.account_id = la.account_id AND f.period_to >= $2::date AND f.period_from <= $3::date) AS spans,
        ${files.startsColumns('$1::uuid', 'la')}
      FROM ledger_account la
      LEFT JOIN LATERAL (SELECT f.label, f.period_to, ${has.closing ? 'f.closing_minor' : 'NULL::bigint AS closing_minor'}, f.currency FROM bank_statement_file f WHERE f.entity_id = $1::uuid AND f.account_id = la.account_id ORDER BY f.period_to DESC, f.seq DESC LIMIT 1) n ON true
      WHERE la.entity_id = $1::uuid AND ((la.is_group IS NOT TRUE AND ${bankAccount}) OR n.period_to IS NOT NULL)) a) AS accounts,
    ${has.counts ? bankLines.countsColumns('$1::uuid') : 'NULL::json AS files, NULL::json AS signed'}`;
}

/** an account's state: what can be said about it, never 0 for "cannot tell" */
function stateOf(account, row) {
  if (!account.statement_to) return 'no_statement';
  if (account.closing_minor == null) return 'no_balance';
  if (Number(row.currencies) > 1 || (row.currency && row.currency !== account.statement_currency)) return 'not_comparable';
  return Number(account.closing_minor) === Number(account.books_minor) ? 'agree' : 'differ';
}

/** the months shown that the account should have a statement for and has none */
function missingMonths(account, starts, months) {
  const spans = account.spans || [];
  return months.filter((month) => {
    const { first, last } = files.monthBounds(month);
    if (starts && last < starts) return false;
    return !spans.some(([from, to]) => from <= last && to >= first);
  });
}

/** one account as the answer carries it, or null when it was never used (no entry, no statement) */
function accountView(account, row, months, today, open) {
  const starts = account.first_day || account.made_on || null;
  if (!starts && !account.statement_to) return null;
  const state = stateOf(account, row);
  const currency = account.statement_currency || row.currency || null;
  const waiting = open.get(String(account.account_id)) || { open_lines: 0, uncounted: 0 };
  const figure = (value) => (value == null ? null : Number(value));
  return {
    account_id: account.account_id,
    code: account.code == null ? null : String(account.code),
    name: account.name || null,
    label: account.label && !files.readsAsPeriod(account.label) ? account.label : null,
    state,
    statement_to: account.statement_to || null,
    days_old: account.statement_to ? Math.round((Date.parse(today) - Date.parse(account.statement_to)) / DAY_MS) : null,
    currency,
    bank_minor: figure(account.closing_minor),
    books_minor: figure(account.books_minor),
    bank_minus_books_minor: state === 'agree' || state === 'differ' ? Ops.diffMinor(Number(account.closing_minor), Number(account.books_minor), currency) : null,
    missing_months: missingMonths(account, starts, months),
    open_lines: waiting.open_lines,
    uncounted_statements: waiting.uncounted
  };
}

/** the differences of several accounts or clients, per currency (never added across): the size of each, without its sign */
function byCurrency(parts) {
  const sums = new Map();
  for (const part of parts) {
    const one = sums.get(part.currency) || { currency: part.currency, difference_minor: 0, accounts_differing: 0 };
    one.difference_minor = Ops.addMinor(one.difference_minor, part.difference_minor, part.currency);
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
  return accounts.some((account) => account.state === 'no_balance' || account.state === 'not_comparable') ? 'no_balance' : 'agree';
}

/** one client's row: its accounts, a square per month, its differences per currency and the one word for it */
function clientView(row, months, today) {
  const open = new Map(bankLines.openOf((row && row.files) || [], (row && row.signed) || []).accounts.map((one) => [String(one.account_id), one]));
  const accounts = ((row && row.accounts) || []).map((account) => accountView(account, row, months, today, open)).filter(Boolean);
  const differing = accounts.filter((account) => account.state === 'differ');
  const missing = accounts.some((account) => account.state === 'no_statement' || account.missing_months.length > 0);
  return {
    state: wordFor(accounts, differing, missing),
    statement_missing: missing,
    months: months.map((month) => ({ month, have: accounts.length > 0 && !accounts.some((account) => account.missing_months.includes(month)) })),
    difference: byCurrency(differing.map((account) => ({ currency: account.currency, difference_minor: Math.abs(account.bank_minus_books_minor), accounts_differing: 1 }))),
    open_lines: accounts.reduce((sum, account) => sum + account.open_lines, 0) /* sum-ok: a count of lines, not money */,
    accounts
  };
}

/** the tiles over every client: a client counts in "differ" and in "statement missing" both when both are true */
function tilesOf(views, notShown) {
  return {
    clients: views.length + notShown,
    agree: views.filter((view) => view.state === 'agree').length,
    differ: views.filter((view) => view.state === 'differ').length,
    statement_missing: views.filter((view) => view.statement_missing).length,
    not_shown: notShown,
    difference: byCurrency([].concat(...views.map((view) => view.difference)))
  };
}

/** which of the columns this statement can use are there on this database */
async function present() {
  const schema = require('./schema');
  if (!(await schema.hasTable('bank_statement_file'))) return null;
  return {
    closing: await schema.hasColumn('bank_statement_file', 'closing_minor'),
    counts: (await schema.hasColumn('bank_statement_file_event', 'open_lines')) && (await schema.hasTable('bank_rec_log'))
  };
}

/**
 * read(grants, today, eachInSlices, ways) → { months, tiles, of(entityId) } for every live grant given; null when the statement files are not there yet.
 * A client whose grant (or this person) shows no costs is refused the bank page itself, so here it is only counted ("not_shown"), never read.
 */
async function read(grants, today, eachInSlices, ways) {
  const has = await present();
  if (!has) return null;
  const months = files.monthsUpTo(new Date(Date.parse(today.slice(0, 7) + '-01') - DAY_MS).toISOString().slice(0, 7), MONTHS_SHOWN);
  const span = [files.monthBounds(months[0]).first, files.monthBounds(months[months.length - 1]).last];
  const allowed = grants.filter((grant) => require('./practice-rollup').costsFor(grant));
  const ids = allowed.map((grant) => grant.grantor_entity);
  const found = ids.length ? await eachInSlices(ids, statementSql(has), (id) => [id].concat(span), ways) : { rows: [] };
  const views = new Map(found.rows.map((row) => [String(row.entity_id), clientView(row, months, today)]));
  return {
    months,
    tiles: tilesOf([...views.values()], grants.length - allowed.length),
    of: (entityId) => views.get(String(entityId)) || { state: 'not_shown' }
  };
}

module.exports = { read, clientView, tilesOf, statementSql, MONTHS_SHOWN };
