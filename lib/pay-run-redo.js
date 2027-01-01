'use strict';
/**
 * lib/pay-run-redo.js — a pay run redone, taken back or paid again: what stands as an advance follows what has really moved (people; payroll piece 1e steps 5 to 8).
 * OWNER     cb-people
 * RISK      money
 * OWNS      note(x, body) · buildReverse(x, body, helpers) · steps(entity, note, ev) the pay run's part of the ONE list of steps before posting · rebalance(handle, entity, runId, ctx) · plainRefusals(handle, entity, ids) · afterPaymentReversal(handle, entity, entryId, ctx)
 * CALLED BY lib/books-pay-run.js (note) · lib/books-manual.js (pay_run_reverse) · lib/books-event-guard.js beforeOf · lib/books-live-bill.js reverseRefusals · lib/books.js reverseEntry
 * FLOW      lock the run ──▶ still the live entry? all its money said to someone? ──▶ (redo) take the old entry back ──▶ post ──▶ per person: advance = paid - net of the live run ──▶ the difference as a journal, or the old advance journals mirrored
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ WORKED FROM THE ROWS every time (pay-run-money.settle). One advance journal per person, so that it can be mirrored whole. Nothing here runs before b994.
 */
const periodLib = require('./books-period');
const money = require('./pay-run-money');
const staff = require('./pay-run-staff');
const { addMinor, signMinor, isZeroMinor } = require('./books-money-ops');

const books = () => require('./books');
/** the last day the books take an entry for is the shop's tomorrow (lib/books, the one future rule) */
const tomorrowOf = (settings) => require('./books-engines').addDays(periodLib.today(settings), 1);
const stop = money.stop;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** what a Pay run body says about an earlier run → the note the steps read; nothing for a totals run that replaces nothing */
function note(x, body, people) {
  if (body.replaces === undefined && !people) return undefined;
  if (body.replaces !== undefined && !UUID.test(String(body.replaces))) throw periodLib.refuse('Which run is redone? replaces is its entry. Nothing was posted.');
  return { replaces: body.replaces ? String(body.replaces).toLowerCase() : null, advance_ledger: body.advance_ledger ? String(body.advance_ledger) : null, settings: x.s, people: people || null };
}

/** kind pay_run_reverse: the run is taken back and nothing is entered in its place; the entry is the one writer's reversal */
function buildReverse(x, body, helpers) {
  if (!UUID.test(String(body.replaces || ''))) throw helpers.askQuestion('Which run is taken back? replaces is its entry.');
  const reason = String(body.reason || '').trim();
  if (!reason) throw helpers.askQuestion('Why is the run taken back?');
  const entry = String(body.replaces).toLowerCase();
  const ev = { type: 'reversal', owner: true, reverses: entry, reason, by: x.by, returned_on: periodLib.dateOf(body, 'date', periodLib.today(x.s)), source_ref: 'reverse:' + entry };
  return { ev, meta: {}, pay_run: { replaces: entry, alone: true, advance_ledger: body.advance_ledger ? String(body.advance_ledger) : null, settings: x.s, people: null } };
}

/** the run a redo or a take-back is about: locked, still the live entry, every bit of its money said to someone */
async function takeHold(handle, entity, redoing) {
  await money.needTables();
  const first = await staff.runOfEntry(handle, entity, redoing.replaces);
  if (!first || !first.pay_run) throw Object.assign(new Error('Not found'), { code: 'BOOKS_NOT_FOUND' });
  await money.lockRun(handle, entity, first.run_id);
  const now = await staff.runOfEntry(handle, entity, redoing.replaces);
  if (now.reversed) throw stop('PAY_RUN_REPLACED', 'This run was already redone. Open it again. Nothing was posted.', 'replaces');
  await refuseUnnamed(handle, entity, now.run_id, redoing.settings);
  if (!redoing.alone && !redoing.people && (await money.ofRun(handle, entity, now.run_id)).length) throw stop('PAY_RUN_HAS_MONEY', 'Money on this run is said to people, so it is redone with each person, not as one total. Nothing was posted.', 'employees');
  return now.run_id;
}

/** what the books still owe on wages, laid over the runs → money.owedPerRun's answer; null where no ledger says it */
async function owedSplit(handle, entity, settings) {
  const currency = books().curOf(settings), day = tomorrowOf(settings); /* ONE day for what is owed and for the runs: a run may be dated tomorrow. Not a far day: the balance carries only 30 years */
  const owed = await require('./books-staff-payment').wagesOwed(handle, entity, settings, currency, day);
  if (!owed || owed.wages_payable_minor === null) return null;
  const role = require('./wages-owed').rolesOf(books().packOf(settings)).wages_payable_minor;
  return money.owedPerRun(handle, entity, { role, owedMinor: owed.wages_payable_minor, asOf: day, currency });
}

