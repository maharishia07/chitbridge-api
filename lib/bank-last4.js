/* lib/bank-last4.js — the last four digits of a bank account's number, kept by the server (b985). The page finds which account a statement file is for by them.
 * OWNS      readLast4(db, e) → Map account_id → digits (read only here and by the bank record's list: never by the chart readers) · setLast4 (the one write)
 * CALLED BY lib/bank-statement-file.list (GET /bank/statement-files) · routes/books-bank-last4.js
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
    if (before === asked.last4 || (before && asked.onlyIfEmpty)) return { account_id: asked.account_id, last4: before, saved: false };
    await db.query('UPDATE ledger_account SET bank_last4 = $3 WHERE entity_id = $1 AND account_id = $2', [e, asked.account_id, asked.last4]);
    await Store.logChange(db, e, { by: asked.by, table_name: 'ledger_account', row_id: asked.account_id, field: 'bank_last4', old: before, new: asked.last4 });
    return { account_id: asked.account_id, last4: asked.last4, saved: true };
  });
}

module.exports = { readLast4, setLast4 };
