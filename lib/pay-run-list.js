'use strict';
/**
 * lib/pay-run-list.js — the past pay runs as they stand: per run and per person what was to be paid, what has been paid, what is still to pay, what is held as an advance (people; payroll delivery 1).
 * OWNER     cb-people
 * RISK      money, privacy
 * OWNS      list(handle, entity, settings, { page, limit, offset }) → { runs, total }. A read: nothing is written and nothing is stored as a total
 * CALLED BY routes/books-pay-runs.js (GET /pay-runs, behind the pay seat)
 * FLOW      a page of live pay runs ──▶ the people who had a line on them ──▶ the money naming them ──▶ pay-run-money settle per person ──▶ the ledger's own owed, laid over the runs, for each run
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * The answer carries names and pay: the caller is asked the pay seat before this is read, and no name or figure goes into a log.
 */
const { isZeroMinor } = require('./books-money-ops');
const money = require('./pay-run-money');
const staff = require('./pay-run-staff');
const { totalOf } = require('./page-limit');

/** one person on one run; null for someone taken off the run who holds no money of it */
function personOf(line, rows, currency) {
  const held = money.figuresOf(rows, line.employee_id, currency);
  if (!line.live && isZeroMinor(held.paid_minor) && isZeroMinor(held.advance_minor)) return null;
  const net = line.live ? line.net_minor : 0;
  const worked = money.settle(Object.assign({ net_minor: net }, held), currency);
  return { person: line.employee_id, name: line.person_name, net_minor: net, paid_minor: held.paid_minor, owed_minor: worked.owed_minor, advance_minor: held.advance_minor };
}

/** one run: its people, their totals, and what the ledger says is still owed on it (`split` = money.owedPerRun, null where no ledger says) */
function runOf(head, lines, rows, split, currency) {
  const people = lines.map((line) => personOf(line, rows, currency)).filter(Boolean);
  const total = (field) => money.totalOf(people, currency, (person) => person[field]);
  const left = split && split.runs.find((one) => one.run_id === head.run_id);
  const period = lines.find((line) => line.live) || {};
  return {
    run_id: head.run_id, entry_id: head.entry_id, entry_no: head.entry_no, pay_day: head.pay_day, period_from: period.period_from || null, period_to: period.period_to || null,
    net_minor: total('net_minor'), paid_minor: total('paid_minor'), advance_minor: total('advance_minor'),
    owed_minor: split ? (left ? left.amount_minor : 0) : null, unnamed_minor: split ? (left ? left.unnamed_minor : 0) : null, people
  };
}

/** → { runs, total } · `settings` = the shop's books settings (req.books); a run with no line for each person answers with no people */
async function list(handle, entity, settings, page) {
  const currency = require('./books').curOf(settings);
  const heads = await staff.runPage(handle, entity, page.limit, page.offset);
  /* a page past the last one has no row to read the count from: the first row is asked again, so the count is the real one */
  const total = await totalOf(heads, page, (limit, offset) => staff.runPage(handle, entity, limit, offset));
  if (!heads.length) return { runs: [], total };
  const runIds = await staff.runIdsOf(handle, entity, heads.map((head) => head.entry_id));
  heads.forEach((head) => { head.run_id = runIds.get(head.entry_id) || head.entry_id; });
  const lines = await staff.peopleOfRuns(handle, entity, heads.map((head) => head.run_id));
  const rows = await money.moneyRows(handle, entity, money.EVER);
  const split = await require('./pay-run-redo').owedSplit(handle, entity, settings);
  const of = (all, head) => all.filter((one) => one.run_id === head.run_id);
  return { runs: heads.map((head) => runOf(head, of(lines, head), of(rows, head), split, currency)), total };
}

module.exports = { list };
