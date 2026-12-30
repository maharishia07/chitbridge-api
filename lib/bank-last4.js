/* lib/bank-last4.js — the last four digits of a bank account's number, kept by the server (b985). The page finds which account a statement file is for by them.
 * OWNS      readLast4(db, e) → Map account_id → digits (read only here and by the bank record's list: never by the chart readers) · liveDigits(db, e) (the live bank ledgers' digits, each saying
 *           whether the owner's side wrote them) · setLast4 (the one write)
 * CALLED BY lib/bank-statement-file.list (GET /bank/statement-files) · routes/books-bank-last4.js · lib/bank-account-held.js (the statements door's check)
 * FLOW      four digits and nothing else ──▶ the account must be a bank ledger (lib/cash-roles.isBankLedger) ──▶ ledger_account.bank_last4 ──▶ books_change_log (old, new)
 * ⭐ NEVER THE WHOLE NUMBER: a longer value is refused in words, not cut. A value sent from a device fills an empty one only; a kept value is changed by a person, never by a file.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * OWNER     cb-accounting
 * RISK      personal-data
 */
'use strict';
const Store = require('./books-store');
const { isBankLedger } = require('./cash-roles');

const FOUR = /^[0-9]{4}$/;
const refuse = (message, code, status) => Object.assign(new Error(message), { code, status });
/** the database update has been run */
const ready = () => require('./schema').hasColumn('ledger_account', 'bank_last4');

/** account_id → last four, for the accounts that have one; empty before the database update */
async function readLast4(db, e) {
  if (!(await ready())) return new Map();
  const found = await db.query('SELECT account_id, bank_last4 FROM ledger_account WHERE entity_id = $1 AND bank_last4 IS NOT NULL', [e]);
  return new Map(found.rows.map((row) => [row.account_id, row.bank_last4]));
}

const WRITTEN_SQL = `SELECT DISTINCT ON (row_id) row_id, new, grant_id FROM books_change_log WHERE entity_id = $1 AND table_name = 'ledger_account' AND field = 'bank_last4' ORDER BY row_id, at DESC, id DESC`;
/** the change log names the grant a row was written under (b866) */
const whoIsKept = () => require('./schema').hasColumn('books_change_log', 'grant_id');
/** the accounts whose kept digits the owner or the shop's own staff wrote: the newest log row of the account says that very value and names no grant. No row, or no grant_id column: not one of them */
async function ownWritten(db, e, digits) {
  if (!(await whoIsKept())) return new Set();
  const found = await db.query(WRITTEN_SQL, [e]);
  return new Set(found.rows.filter((row) => !row.grant_id && row.new === digits.get(row.row_id)).map((row) => row.row_id));
}

/** the digits of the live bank ledgers → [{ account_id, name, last4, own }] */
async function liveDigits(db, e) {
  const digits = await module.exports.readLast4(db, e);
  if (!digits.size) return [];
  const chart = await Store.accounts(db, e), own = await ownWritten(db, e, digits);
  return chart
    .filter((account) => account.active !== false && digits.has(account.account_id) && isBankLedger(chart, account))
    .map((account) => ({ account_id: account.account_id, name: account.name, last4: digits.get(account.account_id), own: own.has(account.account_id) }));
}

/** the same digits written again by hand on the owner's side, over ones that side had not written (a firm's): one log row, old = new, which confirms them */
async function confirm(db, e, asked) {
  if (asked.onlyIfEmpty || require('./reqctx').actingGrantId() || !(await whoIsKept())) return; /* a log that cannot say who wrote confirms nothing */
  if ((await ownWritten(db, e, new Map([[asked.account_id, asked.last4]]))).has(asked.account_id)) return;
  await Store.logChange(db, e, { by: asked.by, table_name: 'ledger_account', row_id: asked.account_id, field: 'bank_last4', old: asked.last4, new: asked.last4 });
}

/** the account, when it is a bank ledger of this shop; null when the shop has no such account */
async function bankAccount(db, e, accountId) {
  const chart = await Store.accounts(db, e);
  const account = chart.find((item) => item.account_id === accountId);
  if (!account) return null;
  if (!isBankLedger(chart, account)) throw refuse(account.name + ' is not a bank account, so it has no account number to keep.', 'NOT_A_BANK_ACCOUNT', 409);
  return account;
}

/** keep the digits → { account_id, last4 (the one now kept), saved }, or null when the shop has no such account; asked { account_id, last4, onlyIfEmpty, by } */
async function setLast4(withEntity, e, asked) {
  if (typeof asked.last4 !== 'string' || !FOUR.test(asked.last4)) throw refuse('Give the last four digits of the account number: four digits, never the whole number.', 'LAST4_INVALID', 400);
  if (!(await ready())) throw refuse('The database update that keeps the last four digits has not been run yet. Nothing was saved.', 'BANK_LAST4_NOT_READY', 503);
  return withEntity(e, async (db) => {
    if (!(await bankAccount(db, e, asked.account_id))) return null;
    const before = (await db.query('SELECT bank_last4 FROM ledger_account WHERE entity_id = $1 AND account_id = $2 FOR UPDATE', [e, asked.account_id])).rows[0].bank_last4;
    if (before === asked.last4) await confirm(db, e, asked);
    if (before === asked.last4 || (before && asked.onlyIfEmpty)) return { account_id: asked.account_id, last4: before, saved: false };
    await db.query('UPDATE ledger_account SET bank_last4 = $3 WHERE entity_id = $1 AND account_id = $2', [e, asked.account_id, asked.last4]);
    await Store.logChange(db, e, { by: asked.by, table_name: 'ledger_account', row_id: asked.account_id, field: 'bank_last4', old: before, new: asked.last4 });
    return { account_id: asked.account_id, last4: asked.last4, saved: true };
  });
}

module.exports = { readLast4, liveDigits, setLast4 };
