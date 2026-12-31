'use strict';
/**
 * lib/pay-run-people.js — who a payment of wages was for: the people named on it, judged against what their run owes, kept in pay_run_money (people; payroll piece 1e step 3).
 * OWNER     cb-people
 * RISK      money, privacy
 * OWNS      read(body, currency, paymentMinor) the body alone · judge(handle, entity, named, currency) the record · write(handle, entity, entryId, named, judged) · name(handle, entity, runId, body, currency) money already paid · seatGate(isOwner) who may at the event doors · doorGate at the money door
 * CALLED BY lib/books-staff-payment.js (a payment) · routes/books-pay-runs.js (POST /pay-runs/:id/money) · routes/books.js, books-events-batch.js, books-actions.js (the seat gate)
 * FLOW      run_id + people ──▶ read (422, all at once) ──▶ under the payment's lock: the run's lines, the live money rows ──▶ judge (409) ──▶ rows on the payment's own entry
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * A person is the shop's employee id, as the run's line carries it. A line known by name alone takes no money. A refusal names the row, never the person or an amount.
 */
const periodLib = require('./books-period');
const money = require('./pay-run-money');
const staff = require('./pay-run-staff');
const { diffMinor, signMinor } = require('./books-money-ops');
const { textOf } = require('./input-hygiene');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const stop = money.stop;

/** what is wrong with one row of `people`, from the body alone, added to `errors` as { field, code, detail } */
function rowErrors(errors, item, index, seen) {
  const at = 'people[' + index + ']', row = 'Row ' + (index + 1);
  const person = String((item && item.person) || '').trim().toLowerCase();
  if (!person) errors.push({ field: at + '.person', code: 'PERSON_MISSING', detail: row + ' names nobody.' });
  else if (seen.has(person)) errors.push({ field: at + '.person', code: 'PERSON_TWICE', detail: row + ' is the same person as an earlier row.' });
  seen.add(person);
  if (!item || !Number.isInteger(item.amount_minor) || signMinor(item.amount_minor) !== 1) errors.push({ field: at + '.amount_minor', code: 'AMOUNT_INVALID', detail: row + ' needs an amount above nothing.' });
}

/** → { run_id, people: [{ person, amount_minor }] }, null when the body names nobody; 422 with every fault of the body at once */
function read(body, currency, paymentMinor) {
  if (body.run_id === undefined && body.people === undefined) return null;
  const errors = [], list = Array.isArray(body.people) ? body.people : [], seen = new Set();
  if (!UUID.test(String(body.run_id || ''))) errors.push({ field: 'run_id', code: 'RUN_MISSING', detail: 'Say which pay run these people are on.' });
  if (!list.length) errors.push({ field: 'people', code: 'PEOPLE_MISSING', detail: 'Say who was paid and how much.' });
  list.forEach((item, index) => rowErrors(errors, item, index, seen));
  if (!errors.length && paymentMinor !== null) refuseAbove(errors, list, paymentMinor, currency);
  if (errors.length) throw Object.assign(periodLib.refuse(errors[0].detail + ' Nothing was posted.'), { status: 422, errors });
  return { run_id: String(body.run_id).toLowerCase(), people: list.map((item) => ({ person: String(item.person).trim().toLowerCase(), amount_minor: item.amount_minor })) };
}
function refuseAbove(errors, list, paymentMinor, currency) {
  const sum = money.totalOf(list, currency, (item) => item.amount_minor);
  if (signMinor(diffMinor(sum, paymentMinor, currency)) > 0) errors.push({ field: 'people', code: 'ABOVE_PAYMENT', detail: 'The people add up to more than the payment.' });
}

/** the run line a named person stands on, or the refusal that says why there is none */
function lineOf(lines, person, index) {
  const line = lines.find((one) => one.employee_id === person);
  if (line) return line;
  const field = 'people[' + index + '].person', row = 'Row ' + (index + 1);
  if (lines.some((one) => !one.employee_id && one.person_key === person)) throw stop('STAFF_PAYMENT_PERSON_NOT_LINKED', row + ' is not linked to a person, so no money can be put against them. Take the run back and enter it again with the person chosen. Nothing was posted.', field);
  throw stop('STAFF_PAYMENT_PERSON_NOT_ON_RUN', row + ' is not on that pay run. Nothing was posted.', field);
}

/** the record's judgement → [{ employee_id, person_key, amount_minor, currency, retain_until }]; each at most what the run still owes them */
async function judge(handle, entity, named, currency) {
  await money.needTables();
  const lines = await staff.linesOfRun(handle, entity, named.run_id);
  const rows = await money.ofRun(handle, entity, named.run_id);
  return named.people.map((one, index) => {
    const line = lineOf(lines, one.person, index);
    const had = money.figuresOf(rows, line.employee_id, currency);
    const owed = money.settle(Object.assign({ net_minor: line.net_minor }, had), currency).owed_minor;
    if (signMinor(diffMinor(one.amount_minor, owed, currency)) > 0) throw stop('STAFF_PAYMENT_ABOVE_RUN_OWED', 'Row ' + (index + 1) + ' is more than that pay run still owes them. Nothing was posted.', 'people[' + index + '].amount_minor');
    return { employee_id: line.employee_id, person_key: line.person_key, amount_minor: one.amount_minor, currency: line.currency, retain_until: line.retain_until };
  });
}