/** money on the run that names nobody cannot follow a person: it is said first */
async function refuseUnnamed(handle, entity, runId, settings) {
  const split = await owedSplit(handle, entity, settings);
  if (!split) return;
  const mine = split.runs.find((one) => one.run_id === runId);
  if (mine && signMinor(mine.unnamed_minor) === 1) throw stop('PAY_RUN_UNNAMED_MONEY', 'Money was paid on this run and not said to whom. Say who it paid first. Nothing was posted.', 'replaces');
}

/** a run for people whose run of these days was taken back with money out takes that run's id, so the open advance comes back first */
async function adopt(handle, entity, ev) {
  if (!(await money.ready())) return;
  const ids = ev.employees.map((person) => person.employee_id).filter(Boolean);
  const found = ids.length ? await staff.takenBackRuns(handle, entity, ids, ev) : [];
  if (found.length === 1) ev.run_id = found[0];
}

/** the steps of a pay run on the posting transaction → { before, after }; `ev` is the event really posted (a held one too), and is told its run */
function steps(entity, redoing, event) {
  let runId = null;
  return {
    before: async (handle) => {
      if (!redoing.replaces) return adopt(handle, entity, event);
      runId = await takeHold(handle, entity, redoing);
      if (redoing.alone) return undefined;
      const back = { type: 'reversal', owner: true, reverses: redoing.replaces, reason: 'Pay run redone', by: event.by, returned_on: event.date, source_ref: 'reverse:' + redoing.replaces };
      await books().postEntry(handle, entity, back);
      Object.assign(event, { run_id: runId, replaces_entry_id: redoing.replaces });
      return undefined;
    },
    after: async (handle, written) => {
      const id = runId || event.run_id;
      if (id) await rebalance(handle, entity, id, { settings: redoing.settings, date: written.posting_date, by: event.by, advance_ledger: redoing.advance_ledger });
    }
  };
}

/** the staff advance ledger: the one the shop has, or the one it chose among several */
async function advanceLedger(handle, entity, ctx) {
  const engines = require('./books-engines');
  const chart = await books().chartOf(handle, entity);
  const pack = engines.packWith(books().packOf(ctx.settings), chart.chart);
  const group = require('./wages-owed').staffAdvanceGroup(pack);
  const mine = chart.chart.filter((one) => {
    const account = !one.is_group && !one.role && engines.packs().accountOf(pack, String(one.code));
    return account && account.group === group;
  }).map((one) => String(one.code));
  if (ctx.advance_ledger && mine.includes(ctx.advance_ledger)) return ctx.advance_ledger;
  if (!ctx.advance_ledger && mine.length === 1) return mine[0];
  throw stop('PAY_RUN_ADVANCE_LEDGER', (mine.length ? 'Which staff advance ledger does the money already paid go to?' : 'Add a ledger for staff advances first: some money already paid is now an advance.') + ' Nothing was posted.', 'advance_ledger');
}

/* money that has come back on each advance's ledger since that advance was booked: a live credit that is no reversal; `ord` = which advance, in the order given. One read for all of them */
const CAME_BACK = `SELECT m.ord, h.entry_no, a.name FROM unnest($2::text[], $3::uuid[]) WITH ORDINALITY AS m(code, advance_id, ord)
  JOIN journal_entry booked ON booked.entity_id = $1 AND booked.entry_id = m.advance_id
  JOIN ledger_account a ON a.entity_id = $1 AND a.code = m.code
  JOIN journal_line l ON l.entity_id = $1 AND l.account_id = a.account_id AND l.cr_minor > 0
  JOIN journal_entry h ON h.entity_id = l.entity_id AND h.entry_id = l.entry_id AND h.created_at > booked.created_at AND h.reverses_entry_id IS NULL
  WHERE NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = h.entity_id AND r.reverses_entry_id = h.entry_id) ORDER BY m.ord, h.created_at, h.entry_id`;

/** an advance already got back cannot be taken back a second time. Judged on the person's own advance entries, never on the ledger's balance: money back names no person, and a later advance on the same ledger hides it */
async function refuseRecovered(handle, entity, rows) {
  const found = rows.length ? (await handle.query(CAME_BACK, [entity, rows.map((row) => row.ledger_code), rows.map((row) => row.entry_id)])).rows : [];
  const back = found.filter((one) => one.ord === found[0].ord); /* the first advance with money back */
  if (back.length) {
    throw stop('PAY_RUN_ADVANCE_RECOVERED', 'Money has come back on ' + back[0].name + ' since this advance was entered (entry ' + [...new Set(back.map((one) => one.entry_no))].join(', ') + '). The books cannot tell whose. Reverse those first, do this again, then enter them again. Nothing was posted.', 'advance_ledger');
  }
}

