'use strict';
/**
 * tests/support/api-problem-books-pay-runs.cjs — the named scenes of the pay run's own door for the books sweep (tests/api-problem-books.test.cjs): one answer that goes through, and a payment or a run the shop does not have.
 * OWNS      rows(X, id) → the scenes, each played last so that no earlier recording moves
 * CALLED BY tests/api-problem-books.test.cjs
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
const ROUTE = 'POST /api/books/pay-runs/:run_id/money';

/** the stand-in database holds `paid` minor units on the payment asked about, and no line of any run */
const holding = (paid) => ({ sqlRows: (sql) => (/h\.event_type <> 'pay_run'/.test(sql) ? { rows: [{ minor: paid }], rowCount: 1 } : null) });
const switchedOn = { payrun: { needTables: async () => {} } };

function rows(X, id) {
  const body = { payment_entry_id: id, people: [{ person: id, amount_minor: 100 }], client_ref: 'sweep-pay-run' };
  return [
    X('pay-run-money-said', ROUTE, 200, { body, patch: { payrunPeople: { name: async () => ({ ok: true, duplicate: false }) } } }),
    X('pay-run-money-no-such-payment', ROUTE, 404, { body, setup: holding('0'), patch: switchedOn }),
    X('pay-run-money-no-such-run', ROUTE, 404, { body, setup: holding('10000'), patch: switchedOn })
  ].map((one) => Object.assign(one, { last: true }));
}

module.exports = { rows };
