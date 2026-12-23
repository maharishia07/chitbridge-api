'use strict';
/**
 * lib/pay-last-run.js — the variance of a pay run against each person's previous posted line (people; payroll build S04 suggestion 3, 23 Dec 2026). A read only.
 * OWNER     cb-people
 * RISK      money, privacy
 * OWNS      read(entity, identity, ids, payDate) → Map of employee id → { pay_date, currency, gross_minor, net_minor } · decorate(lines, previous) → the lines, each worked line with its `last` and `change` · SQL the one statement
 * CALLED BY lib/pay-calc-run.js preview (the preview only: Post works its figures from lib/pay-run-post.js and never reads this) · tests/pay-last-run.test.cjs
 * FLOW      the people worked + the pay date ──▶ ONE statement: each person's newest posted line before the pay date, not reversed ──▶ per worked line: the last figures and the signed difference
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ FAIL CLOSED: no pay_run_line table (b935 not run), no read and no variance; nothing here can answer a 500 for a table that is not there.
 * ⭐ ONE SUBTRACTION, THE BOOKS' OWN: change = this run's figure less the last run's, by lib/books-money-ops diffMinor, in the line's currency; nothing is rounded, no percentage. A last line in ANOTHER currency, or a refused line, carries no `change` (never a cross-currency difference).
 * ⭐ NOT PART OF THE BASIS: the basis Post compares (lib/pay-run-basis.js) is over the worked figures only; `last` and `change` are for the person reading the screen and are never read back by Post.
 * ⭐ THE SAME PEOPLE LINES AS THE YEAR TO DATE (lib/payroll-ytd.js): pay_run_line joined to its entry, a reversed run left out. A person with no earlier line has no `last`: the screen says "first run", it does not show a zero.
 */
const { readBatch } = require('../db');
const MoneyOps = require('./books-money-ops');
const schema = require('./schema');

const SQL = `SELECT DISTINCT ON (l.employee_id) l.employee_id::text AS person, h.posting_date::text AS pay_date, l.currency, l.gross_minor::text AS gross_minor, l.net_minor::text AS net_minor
  FROM pay_run_line l JOIN journal_entry h ON h.entity_id = l.entity_id AND h.entry_id = l.entry_id
 WHERE l.entity_id = $1 AND l.employee_id = ANY($2::uuid[]) AND h.posting_date < $3::date
   AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = l.entity_id AND r.reverses_entry_id = l.entry_id)
 ORDER BY l.employee_id, h.posting_date DESC, h.entry_id DESC`;

/** each person's newest posted line before the pay date → Map(employee id → the line); no ids, no read */
async function read(entity, identity, ids, payDate) {
  const previous = new Map();
  if (!ids.length || !(await schema.hasTable('pay_run_line'))) return previous; /* before b935 there is no earlier line to compare with: the screen says first run */
  const [found] = await readBatch(entity, identity, [{ text: SQL, params: [entity, ids, payDate] }]);
  found.rows.forEach((row) => previous.set(row.person, { pay_date: row.pay_date, currency: row.currency, gross_minor: Number(row.gross_minor), net_minor: Number(row.net_minor) }));
  return previous;
}

/** the signed difference of one worked line against its last, or null when there is nothing honest to subtract (refused line, no last, another currency) */
function changeOf(line, last, currency) {
  if (line.refused || !last || last.currency !== currency) return null;
  return { gross_minor: MoneyOps.diffMinor(line.gross_minor, last.gross_minor, currency), net_minor: MoneyOps.diffMinor(line.net_minor, last.net_minor, currency) };
}

/** the lines of the answer: each worked line as it is, plus `last` and `change` where there is a previous line to compare with (the figures themselves are never touched) */
function decorate(lines, previous, currencyOf) {
  return lines.map((line) => {
    const last = previous.get(line.person_id);
    if (!last) return line;
    const change = changeOf(line, last, currencyOf(line));
    return Object.assign({}, line, { last }, change ? { change } : {});
  });
}

module.exports = { read, decorate, SQL };
