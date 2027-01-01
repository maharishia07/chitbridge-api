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
 * gate and logs access with code + request_id. DEDUCTIONS (PAY-DED-1): a row may carry post-tax `deduction` (and `deduction_items` [{label, amount}]); the ENGINE (posting-pay-run, v1.169.0) sums them, makes `net` the take-home and posts each to deductions_payable;
 * the stored line keeps deductions_minor and the named items beside the take-home net_minor. Needs b935 (pay_run_line); before it runs the run is refused in words (schema.hasTable), never a 500.
 */
'use strict';
const periodLib = require('./books-period');
const cashflow = require('./books-cashflow');
const payRun = require('./posting-pay-run');

const HEADS = {
  name: ['name', 'employee', 'employee name', 'person'],
  id: ['id', 'payroll id', 'emp id'],
  employee_id: ['employee id', 'employee_id', 'person id'],
  gross: ['gross', 'gross pay', 'gross wages', 'gross earnings'],
  withheld: ['withheld', 'tax', 'payg', 'payg withheld', 'tax withheld'],
  super: ['super', 'superannuation', 'super guarantee', 'super amount'],
  deduction: ['deduction', 'deductions', 'post-tax deduction', 'post-tax deductions', 'post tax deductions']
};
const KEYED = ['gross', 'withheld', 'super'];

/** the engine's host for the two pure helpers (lines, totals): minor units by the api's one pair, refusals in words */
const host = { toMinor: (amount, currency) => cashflow.toMinor(amount, currency), refuse: (words) => periodLib.refuse(words + ' Nothing was posted.') };

const MONEY_HEADS = ['gross', 'withheld', 'super', 'deduction'];
/** a pasted amount as the number the api's one amount reader asks for (it refuses text); anything that is not a plain amount stays text, so the reader refuses it in words */
const numberOf = (cell) => (/^\d+(\.\d+)?$/.test(cell.replace(/,/g, '')) ? Number(cell.replace(/,/g, '')) : cell);

/** which of our fields a header cell names (case and spacing ignored) → 'name' | 'id' | 'gross' | 'withheld' | 'super' | 'deduction' | null */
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
      if (heads[index] && cell !== '') out[heads[index]] = MONEY_HEADS.indexOf(heads[index]) >= 0 ? numberOf(cell) : cell;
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

/** the person's key: the trimmed, lower-cased id, else the name (the one key the duplicate check reads). Money and the overlap check follow the employee id (tellApart, overlapOf). */
const keyOf = (row) => String(row.id != null && String(row.id).trim() ? row.id : row.name || '').trim().toLowerCase();

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** a refusal names the ROW of the run, never the person or an amount (no name or pay in a message, a log or a problem body) */
const rowWords = (number) => 'Row ' + number;
/** the person's key and name from a row, or a refusal naming the row; the employee id must look like an id when sent */
function identityOf(row, where) {
  if (!row || typeof row !== 'object') throw periodLib.refuse(where + ' needs a name and the gross pay. Nothing was posted.');
  const key = keyOf(row);
  if (!key) throw periodLib.refuse(where + ' needs a name. Nothing was posted.');
  if (row.employee_id != null && !UUID_SHAPE.test(String(row.employee_id).trim())) throw periodLib.refuse(where + ' has an employee id that is not an id. Nothing was posted.');
  return { key, name: String(row.name || '').trim() || key, employeeId: row.employee_id ? String(row.employee_id).trim().toLowerCase() : undefined };
}

/** one person's row → the engine's line in major units (amounts read by the api's one amount reader, in minor units first). The engine's own words name `Row N`, never the person; the real name rides beside as `person` for the stored line */
function personOf(row, currency, number) {
  const where = rowWords(number),
    who = identityOf(row, where),
    gross = periodLib.amountOf(row, 'gross', currency, { ask: where + ' needs the gross pay.' }),
    withheld = periodLib.amountOf(row, 'withheld', currency, { ask: where + ' needs the tax withheld.', zero: true, optional: true }) || 0,
    pension = periodLib.amountOf(row, 'super', currency, { optional: true, zero: true }),
    deduction = periodLib.amountOf(row, 'deduction', currency, { optional: true, zero: true });
  return { id: who.key, name: where, person: who.name, employee_id: who.employeeId, gross: periodLib.toRupees(gross, currency), withheld: periodLib.toRupees(withheld, currency), super: pension == null ? undefined : periodLib.toRupees(pension, currency), ...deductionOf(row, deduction, currency, where) };
}

