'use strict';
/**
 * tests/support/api-problem-books-pay-runs.cjs — the named scenes of the pay run's own doors for the books sweep (tests/api-problem-books.test.cjs): the past runs read, one naming that goes through, and the refusals and failures of both.
 * OWNS      rows(X, id) → the scenes, each played last so that no earlier recording moves
 * CALLED BY tests/api-problem-books.test.cjs
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
const ROUTE = 'POST /api/books/pay-runs/:run_id/money';
const LIST = 'GET /api/books/pay-runs';

/** the stand-in database holds `paid` minor units on the payment asked about, and no line of any run */
const holding = (paid) => ({ sqlRows: (sql) => (/h\.event_type <> 'pay_run'/.test(sql) ? { rows: [{ minor: paid }], rowCount: 1 } : null) });
const switchedOn = { payrun: { needTables: async () => {} } };
const above = async () => { throw require('../../lib/pay-run-money').stop('STAFF_PAYMENT_ABOVE_PAYMENT', 'The people add up to more than is left of that payment. Nothing was posted.', 'people'); };
const twoMoneys = async () => { throw require('../../lib/pay-run-money').stop('MONEY_CURRENCY_MISMATCH', 'These amounts are in different moneys, so nothing was added together or saved.', 'people'); };

/** one past run with one made-up person, as the list answers it */
const aRun = (id) => ({ run_id: id, entry_id: id, entry_no: 'PAY/1', pay_day: '2026-12-11', period_from: null, period_to: null, net_minor: 100, paid_minor: 0, advance_minor: 0, owed_minor: 100, unnamed_minor: 0,
  people: [{ person: id, name: 'Kit Lowen', net_minor: 100, paid_minor: 0, owed_minor: 100, advance_minor: 0 }] });

function rows(X, id) {
  const body = { payment_entry_id: id, people: [{ person: id, amount_minor: 100 }], client_ref: 'sweep-pay-run' };
  const listed = { payrunList: { list: async () => ({ runs: [aRun(id)], total: 1 }) } };
  return [
    X('pay-run-money-said', ROUTE, 200, { body, patch: { payrunPeople: { name: async () => ({ ok: true, duplicate: false }) } }, inWorlds: switchedOn }),
    X('pay-run-money-no-such-payment', ROUTE, 404, { body, setup: holding('0'), patch: switchedOn }),
    X('pay-run-money-no-such-run', ROUTE, 404, { body, setup: holding('10000'), patch: switchedOn }),
    X('pay-run-money-above-payment', ROUTE, 409, { body, patch: { payrunPeople: { name: above } } }),
    X('pay-run-money-db-fails', ROUTE, 500, { body, setup: { db: 'fail' } }),
    X('pay-runs-read', LIST, 200, { patch: listed }),
    X('pay-runs-not-an-id', LIST, 422, { url: '/api/books/pay-runs?person=nope' }),
    X('pay-runs-two-moneys', LIST, 409, { patch: { payrunList: { list: twoMoneys } } })
  ].map((one) => Object.assign(one, { last: true }));
}

module.exports = { rows };