/** the payment's entry carries the rows of its people; `key` = the once-only key of a naming made after the entry */
async function write(handle, entity, entryId, named, judged, key) {
  await money.addRows(handle, entity, judged.map((row) => Object.assign({ entry_id: entryId, run_id: named.run_id, kind: 'paid', ledger_code: null, naming_key: key }, row)));
}

/**
 * money already paid → what this entry took off wages owed, in whole minor units; nil for a pay run, a reversal, an entry taken back or one that is not this shop's.
 * The entry is read by the books' one reader of an entry, and its lines on the account of the role are netted
 */
async function takenOffWages(handle, entity, entryId, ctx) {
  const entry = await require('./books-store').entry(handle, entity, entryId);
  if (!entry || entry.reverses_entry_id || entry.event_type === 'pay_run') return 0;
  if ((await handle.query(TAKEN_BACK, [entity, entryId])).rows.length) return 0;
  const chart = (await require('./books').chartOf(handle, entity)).chart;
  const owed = new Set(chart.filter((account) => account.role === ctx.role).map((account) => String(account.account_id)));
  return money.totalOf(entry.lines.filter((line) => owed.has(String(line.account_id))), ctx.currency, (line) => diffMinor(line.dr_minor, line.cr_minor, ctx.currency));
}
const TAKEN_BACK = 'SELECT 1 FROM journal_entry WHERE entity_id = $1 AND reverses_entry_id = $2 LIMIT 1';

const notFound = () => Object.assign(new Error('Not found'), { code: 'BOOKS_NOT_FOUND' });

/** POST /pay-runs/:run_id/money { payment_entry_id, people } → { ok, duplicate } · an unknown or foreign run or payment is the same 404 · role = the wages payable of the shop's pack */
async function name(handle, entity, runId, body, ctx) {
  const entryId = String(body.payment_entry_id || '');
  const named = read({ run_id: runId, people: body.people }, ctx.currency, null);
  await money.needTables();
  await money.lockRun(handle, entity, named.run_id);
  const paid = UUID.test(entryId) ? await takenOffWages(handle, entity, entryId, ctx) : 0;
  if (paid <= 0 || !(await staff.linesOfRun(handle, entity, named.run_id)).length) throw notFound();
  /* a second naming ADDS, up to what is left of the payment. The same press is counted once: its once-only key is kept on the rows, so it is known even when the once-only record of the request is gone */
  const rows = (await money.moneyRows(handle, entity, money.EVER)).filter((row) => row.entry_id === entryId);
  if (ctx.key !== 'entry' && rows.some((row) => row.run_id === named.run_id && row.naming_key === ctx.key)) return { ok: true, duplicate: true };
  const left = diffMinor(paid, money.totalOf(rows, ctx.currency, (row) => row.amount_minor), ctx.currency);
  const sum = money.totalOf(named.people, ctx.currency, (item) => item.amount_minor);
  if (signMinor(diffMinor(sum, left, ctx.currency)) > 0) throw stop('STAFF_PAYMENT_ABOVE_PAYMENT', 'The people add up to more than is left of that payment. Nothing was posted.', 'people');
  await write(handle, entity, entryId, named, await judge(handle, entity, named, ctx.currency), ctx.key);
  return { ok: true, duplicate: false };
}

/** the event bodies of a request (one, a batch's rows, or a prepared action's body), each by the ONE reading of its kind and fields */
function bodiesOf(body) {
  const { innerOf, kindOfBody } = require('./books-event-kind');
  const list = Array.isArray(body.events) ? body.events : [body.body && typeof body.body === 'object' ? body.body : body];
  return list.map((one) => ({ kind: kindOfBody(one), fields: Object.assign({}, one, innerOf(one)) }));
}

/** someone from outside the business: a firm on a grant (a firm's proposal is one), or an action prepared for a store that is not the caller's own */
function fromOutside(req) {
  const store = textOf(req.body && req.body.store_id, { field: 'store_id' });
  return !!req.acting_for_grant || (!!store && store !== String(require('../middleware/auth').entityOf(req)));
}

/** the event doors: naming people is for who may see pay inside the business (payDetailsGate), taking a run back (or entering it again in its place) is the owner's alone */
const SEAT_SAID = 'Who was paid is for the owner and the business’s own accountant.';
/** may this caller name who was paid: the pay seat, held inside the business */
const mayName = (req) => !!require('./pay-details').payDetailsGate(req) && !fromOutside(req);
const refuseSeat = (req, res) => require('./problem').problem(req, res, { status: 403, code: 'OWNER_ONLY', detail: SEAT_SAID, legacy: { error: SEAT_SAID, message: SEAT_SAID } });

/** the money door: it always names people, so the seat is asked before the body is read */
const doorGate = (req, res, next) => (mayName(req) ? next() : refuseSeat(req, res));

function seatGate(isOwner) {
  return (req, res, next) => {
    const sent = bodiesOf(req.body || {});
    const names = sent.some((one) => one.fields.run_id !== undefined || one.fields.people !== undefined);
    /* a run entered again in place of another takes that one back too */
    const takesBack = sent.some((one) => one.kind === 'pay_run_reverse' || (one.kind === 'pay_run' && one.fields.replaces !== undefined));
    if ((names && !mayName(req)) || (takesBack && !isOwner(req))) return refuseSeat(req, res);
    return next();
  };
}

module.exports = { read, judge, write, name, notFound, seatGate, doorGate };
