'use strict';
/**
 * lib/pay-run-money.js — the money of a pay run per person and per run: what has moved, what is still to move, what is owed on each run (people; payroll piece 1e, b994).
 * OWNER     cb-people
 * RISK      money, privacy
 * OWNS      settle(figures, currency) the ONE working of "still to move = should be - already moved" · moneyRows(handle, entity, asOf) the live money rows · owedPerRun(handle, entity, ctx) what is owed split over the runs
 * CALLED BY tests/pay-run-money.test.cjs (no route yet: the redo, the reversal and the Pay door come with the next pieces of 1e)
 * FLOW      live money rows (entry not reversed by the day asked) + the runs that credited the payable ──▶ named money off its own run ──▶ the rest laid by the ONE layer (super-due.layBalanceOverRuns) ──▶ per run: owed, and paid but not said to whom
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ NOTHING STORED IS A TOTAL: every answer is worked from the rows each time.
 * ⭐ NAMED NEVER GUESSED: money that names nobody lowers what a run owes and is shown as not said to whom; no person reads as paid by it.
 * ⭐ BEFORE b994: neither the table nor the run_id column is asked for, so every answer is what the runs and the ledger alone say.
 */
const schema = require('./schema');
const superDue = require('./super-due');
const { diffMinor, addMinor, signMinor, totalsByCurrency } = require('./books-money-ops');

const atLeastNil = (minor) => (signMinor(minor) < 0 ? 0 : minor);

/**
 * one person on one run → { move_minor, settled_minor, owed_minor }. `net_minor` is the net of the run that is live (nil when it was reversed alone), `paid_minor` the live money naming them,
 * `advance_minor` what of it stands as an advance. Should be: advance = paid - net, never below nil. move > 0 goes to the advance, move < 0 comes back from it.
 */
function settle(figures, currency) {
  const { net_minor: net, paid_minor: paid, advance_minor: advance } = figures;
  const should = atLeastNil(diffMinor(paid, net, currency));
  const settled = diffMinor(paid, should, currency);
  return { move_minor: diffMinor(should, advance, currency), settled_minor: settled, owed_minor: diffMinor(net, settled, currency) };
}

/* S4: a money row counts from its entry's posting date, and stops from its reversal's posting date */
const ROWS = `SELECT m.entry_id, m.run_id, m.person_key, m.employee_id::text AS employee_id, m.kind, m.amount_minor::bigint AS amount_minor, m.currency, m.ledger_code, m.naming_key
    FROM pay_run_money m JOIN journal_entry h ON h.entity_id = m.entity_id AND h.entry_id = m.entry_id
   WHERE m.entity_id = $1 AND h.posting_date <= $2::date
     AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = m.entity_id AND r.reverses_entry_id = m.entry_id AND r.posting_date <= $2::date)
   ORDER BY h.created_at, m.entry_id`; /* oldest first: the last advance row is the one booked last */
/* the live pay runs with what each credited to the payable asked for, newest first */
const RUNS = `SELECT h.entry_id, to_char(h.doc_date, 'YYYY-MM-DD') AS day, l.cr_minor, l.dr_minor
    FROM journal_entry h JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = h.entity_id
    JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = h.entity_id
   WHERE h.entity_id = $1 AND h.event_type = 'pay_run' AND h.reverses_entry_id IS NULL AND h.is_opening IS NOT TRUE AND a.role = $3 AND h.posting_date <= $2::date
     AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = h.entity_id AND r.reverses_entry_id = h.entry_id AND r.posting_date <= $2::date)
   ORDER BY h.doc_date DESC, h.created_at DESC, h.entry_id DESC`; /* runs of one date in the order booked: what is owed lies on the later, the older is paid first */

/** the live money rows of the shop as at a day; none, and nothing asked, before b994 */
async function moneyRows(handle, entity, asOf) {
  if (!(await schema.hasTable('pay_run_money'))) return [];
  return (await handle.query(ROWS, [entity, asOf])).rows.map((row) => Object.assign(row, { amount_minor: Number(row.amount_minor) }));
}