/** one person's advance journal: Dr the advance ledger, Cr wages owed, and its row */
async function postAdvance(handle, entity, figure, ctx) {
  const ledger = await advanceLedger(handle, entity, ctx);
  const currency = figure.line.currency;
  const major = require('./books-period').toRupees(figure.minor, currency);
  const role = require('./wages-owed').rolesOf(books().packOf(ctx.settings)).wages_payable_minor;
  const written = await books().postEntry(handle, entity, {
    type: 'manual', owner: true, voucher_type: 'Journal', date: ctx.date, currency, by: ctx.by, strict_date: false, narration: 'Pay already paid, now an advance',
    lines: [{ account: ledger, dr: major, cr: 0 }, { account: role, dr: 0, cr: major }], source_ref: 'pay-advance:' + require('crypto').randomUUID()
  });
  await money.addRows(handle, entity, [{ entry_id: written.entry_id, run_id: figure.run_id, employee_id: figure.line.employee_id, person_key: figure.line.person_key, kind: 'to_advance', amount_minor: figure.minor, currency, ledger_code: ledger, retain_until: figure.line.retain_until }]);
}

/** the person's line on the live run, or, with no live line left, what their money rows and last line say: nothing is owed to them */
async function lineFor(handle, entity, runId, employeeId) {
  const live = (await staff.linesOfRun(handle, entity, runId)).find((one) => one.employee_id === employeeId);
  if (live) return live;
  return Object.assign(await staff.lastLineOf(handle, entity, runId, employeeId), { net_minor: 0 });
}

/** bring one person's advance to what it should be: more is one more journal; less mirrors their journals and posts what still stands */
async function rebalancePerson(handle, entity, runId, employeeId, ctx) {
  const rows = (await money.ofRun(handle, entity, runId)).filter((row) => row.employee_id === employeeId);
  const line = await lineFor(handle, entity, runId, employeeId);
  const before = money.figuresOf(rows, employeeId, line.currency);
  const move = money.settle(Object.assign({ net_minor: line.net_minor }, before), line.currency).move_minor;
  if (isZeroMinor(move)) return;
  let minor = move, ledger = ctx.advance_ledger;
  if (signMinor(move) < 0) {
    const advances = rows.filter((row) => row.kind === 'to_advance');
    await refuseRecovered(handle, entity, advances);
    ledger = advances[advances.length - 1].ledger_code; /* what still stands goes back where it was: a Reverse has no box to ask in */
    /* every to_advance row is mirrored and no from_advance row stands. A writer of from_advance, none yet, must keep them or `minor` below is wrong */
    for (const entry of new Set(advances.map((row) => row.entry_id))) await books().postEntry(handle, entity, { type: 'reversal', owner: true, reverses: entry, reason: 'The advance follows what was paid', by: ctx.by, returned_on: ctx.date, source_ref: 'reverse:' + entry });
    minor = addMinor(before.advance_minor, move, line.currency);
  }
  if (signMinor(minor) > 0) await postAdvance(handle, entity, { run_id: runId, line, minor }, Object.assign({}, ctx, { advance_ledger: ledger }));
}

/** every person with money on the run → their advance as it should be now; ctx { settings, date, by, advance_ledger } */
async function rebalance(handle, entity, runId, ctx) {
  if (!(await money.ready())) return;
  const people = new Set((await money.ofRun(handle, entity, runId)).map((row) => row.employee_id));
  for (const employeeId of people) await rebalancePerson(handle, entity, runId, employeeId, ctx);
}

/** a payment is being reversed (its rows stop counting with the entry): the advances of its runs follow, in the same transaction and on the same day; ctx { date, by } */
async function afterPaymentReversal(handle, entity, entryId, ctx) {
  if (!(await money.ready())) return;
  const runs = (await handle.query("SELECT DISTINCT run_id FROM pay_run_money WHERE entity_id = $1 AND entry_id = $2 AND kind = 'paid'", [entity, entryId])).rows.map((row) => row.run_id);
  if (!runs.length) return;
  const settings = await books().settingOf(handle, entity);
  for (const runId of runs) {
    await money.lockRun(handle, entity, runId);
    await rebalance(handle, entity, runId, Object.assign({ settings }, ctx));
  }
}

const HAS_MONEY = 'Money was paid on this pay run. Redo the run, or take it back from Pay, so the money follows. Nothing was posted.';
const WITH_PAYMENT = 'This advance came from money paid on a pay run. It goes back only with that payment. Nothing was posted.';
/** why the plain Reverse is refused → Map entry_id → { code, words }: a run with money recorded on it, and an advance journal on its own */
async function plainRefusals(handle, entity, ids) {
  const out = new Map();
  if (!ids.length || !(await money.ready())) return out;
  const rows = await money.moneyRows(handle, entity, money.EVER);
  rows.filter((row) => row.kind !== 'paid' && ids.includes(row.entry_id)).forEach((row) => out.set(row.entry_id, { code: 'PAY_RUN_ADVANCE_WITH_PAYMENT', words: WITH_PAYMENT }));
  const withMoney = new Set(rows.map((row) => row.run_id));
  const live = withMoney.size ? await staff.liveRunsAmong(handle, entity, ids) : [];
  live.filter((run) => withMoney.has(run.run_id)).forEach((run) => out.set(run.entry_id, { code: 'PAY_RUN_HAS_MONEY', words: HAS_MONEY }));
  return out;
}

module.exports = { owedSplit, note, buildReverse, steps, rebalance, plainRefusals, afterPaymentReversal };
