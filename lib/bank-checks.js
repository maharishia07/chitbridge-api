/**
 * MODULE     bank-checks — Bank settings: what does not add up between the kept accounts, the books and the statements
 * ID         BNK-SET-CHECKS
 * CARD       16-finance/bank-reconciliation-and-bank-rail
 * OWNS       checksOf (pure: facts in, sentences out) · read (the facts, two reads and the Bank page's own sign-off reader)
 * CALLED BY  lib/bank-accounts.list
 * FLOW       kept accounts ──▶ read (statement days, last entry, the sign-off status) ──▶ checksOf ──▶ a list, empty when all is well
 * A sentence carries names and days, never a number. A statement of another account is refused when it is added (lib/bank-account-held), so it is not looked for again here.
 */
'use strict';

/* no statement for longer than this many days is said, for an account that has had one */
const QUIET_DAYS = 31;
const DAY_MS = 86400000;
const daysBetween = (from, to) => Math.floor((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** accounts that share `key` → one sentence for each account after the first */
function twins(accounts, key, code, words) {
  const first = new Map(), found = [];
  for (const one of accounts) {
    const value = one[key];
    if (!value) continue;
    if (first.has(value)) found.push({ ref: one.ref, code, words: words(first.get(value), one) });
    else first.set(value, one);
  }
  return found;
}

/** what is wrong with ONE account on its own → [[code, sentence]] */
function alone(one, facts) {
  const found = [];
  const say = (code, words) => found.push({ ref: one.ref, code, words });
  if (one.retired_on) {
    if (one.last_entry && one.last_entry > one.retired_on) say('RETIRED_USED', `${one.name} is retired but has an entry dated ${one.last_entry}, after it was retired on ${one.retired_on}.`);
    return found;
  }
  if (facts.books && !one.ledger_id) say('NO_LEDGER', `${one.name} has no account in the books.`);
  if (one.ledger_id && one.currency && facts.currency && one.currency !== facts.currency) say('CURRENCY', `${one.name} is kept in ${one.currency}; your books are in ${facts.currency}.`);
  if (one.signoff === 'not_reconciled') say('NOT_AGREED', `${one.name}: the books do not agree with the last signed statement. Open it under Bank.`);
  if (one.last_file_to && daysBetween(one.last_file_to, facts.today) > QUIET_DAYS) say('QUIET', `${one.name}: the last statement added ends ${one.last_file_to}. Add the newer one.`);
  return found;
}

/** facts: { accounts: [{ ref, name, number, ledger_id, currency, retired_on, last_file_to, last_entry, signoff }], books, currency, today } → [{ ref, code, words }] */
function checksOf(facts) {
  const inUse = facts.accounts.filter((one) => !one.retired_on);
  return twins(inUse, 'number', 'TWICE', (a, b) => `${a.name} and ${b.name} have the same number.`)
    .concat(twins(inUse, 'ledger_id', 'LEDGER_TWICE', (a, b) => `${a.name} and ${b.name} are one and the same account in the books.`))
    .concat(...facts.accounts.map((one) => alone(one, facts)));
}

/** the latest day per ledger of one query → Map(ledger id → 'YYYY-MM-DD') */
async function latestDays(db, sql, entity, ids) {
  const found = await db.query(sql, [entity, ids]);
  return new Map(found.rows.map((row) => [String(row.account_id), row.day]));
}
const ENTRY_DAYS = `SELECT l.account_id, MAX(en.posting_date)::text AS day FROM journal_line l JOIN journal_entry en ON en.entry_id = l.entry_id AND en.entity_id = l.entity_id
  WHERE l.entity_id = $1 AND l.account_id = ANY($2::uuid[]) GROUP BY l.account_id`;
const FILE_DAYS = 'SELECT account_id, MAX(period_to)::text AS day FROM bank_statement_file WHERE entity_id = $1 AND account_id = ANY($2::uuid[]) GROUP BY account_id';

/** the accounts of a shop that keeps Accounts, each with what the books and the statements say of it → checksOf. `numbers` holds each account's whole number by ref: compared here, never answered */
async function read(db, entity, kept, accounts, numbers) {
  const books = !!kept;
  const ids = books ? accounts.map((one) => one.ledger_id).filter(Boolean) : [];
  const has = await require('./schema').hasTable('bank_statement_file');
  const entries = ids.length ? await latestDays(db, ENTRY_DAYS, entity, ids) : new Map();
  const files = ids.length && has ? await latestDays(db, FILE_DAYS, entity, ids) : new Map();
  const signed = ids.length ? (await require('./bank-rec-log').unexplained(db, entity)).accounts : [];
  const status = new Map(signed.map((line) => [String(line.account_id), line.status]));
  return checksOf({
    books,
    currency: kept && kept.BooksLib.packOf(kept.setting).currency,
    today: kept ? require('./shop-clock').today(kept.setting) : null,
    accounts: accounts.map((one) => Object.assign({}, one, {
      number: numbers.get(one.ref),
      last_entry: entries.get(String(one.ledger_id)),
      last_file_to: files.get(String(one.ledger_id)),
      signoff: status.get(String(one.ledger_id))
    }))
  });
}

module.exports = { checksOf, read, QUIET_DAYS };
