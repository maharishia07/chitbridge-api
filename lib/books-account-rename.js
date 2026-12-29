// @stage tested
// @stage-note [BOOKS · LEDGER NAME] only the name of a ledger changes; number, group, role and entries stay; the old name is kept in the change log
'use strict';
/**
 * lib/books-account-rename.js — change a ledger's name, and read the name it had before
 * OWNER     cb-accounting
 * RISK      money (the name is what a person and another system read a ledger by)
 * OWNS      rename · olderNames · marked
 * CALLED BY routes/books-correct.js (POST /accounts/:id/rename) · routes/books.js (GET /accounts) · lib/books.js (ledgerCtx, composeEntry: marked)
 * FLOW      lock ──▶ name read by the one reader of a new ledger's name ──▶ refused when another ledger has it, or the chart's own check would no longer take the chart ──▶ UPDATE name ──▶ change log (old, new)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
const Books = require('./books');
const Store = require('./books-store');
const engines = require('./books-engines');

const same = (one, two) => String(one).trim().toLowerCase() === String(two).trim().toLowerCase();

/** the ledger named by the request: in this shop's chart, not a group */
function ledgerOf(chart, accountId) {
  const ledger = chart.find((item) => String(item.account_id) === String(accountId) && item.active !== false);
  if (!ledger) throw Books.refuse('No such ledger.', 'BOOKS_NOT_FOUND');
  if (ledger.is_group) throw Books.refuse('A group is not renamed here: only a ledger is.');
  return ledger;
}

/** refused when the new name is another ledger's, or when the chart's own check (the one a new ledger passes) would no longer take the chart */
function refuseTaken(pack, chart, ledger, name) {
  const held = chart.find((item) => item.account_id !== ledger.account_id && item.active !== false && same(item.name, name));
  if (held) throw Books.refuse('Ledger ' + held.code + ' already has the name "' + held.name + '". Choose another name. Nothing was changed.');
  const after = chart.map((item) => (item.account_id === ledger.account_id ? Object.assign({}, item, { name }) : item));
  try {
    engines.packWith(pack, after);
  } catch (failure) {
    throw Books.refuse('The chart cannot take that name: ' + String(failure.message).replace(/^Shop ledger #\d+ \([^)]*\): /, '') + ' Nothing was changed.');
  }
}

/** books-unnamed-owed counts some ledgers into what is owed by their NAME: a rename that changes whether this one is counted would move those figures */
function refuseCounted(chart, ledger, name) {
  const Owed = require('./books-unnamed-owed');
  const counted = (rows) => Object.values(Owed.holdingLedgersOf(rows)).some((side) => side.some((row) => row.account_id === ledger.account_id));
  const before = counted(chart);
  if (before === counted(chart.map((row) => (row.account_id === ledger.account_id ? Object.assign({}, row, { name }) : row)))) return;
  throw Books.refuse(before
    ? 'What you owe or are owed counts this ledger because of its name, so a new name would change that figure. Keep the name, or first move its balance to another ledger with a journal. Nothing was changed.'
    : 'With that name this ledger would be counted into what you owe or are owed, so the figure would change. Choose another name. Nothing was changed.');
}

/** rename(handle, entity, { accountId, name, by }) → { ok, changed, account_id, code, name, old_name } */
async function rename(handle, entity, asked) {
  await require('./xact-lock').lockKeys(handle, entity, ['chart-name']);
  const chart = await Store.accounts(handle, entity);
  const ledger = ledgerOf(chart, asked.accountId);
  const { name } = Books.ledgerNameAndSourceCode({ name: asked.name }, chart);
  const answer = { ok: true, changed: name !== ledger.name, account_id: ledger.account_id, code: ledger.code, name, old_name: ledger.name };
  if (!answer.changed) return answer;
  refuseTaken(Books.packOf(await Books.settingOf(handle, entity)), chart, ledger, name);
  refuseCounted(chart, ledger, name);
  await handle.query('UPDATE ledger_account SET name = $3 WHERE entity_id = $1 AND account_id = $2', [entity, ledger.account_id, name]);
  await Store.logChange(handle, entity, { by: asked.by, table_name: 'ledger_account', row_id: ledger.account_id, field: 'name', old: ledger.name, new: name });
  return answer;
}

/** the name each renamed ledger had before its latest change, one read for the whole chart → Map(account_id → { name, at }) */
async function olderNames(handle, entity) {
  return new Map((await Store.ledgerRenames(handle, entity)).map((row) => [String(row.row_id), { name: row.old, at: row.at }]));
}

/** the chart with the renamed ledgers marked, for packWith. The change log is read only when a pack ledger's name differs from the chart's: a shop without a rename reads nothing more */
async function marked(handle, entity, pack, chart) {
  const packNames = new Map([].concat(pack.ledgers || [], pack.expense_classes || [], pack.income_classes || []).map((item) => [String(item.code), item.name]));
  if (!chart.some((row) => !row.is_group && packNames.has(String(row.code)) && packNames.get(String(row.code)) !== row.name)) return chart;
  const renamed = await olderNames(handle, entity);
  return chart.map((row) => (renamed.has(String(row.account_id)) ? Object.assign({}, row, { renamed: true }) : row));
}

module.exports = { rename, olderNames, marked };