/** the post-tax deductions of a row (PAY-DED-1): the total and, when the row lists them, each one named; amounts through the api's one amount reader, the sums and the refusals are the engine's */
function deductionOf(row, deduction, currency, where) {
  const listed = row.deduction_items;
  if (listed !== undefined && !Array.isArray(listed)) throw periodLib.refuse(where + ' has deduction items that are not a list. Nothing was posted.');
  const items = (listed || []).map((item) => (item && typeof item === 'object' ? { label: item.label, amount: periodLib.toRupees(periodLib.amountOf(item, 'amount', currency, { ask: where + ' has a deduction without an amount.', zero: true }), currency) } : item));
  return { deduction: deduction == null ? undefined : periodLib.toRupees(deduction, currency), deduction_items: listed === undefined ? undefined : items };
}

/** two rows of one name that each carry an employee id are two people: those rows are known by the id (a name alone, or a row with its own id, keeps its key) */
function tellApart(employees) {
  const nameOf = (person) => String(person.person).trim().toLowerCase();
  const rows = employees.map(nameOf);
  return employees.map((person) => (person.employee_id && person.id === nameOf(person) && rows.filter((name) => name === person.id).length > 1 ? Object.assign({}, person, { id: person.employee_id }) : person));
}

/** a keyed run total that is not the sum of the lines is refused naming both; the sum is the engine's (payrun.totals), compared in minor units */
function addsUp(body, employees, currency) {
  const totals = payRun.payrun.totals(host, { employees }, currency),
    sums = { gross: totals.gross, withheld: totals.withheld, super: totals.pension };
  KEYED.forEach((key) => {
    const keyed = periodLib.amountOf(body, key, currency, { optional: true, zero: true });
    if (keyed != null && keyed !== sums[key]) throw periodLib.refuse('The ' + key + ' total you keyed is not the total of the lines. Nothing was posted.');
  });
}

/** every person states the super, 0 included: whether it is due is the owner's answer, never a quiet nil (it was a NaN into the database, a 500). Asked by the Pay run door (books-pay-run, preview and post alike) after the people are read. */
function superGiven(employees) {
  const without = employees.findIndex((person) => person.super === undefined);
  if (without >= 0) throw Object.assign(new Error(rowWords(1 + without) + ' needs the super. Enter 0 where none is due. Nothing was posted.'), { code: 'BOOKS_BAD_REQUEST' });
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
  const employees = tellApart(rows.map((row, index) => personOf(row, x.cur, index + 1))); /* told apart ONCE: every engine read below sees the same keys (the totals reads the lines again) */
  payRun.payrun.lines(host, { employees }, x.cur);
  oncePerPerson(employees);
  addsUp(body, employees, x.cur);
  return Object.assign({ employees },periodOf(body), weeksOf(body), require('./pay-run-line-facts').factsOf(body));
}

/** the approved weeks a calculated run names (S05): [{ person_id, week_start }] with a real person id and a Monday each, else a refusal in words; nothing when the body names none (lib/attendance-paid links each once, only with the suite on) */
function weeksOf(body) {
  if (body.attendance_weeks === undefined) return {};
  const ok = Array.isArray(body.attendance_weeks) && body.attendance_weeks.every((pair) => pair && UUID_SHAPE.test(String(pair.person_id)) && require('./attendance').isMonday(pair.week_start));
  if (!ok) throw periodLib.refuse('The approved weeks are a list of a person and the Monday of the week. Nothing was posted.');
  return { attendance_weeks: body.attendance_weeks.map((pair) => ({ person_id: String(pair.person_id).toLowerCase(), week_start: pair.week_start })) };
}

/**
 * which of these people (0-based) is already on an earlier, not reversed run of an overlapping period → the index, or -1 (ONE trip).
 * The same person is the same key, the same employee id, or, against a line that carries no employee id, the same name.
 */
