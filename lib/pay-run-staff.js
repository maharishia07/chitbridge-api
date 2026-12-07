/**
 * pay-run-staff.js — a pay run with a line for each person, imported from the shop's payroll tool (PPL-52, REQUIREMENT-PAYROLL-MIN M3 door A).
 * OWNER     cb-people
 * RISK      money
 * OWNS      staffRun(x, body) — the body's people (an `employees` list or a pasted table) → the engine's `employees` · store(handle, entity, entryId, event, currency) — the pay_run_line rows of a posted run
 * CALLED BY lib/books-pay-run.js build() (the Pay run entry) · lib/books.js writeJournal (store, in the SAME transaction as the journal entry)
 * FLOW      paste or list ──▶ staffRun ──▶ engine payrun.lines / .totals (the ONE summer) ──▶ the ONE summary journal (engine pay_run) ──▶ store ──▶ pay_run_line
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * Nothing is calculated here: gross, tax withheld and super are the shop's payroll tool's figures, kept as given. Each person is keyed by the trimmed, lower-cased id, else name (a person
 * twice is refused by the engine's own rule, which reads that key). The lines are privacy-sensitive: NO reader exists yet; the one that comes (payslip) sits behind the owner-or-accountant
 * gate and logs access with code + request_id. Needs b935 (pay_run_line); before it runs the run is refused in words (schema.hasTable), never a 500.
 */
'use strict';
const periodLib = require('./books-period');
const cashflow = require('./books-cashflow');
const payRun = require('./posting-pay-run');

const HEADS = {
  name: ['name', 'employee', 'employee name', 'person'],
  id: ['id', 'employee id', 'emp id', 'payroll id'],
  gross: ['gross', 'gross pay', 'gross wages', 'gross earnings'],
  withheld: ['withheld', 'tax', 'payg', 'payg withheld', 'tax withheld'],
  super: ['super', 'superannuation', 'super guarantee', 'super amount']
};
const KEYED = ['gross', 'withheld', 'super'];

/** the engine's host for the two pure helpers (lines, totals): minor units by the api's one pair, refusals in words */
const host = { toMinor: (amount, currency) => cashflow.toMinor(amount, currency), refuse: (words) => periodLib.refuse(words + ' Nothing was posted.') };

/** which of our fields a header cell names (case and spacing ignored) → 'name' | 'id' | 'gross' | 'withheld' | 'super' | null */
const headOf = (cell) => Object.keys(HEADS).find((field) => HEADS[field].indexOf(String(cell).trim().toLowerCase()) >= 0) || null;

/** a pasted table (tab or comma separated, header row first) → [{ name, id?, gross, withheld, super? }] as text; a header without a name and a gross column is refused in words */
function parsePaste(text) {
  const rows = String(text).split(/\r?\n/).filter((line) => line.trim());
  const cells = (line) => line.split(line.indexOf('\t') >= 0 ? '\t' : ',').map((cell) => cell.trim().replace(/^"|"$/g, '').replace(/^\$/, '').trim());
  const heads = rows.length ? cells(rows[0]).map(headOf) : [];
  if (heads.indexOf('name') < 0 || heads.indexOf('gross') < 0) throw periodLib.refuse('The first row of the pasted run must name the columns, at least name and gross (then withheld and super). Nothing was posted.');
  return rows.slice(1).map((line) => {
    const out = {};
    cells(line).forEach((cell, index) => {
      if (heads[index] && cell !== '') out[heads[index]] = cell;
    });
    return out;
  });
}

/** the people of the body: an `employees` list or a pasted table (never both) → the rows, or null when the body is a totals entry */
function rowsOf(body) {
  const hasList = body.employees !== undefined,
    hasPaste = body.paste !== undefined && body.paste !== '';
  if (hasList && hasPaste) throw periodLib.refuse('Send the people as a list or as a pasted table, not both. Nothing was posted.');
  if (hasPaste) return parsePaste(body.paste);
  return hasList ? body.employees : null;
}

/** the person's key: the trimmed, lower-cased id, else the name (the one key the duplicate and overlap checks read) */
const keyOf = (row) => String(row.id != null && String(row.id).trim() ? row.id : row.name || '').trim().toLowerCase();

/** one person's row → the engine's line in major units (amounts read by the api's one amount reader, in minor units first) */
function personOf(row, currency) {
  if (!row || typeof row !== 'object') throw periodLib.refuse('Each person on the run needs a name and the gross pay. Nothing was posted.');
  const name = String(row.name || '').trim(),
    key = keyOf(row);
  if (!key) throw periodLib.refuse('Each person on the run needs a name. Nothing was posted.');
  const gross = periodLib.amountOf(row, 'gross', currency, { ask: 'What was the gross pay of ' + name + '?' }),
    withheld = periodLib.amountOf(row, 'withheld', currency, { ask: 'How much tax was withheld for ' + name + '?', zero: true, optional: true }) || 0,
    pension = periodLib.amountOf(row, 'super', currency, { optional: true, zero: true });
  return { id: key, name: name || key, gross: periodLib.toRupees(gross, currency), withheld: periodLib.toRupees(withheld, currency), super: pension == null ? undefined : periodLib.toRupees(pension, currency) };
}

