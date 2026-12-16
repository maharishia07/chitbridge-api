'use strict';
/**
 * OWNS      the in-memory answer to lib/offrail-itc postedByRole (V-F-07, L1-HC4): by account role, `minor` = the input tax the month's off-rail purchases (ev:expense: entries, unreversed before `to`) posted, and `back` =
 *           what a reversal posted INSIDE the month took away from an ev:expense: entry (or one of the named chits' entries) posted BEFORE it.
 * CALLED BY tests/support/books-memory.cjs (fakeDb.query, one line)
 * FLOW      the SQL text + params ([shop, roles, from, to, chitIds]) + the memory tables T ──▶ { rows: [{ role, minor, back }] } or null when the text is not that query
 */
const ASKED = /^SELECT a\.role, COALESCE\(SUM\(l\.dr_minor - l\.cr_minor\) FILTER/;
const TYPED = /^SELECT x\.entry_id, a\.role, \(a\.role = ANY\(/;
function answer(T, text, params) {
  if (TYPED.test(String(text).trim())) return { rows: [] }; /* IN-new-5 (typedRows, read by typed-period-gate): the in-memory shop holds no typed (no-chit) sales or bank income */
  if (!ASKED.test(String(text).trim())) return null;
  const tables = T || { entries: [], lines: [], accounts: [] };
  const day = (entry) => String(entry.posting_date || '').slice(0, 10);
  const [shop, roles, from, to, chits] = [params[0], params[1] || [], params[2], params[3], params[4] || []];
  const sums = new Map();
  const add = (role, key, amount) => {
    const row = sums.get(role) || { minor: 0, back: 0 };
    row[key] += amount;
    sums.set(role, row);
  };
  const eachLine = (entry, then) => tables.lines.filter((line) => line.entry_id === entry.entry_id).forEach((line) => {
    const role = (tables.accounts.find((account) => account.account_id === line.account_id) || {}).role;
    if (roles.indexOf(role) >= 0) then(role, Number(line.dr_minor || 0), Number(line.cr_minor || 0));
  });
  const named = (original) => /^ev:expense:/.test(String(original.source_ref || '')) || chits.indexOf((/^chit:([0-9a-f-]{36})/.exec(String(original.source_ref || '')) || [])[1]) >= 0;
  tables.entries.filter((entry) => entry.entity_id === shop && day(entry) >= from && day(entry) < to).forEach((entry) => {
    if (!entry.reverses_entry_id) {
      const reversedBefore = tables.entries.some((back) => back.reverses_entry_id === entry.entry_id && day(back) < to);
      if (/^ev:expense:/.test(String(entry.source_ref || '')) && !reversedBefore) eachLine(entry, (role, dr, cr) => add(role, 'minor', dr - cr));
      return;
    }
    const original = tables.entries.find((one) => one.entry_id === entry.reverses_entry_id);
    if (original && day(original) < from && named(original)) eachLine(entry, (role, dr, cr) => add(role, 'back', cr - dr));
  });
  return { rows: [...sums].map(([role, row]) => ({ role, minor: String(row.minor), back: String(row.back) })) };
}
module.exports = { answer };