async function overlapOf(handle, entity, entryId, people, period) {
  const found = await handle.query(
    `SELECT l.person_key, l.employee_id::text AS employee_id FROM pay_run_line l
      WHERE l.entity_id = $1 AND l.entry_id <> $2 AND l.period_from <= $5::date AND l.period_to >= $4::date
        AND (l.person_key = ANY($3::text[]) OR l.employee_id = ANY($6::uuid[]) OR (l.employee_id IS NULL AND l.person_key = ANY($7::text[])))
        AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = l.entity_id AND r.reverses_entry_id = l.entry_id)
      ORDER BY l.period_from LIMIT 1`,
    [entity, entryId, people.filter((one) => !one.employeeId).map((one) => one.key), period.period_from, period.period_to, people.map((one) => one.employeeId).filter(Boolean), people.flatMap((one) => [one.key, one.name])]
  );
  const earlier = found.rows[0];
  if (!earlier) return -1;
  return people.findIndex((one) => (earlier.employee_id && one.employeeId === earlier.employee_id) || (!one.employeeId && one.key === earlier.person_key) || (!earlier.employee_id && (one.key === earlier.person_key || one.name === earlier.person_key)));
}
/** what the overlap check knows of each line of the run: its key, its employee id, its name as a name-only line would have keyed it */
const whoOf = (lines, employees) => lines.map((line, index) => ({ key: line.id, employeeId: employees[index].employee_id || null, name: String(employees[index].person || '').trim().toLowerCase() }));

/** one person is on a run once, whatever the rows call them */
function oncePerPerson(employees) {
  const ids = employees.map((person) => person.employee_id);
  const again = ids.findIndex((id, index) => id && ids.indexOf(id) !== index);
  if (again >= 0) throw periodLib.refuse(rowWords(1 + again) + ' is the same person as an earlier row. Nothing was posted.');
}

/** entry id → the run's lasting id (b994), no pay figure read; a run with no lines, and every run before b994, is its own */
async function runIdsOf(handle, entity, entryIds) {
  if (!entryIds.length || !(await require('./schema').hasColumn('pay_run_line', 'run_id'))) return new Map();
  const found = await handle.query('SELECT DISTINCT entry_id, COALESCE(run_id, entry_id) AS run_id FROM pay_run_line WHERE entity_id = $1 AND entry_id = ANY($2::uuid[])', [entity, entryIds]);
  return new Map(found.rows.map((row) => [row.entry_id, row.run_id]));
}