/** a keyed run total that is not the sum of the lines is refused naming both; the sum is the engine's (payrun.totals), compared in minor units */
function addsUp(body, employees, currency) {
  const totals = payRun.payrun.totals(host, { employees }, currency),
    sums = { gross: totals.gross, withheld: totals.withheld, super: totals.pension };
  KEYED.forEach((key) => {
    const keyed = periodLib.amountOf(body, key, currency, { optional: true, zero: true });
    if (keyed != null && keyed !== sums[key]) throw periodLib.refuse('The ' + key + ' you keyed (' + periodLib.toRupees(keyed, currency) + ') is not the total of the lines (' + periodLib.toRupees(sums[key], currency) + '). Nothing was posted.');
  });
}

/** the pay period, both ends, in order: a staff run names it (the overlap check and a payslip read it) */
function periodOf(body) {
  const from = periodLib.dateGiven(body.period_from, 'period_from', null),
    to = periodLib.dateGiven(body.period_to, 'period_to', null);
  if (!from || !to) throw periodLib.refuse('Which pay period is this run for? Send period_from and period_to. Nothing was posted.');
  if (from > to) throw periodLib.refuse('The pay period ends before it starts. Nothing was posted.');
  return { period_from: from, period_to: to };
}

/**
 * the people part of a Pay run entry, or null for a totals entry → { employees, period_from, period_to }. client_ref is required (a second tap never posts twice: the entry's source_ref).
 * Refused in words: no people, a person twice, totals keyed beside the lines that do not add up, no pay period, and a shop whose database lacks pay_run_line (b935 not run yet).
 */
async function staffRun(x, body) {
  const rows = rowsOf(body);
  if (rows === null) return null;
  if (!Array.isArray(rows) || !rows.length) throw periodLib.refuse('A pay run needs at least one person. Nothing was posted.');
  if (!periodLib.refOf(body)) throw periodLib.refuse('A reference (client_ref) is needed, so a second tap never posts twice. Nothing was posted.');
  if (!(await require('./schema').hasTable('pay_run_line'))) throw periodLib.refuse("Pay runs with a line for each person are not switched on for this shop's database yet. Key the run as one total for now. Nothing was posted.");
  const employees = rows.map((row) => personOf(row, x.cur));
  payRun.payrun.lines(host, { employees }, x.cur);
  addsUp(body, employees, x.cur);
  return Object.assign({ employees }, periodOf(body));
}

/** the person of the run whose pay period overlaps an earlier, not reversed run → the name, or null (ONE trip) */
async function overlapOf(handle, entity, entryId, lines, period) {
  const found = await handle.query(
    `SELECT l.person_name FROM pay_run_line l
      WHERE l.entity_id = $1 AND l.entry_id <> $2 AND l.person_key = ANY($3::text[]) AND l.period_from <= $5::date AND l.period_to >= $4::date
        AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = l.entity_id AND r.reverses_entry_id = l.entry_id)
      ORDER BY l.period_from LIMIT 1`,
    [entity, entryId, lines.map((line) => line.id), period.period_from, period.period_to]
  );
  return found.rows[0] ? found.rows[0].person_name : null;
}

/** write the people of a posted run in the transaction of its journal entry; a person already paid for an overlapping period refuses the whole run (409, rolled back) */
async function store(handle, entity, entryId, event, currency) {
  if (!Array.isArray(event.employees)) return;
  const lines = payRun.payrun.lines(host, event, currency),
    period = { period_from: event.period_from, period_to: event.period_to },
    paidAlready = await handle.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['pay_run_line:' + entity]).then(() => overlapOf(handle, entity, entryId, lines, period)); /* the lock first: two runs at once for one shop judge one after the other (the check reads, then writes) */
  if (paidAlready) throw Object.assign(new Error(paidAlready + ' is already on a pay run that overlaps ' + period.period_from + ' to ' + period.period_to + '. Reverse that run first, or check the dates. Nothing was posted.'), { code: 'BOOKS_CONFLICT', status: 409 });
  const column = (field) => lines.map((line) => line[field]);
  await handle.query(
    `INSERT INTO pay_run_line (entity_id, entry_id, person_key, person_name, class, period_from, period_to, gross_minor, withheld_minor, super_minor, net_minor)
     SELECT $1, $2, u.k, u.n, $3, $4::date, $5::date, u.g, u.w, u.s, u.t FROM unnest($6::text[], $7::text[], $8::bigint[], $9::bigint[], $10::bigint[], $11::bigint[]) AS u(k, n, g, w, s, t)`,
    [entity, entryId, event.class || 'wages', period.period_from, period.period_to, column('id'), column('name'), column('gross'), column('withheld'), column('super'), column('net')]
  );
}

module.exports = { staffRun, store, parsePaste, rowsOf, keyOf };
