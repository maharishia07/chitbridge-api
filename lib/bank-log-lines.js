/**
 * lib/bank-log-lines.js — the bank on one screen: what became of each statement line the books hold, for GET /bank/log?detail=1.
 * OWNER     cb-accounting
 * RISK      money (a read; every figure is carried from the books, none is worked out here)
 * OWNS      detail(handle, entity, account, posted, context) → each row of `posted` plus entry_id · by ('rule' | 'hand') · rule_id · ledgers · proof_waits · suspense_open
 * CALLED BY routes/books.js GET /bank/log
 * FLOW      the log's own posted rows ──▶ their entries' other lines (one read) ──▶ the run record of the rules (bank-rules-rows) ──▶ the tax-invoice flag (books-evidence) ──▶ the open
 *           items of Suspense (books-suspense). What waits for a second person is not here: GET /books-actions answers it to the reader who may see it.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
'use strict';
const WIDEST = '9999-12-31';

/** the lines of these entries that are not the bank account's own → Map(entry_no → { entry_id, ledgers: [{ code, name, dr_minor, cr_minor }] }) */
async function otherSides(handle, entity, accountId, entryNos) {
  const found = await handle.query(
    `SELECT en.entry_no, en.entry_id, a.code, a.name, l.dr_minor, l.cr_minor
       FROM journal_entry en JOIN journal_line l ON l.entity_id = en.entity_id AND l.entry_id = en.entry_id JOIN ledger_account a ON a.account_id = l.account_id
      WHERE en.entity_id = $1 AND en.entry_no = ANY($2::text[]) AND l.account_id <> $3 ORDER BY en.entry_no, a.code`,
    [entity, entryNos, accountId]
  );
  const entries = new Map();
  for (const row of found.rows) {
    const entry = entries.get(row.entry_no) || { entry_id: row.entry_id, ledgers: [] };
    entry.ledgers.push({ code: row.code, name: row.name, dr_minor: Number(row.dr_minor), cr_minor: Number(row.cr_minor) });
    entries.set(row.entry_no, entry);
  }
  return entries;
}

/** the entry_no of every Suspense item still open, whatever its day */
async function openInSuspense(handle, entity, currency) {
  const chart = await require('./books-store').accounts(handle, entity);
  const held = await require('./books-suspense').itemsAsAt(handle, entity, chart, WIDEST, currency);
  return new Set(held.items.filter((item) => !require('./books-money-ops').isZeroMinor(item.open_minor)).map((item) => item.entry_no));
}

/** context = { pack, currency } */
async function detail(handle, entity, account, posted, context) {
  if (!posted.length) return [];
  const entries = await otherSides(handle, entity, account.account_id, posted.map((row) => row.entry_no));
  const ids = [...entries.values()].map((entry) => entry.entry_id);
  const rules = await require('./bank-rules-rows').ruleOfEntries(handle, entity, ids);
  const waiting = new Set((await require('./books-evidence').flaggedAmong(handle, entity, { pack: context.pack, cur: context.currency }, ids)).map(String));
  const open = await openInSuspense(handle, entity, context.currency);
  return posted.map((row) => {
    const entry = entries.get(row.entry_no) || { entry_id: null, ledgers: [] };
    const rule = rules.get(String(entry.entry_id)) || null;
    return Object.assign({}, row, { entry_id: entry.entry_id, by: rule ? 'rule' : 'hand', rule_id: rule, ledgers: entry.ledgers, proof_waits: waiting.has(String(entry.entry_id)), suspense_open: open.has(row.entry_no) });
  });
}

module.exports = { detail };