const hasRunIds = () => require('./schema').hasColumn('pay_run_line', 'run_id');
const LIVE = 'NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = l.entity_id AND r.reverses_entry_id = l.entry_id)';
const LINE = 'l.employee_id::text AS employee_id, l.person_key, l.net_minor::bigint AS net_minor, l.currency, l.retain_until::text AS retain_until';
const asLine = (row) => Object.assign(row, { net_minor: Number(row.net_minor) });
/** the lines of the run's live entry (b994), for the money that follows them */
async function linesOfRun(handle, entity, runId) {
  return (await handle.query(`SELECT ${LINE} FROM pay_run_line l WHERE l.entity_id = $1 AND COALESCE(l.run_id, l.entry_id) = $2 AND ${LIVE}`, [entity, runId])).rows.map(asLine);
}
/** the latest line a person had on the run, live or not */
async function lastLineOf(handle, entity, runId, employeeId) {
  const found = await handle.query(`SELECT ${LINE} FROM pay_run_line l JOIN journal_entry h ON h.entity_id = l.entity_id AND h.entry_id = l.entry_id WHERE l.entity_id = $1 AND COALESCE(l.run_id, l.entry_id) = $2 AND l.employee_id = $3::uuid ORDER BY h.posting_date DESC LIMIT 1`, [entity, runId, employeeId]);
  return asLine(found.rows[0]);
}
/** an entry of the books as a run → { run_id, reversed, pay_run }, null when the shop has no such entry; a run with no lines is its own */
async function runOfEntry(handle, entity, entryId) {
  const found = await handle.query(
    `SELECT h.event_type, EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = h.entity_id AND r.reverses_entry_id = h.entry_id) AS reversed,
            (SELECT COALESCE(l.run_id, l.entry_id) FROM pay_run_line l WHERE l.entity_id = h.entity_id AND l.entry_id = h.entry_id LIMIT 1) AS run_id
       FROM journal_entry h WHERE h.entity_id = $1 AND h.entry_id = $2`, [entity, entryId]);
  const row = found.rows[0];
  return row ? { run_id: row.run_id || entryId, reversed: row.reversed, pay_run: row.event_type === 'pay_run' } : null;
}
/** which of these entries are the live entry of a run with lines → [{ entry_id, run_id }] (one trip for a page of the day book) */
async function liveRunsAmong(handle, entity, ids) {
  return (await handle.query(`SELECT DISTINCT l.entry_id::text AS entry_id, COALESCE(l.run_id, l.entry_id)::text AS run_id FROM pay_run_line l WHERE l.entity_id = $1 AND l.entry_id = ANY($2::uuid[]) AND ${LIVE}`, [entity, ids])).rows;
}
/** runs of these people over these days that have no live entry and still hold an advance of theirs */
async function takenBackRuns(handle, entity, ids, period) {
  const found = await handle.query(
    `SELECT DISTINCT m.run_id FROM pay_run_line l JOIN pay_run_money m ON m.entity_id = l.entity_id AND m.run_id = COALESCE(l.run_id, l.entry_id) AND m.employee_id = l.employee_id AND m.kind = 'to_advance'
      WHERE l.entity_id = $1 AND l.employee_id = ANY($2::uuid[]) AND l.period_from <= $4::date AND l.period_to >= $3::date
        AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = m.entity_id AND r.reverses_entry_id = m.entry_id)
        AND NOT EXISTS (SELECT 1 FROM pay_run_line x WHERE x.entity_id = l.entity_id AND COALESCE(x.run_id, x.entry_id) = m.run_id AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = x.entity_id AND r.reverses_entry_id = x.entry_id))`,
    [entity, ids, period.period_from, period.period_to]);
  return found.rows.map((row) => row.run_id);
}
/** b994: a run that was redone, or takes up a run taken back, says so on each of its lines */
function withRun(sql, params, event) {
  if (!event.run_id) return [sql, params];
  const n = params.length;
  return [sql.replace('(entity_id,', '(run_id, replaces_entry_id, entity_id,').replace('SELECT $1,', `SELECT $${n + 1}::uuid, $${n + 2}::uuid, $1,`), params.concat(event.run_id, event.replaces_entry_id || null)];
}

/** write the people of a posted run in the transaction of its journal entry; a person already paid for an overlapping period refuses the whole run (409, rolled back) */
async function store(handle, entity, entryId, event, currency) {
  const lineFacts = require('./pay-run-line-facts');
  if (!Array.isArray(event.employees)) return;
  const lines = payRun.payrun.lines(host, event, currency),
    period = { period_from: event.period_from, period_to: event.period_to },
    paidAlready = await handle.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['pay_run_line:' + entity]).then(() => overlapOf(handle, entity, entryId, whoOf(lines, event.employees), period)); /* the lock first: two runs at once for one shop judge one after the other (the check reads, then writes) */
  if (paidAlready >= 0) throw Object.assign(new Error(rowWords(1 + paidAlready) + ' is already on a pay run that overlaps ' + period.period_from + ' to ' + period.period_to + '. Reverse that run first, or check the dates. Nothing was posted.'), { code: 'BOOKS_CONFLICT', status: 409 });
  const column = (field) => lines.map((line) => line[field]),
    itemsOf = (line) => JSON.stringify(line.deduction_items.length ? line.deduction_items.map((item) => ({ label: item.label, amount_minor: item.amount })) : line.deductions ? [{ label: 'Deductions', amount_minor: line.deductions }] : []); /* a total with no named items is kept as one item, so the database check (items add up to the total) holds */
  const facts = (await lineFacts.useWide(entity, event)) ? lineFacts.arraysFor(event, lines) : null; /* S06a: the widened columns, only with the suite on, b965 run and facts named (cb-critic C2) */
  await handle.query(...withRun(
    facts ? lineFacts.WIDE_SQL : `INSERT INTO pay_run_line (entity_id, entry_id, currency, person_key, person_name, employee_id, class, period_from, period_to, retain_until, gross_minor, withheld_minor, super_minor, net_minor, deductions_minor, deduction_items)
     SELECT $1, $2, $13, u.k, u.n, u.i, $3, $4::date, $5::date, ($5::date + interval '7 years')::date, u.g, u.w, u.s, u.t, u.d, u.x::jsonb FROM unnest($6::text[], $7::text[], $8::bigint[], $9::bigint[], $10::bigint[], $11::bigint[], $12::uuid[], $14::bigint[], $15::text[]) AS u(k, n, g, w, s, t, i, d, x)`,
    [entity, entryId, event.class || 'wages', period.period_from, period.period_to, column('id'), event.employees.map((person) => person.person), column('gross'), column('withheld'), column('super'), column('net'), event.employees.map((person) => person.employee_id || null), currency, column('deductions'), lines.map(itemsOf)].concat(facts || []), event
  ));
  await require('./attendance-paid').link(handle, entity, entryId, event); /* S02: the approved weeks of this run, once each; a no-op unless the event names weeks, the suite is on and b964 ran (C2) */
}