/** every live row, whatever its day: what a redo, a payment or a take-back is judged against */
const EVER = '9999-12-31';
const ofRun = async (handle, entity, runId) => (await moneyRows(handle, entity, EVER)).filter((row) => row.run_id === runId);
/** the rows' amounts in the run's one money (a row that names none is in it); a second money is refused, never added */
function totalOf(rows, currency, pick) {
  const split = totalsByCurrency(rows, pick, (row) => row.currency || currency);
  if (split.not_comparable.count || split.by_currency.some((one) => one.currency !== currency)) throw stop('MONEY_CURRENCY_MISMATCH', 'These amounts are in different moneys, so nothing was added together or saved.', 'people');
  return split.by_currency.length ? split.by_currency[0].minor : 0;
}
/** one person's live rows → { paid_minor, advance_minor } */
function figuresOf(rows, employeeId, currency) {
  const sum = (kind) => totalOf(rows.filter((row) => row.employee_id === employeeId && row.kind === kind), currency, (row) => row.amount_minor);
  return { paid_minor: sum('paid'), advance_minor: diffMinor(sum('to_advance'), sum('from_advance'), currency) };
}
const ADD_ROW = 'INSERT INTO pay_run_money (entity_id, entry_id, run_id, person_key, employee_id, kind, amount_minor, currency, ledger_code, retain_until, naming_key) VALUES ($1, $2, $3, $4, $5::uuid, $6, $7, $8, $9, $10::date, $11)';
async function addRows(handle, entity, rows) {
  for (const row of rows) await handle.query(ADD_ROW, [entity, row.entry_id, row.run_id, row.person_key, row.employee_id, row.kind, row.amount_minor, row.currency, row.ledger_code, row.retain_until, row.naming_key || 'entry']);
}

/** a refusal of this family: in words, 409, with the box it points at */
const stop = (code, words, field) => Object.assign(require('./books-period').refuse(words, code), { status: 409, field });
/** is b994 run here: the table and the run-line column */
const ready = async () => (await schema.hasTable('pay_run_money')) && (await require('./pay-run-staff').hasRunIds());
async function needTables() {
  if (!(await ready())) throw stop('PAY_RUN_NOT_SWITCHED_ON', "Who was paid on a run is not switched on for this shop's database yet. Nothing was posted.");
}
/** one writer at a time on a run, and never beside a payment of wages (the key books-staff-payment holds) */
const lockRun = (handle, entity, runId) => require('./xact-lock').lockKeys(handle, entity, ['pay_run|' + runId, 'staff_payment|net_wages']);

/** run id → the money naming a person that settles it: paid, less what moved to advances, plus what came back */
function namedByRun(rows, currency) {
  const out = new Map();
  rows.forEach((row) => {
    const had = out.get(row.run_id) || 0;
    out.set(row.run_id, row.kind === 'to_advance' ? diffMinor(had, row.amount_minor, currency) : addMinor(had, row.amount_minor, currency));
  });
  return out;
}

/** the runs that credited the payable, one each with its net there: [{ entry_id, day, credit_minor }], newest first */
function creditedRuns(rows, currency) {
  const byEntry = new Map();
  rows.forEach((row) => {
    const net = diffMinor(row.cr_minor, row.dr_minor, currency), seen = byEntry.get(row.entry_id);
    byEntry.set(row.entry_id, { entry_id: row.entry_id, day: row.day, credit_minor: seen ? addMinor(seen.credit_minor, net, currency) : net });
  });
  return [...byEntry.values()];
}


/** ctx { role, owedMinor (the ledger's own figure), asOf, currency } → { runs: [{ run_id, entry_id, pay_day, amount_minor (owed), unnamed_minor }], undated_minor }; runs + undated = owedMinor */
async function owedPerRun(handle, entity, ctx) {
  const { currency } = ctx;
  const runs = creditedRuns((await handle.query(RUNS, [entity, ctx.asOf, ctx.role])).rows, currency);
  const ids = await require('./pay-run-staff').runIdsOf(handle, entity, runs.map((run) => run.entry_id));
  const named = namedByRun(await moneyRows(handle, entity, ctx.asOf), currency);
  const open = runs.map((run) => {
    const run_id = ids.get(run.entry_id) || run.entry_id;
    return { run_id, entry_id: run.entry_id, day: run.day, open_minor: atLeastNil(diffMinor(run.credit_minor, named.get(run_id) || 0, currency)) };
  });
  const { parts, undated } = superDue.layBalanceOverRuns(null, open, ctx.owedMinor, currency);
  const owedOf = new Map(parts.map((part) => [part.entry_id, part.amount_minor]));
  const out = open.map((run) => {
    const owed = owedOf.get(run.entry_id) || 0;
    return { run_id: run.run_id, entry_id: run.entry_id, pay_day: run.day, amount_minor: owed, unnamed_minor: diffMinor(run.open_minor, owed, currency) };
  });
  return { runs: out.filter((run) => signMinor(run.amount_minor) === 1 || signMinor(run.unnamed_minor) === 1).reverse(), undated_minor: undated };
}

module.exports = { settle, moneyRows, owedPerRun, ofRun, figuresOf, totalOf, addRows, stop, ready, needTables, lockRun, EVER };