/* a page of the shop's live pay runs, newest first (a run entered in place of another stands at its own entry); `only` narrows it, its parameter is $4 */
const runPageSql = (only) => `SELECT h.entry_id::text AS entry_id, h.entry_no, to_char(h.doc_date, 'YYYY-MM-DD') AS pay_day, count(*) OVER () AS total_rows FROM journal_entry h
  WHERE h.entity_id = $1 AND h.event_type = 'pay_run' AND h.reverses_entry_id IS NULL AND h.is_opening IS NOT TRUE AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = h.entity_id AND r.reverses_entry_id = h.entry_id)${only}
  ORDER BY h.doc_date DESC, h.created_at DESC, h.entry_id DESC LIMIT $2 OFFSET $3`;
/* one person: the runs their line stands on, and (b994) a run that still has money of theirs though they were taken off it */
const ON_LINE = 'EXISTS (SELECT 1 FROM pay_run_line p WHERE p.entity_id = h.entity_id AND p.entry_id = h.entry_id AND p.employee_id = $4::uuid)';
const WITH_MONEY = `EXISTS (SELECT 1 FROM pay_run_money m JOIN pay_run_line q ON q.entity_id = m.entity_id AND COALESCE(q.run_id, q.entry_id) = m.run_id
  WHERE m.entity_id = h.entity_id AND m.employee_id = $4::uuid AND q.entry_id = h.entry_id)`;

/** → the page's heads; `person` (an employee id) keeps that person's runs only. Before b935 nobody has a line */
async function runPage(handle, entity, limit, offset, person) {
  if (!person) return (await handle.query(runPageSql(''), [entity, limit, offset])).rows;
  if (!(await require('./schema').hasTable('pay_run_line'))) return [];
  const theirs = (await hasRunIds()) && (await require('./schema').hasTable('pay_run_money')) ? `(${ON_LINE} OR ${WITH_MONEY})` : ON_LINE;
  return (await handle.query(runPageSql(' AND ' + theirs), [entity, limit, offset, person])).rows;
}

/** every person who has had a line on these runs, one row each: the line of the live entry when there is one (`live`), else the last one they had. Before b935 there are no lines */
async function peopleOfRuns(handle, entity, runIds) {
  if (!runIds.length || !(await require('./schema').hasTable('pay_run_line'))) return [];
  const runColumn = (await hasRunIds()) ? 'COALESCE(l.run_id, l.entry_id)' : 'l.entry_id';
  const found = await handle.query(
    `SELECT DISTINCT ON (${runColumn}, l.person_key) ${runColumn}::text AS run_id, l.person_key, l.person_name, ${LINE}, ${LIVE} AS live,
            to_char(l.period_from, 'YYYY-MM-DD') AS period_from, to_char(l.period_to, 'YYYY-MM-DD') AS period_to
       FROM pay_run_line l JOIN journal_entry h ON h.entity_id = l.entity_id AND h.entry_id = l.entry_id
      WHERE l.entity_id = $1 AND ${runColumn} = ANY($2::uuid[])
      ORDER BY ${runColumn}, l.person_key, ${LIVE} DESC, h.created_at DESC`, [entity, runIds]);
  return found.rows.map(asLine);
}

module.exports = { superGiven, runPage, peopleOfRuns, staffRun, store, runIdsOf, liveRunsAmong, linesOfRun, lastLineOf, hasRunIds, runOfEntry, takenBackRuns, parsePaste, rowsOf, keyOf };
