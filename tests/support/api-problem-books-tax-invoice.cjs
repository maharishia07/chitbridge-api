'use strict';
/**
 * tests/support/api-problem-books-tax-invoice.cjs — the sweep's real scenes for POST /api/books/tax-invoice/confirm (FW5-02): the 200 answers and the 400 and 422 refusals the generated worlds cannot reach.
 *
 * OWNS      the scenario rows only; the route's gates, contract check and answer filter run for real, the library's answer stands in (its own proof is tests/fw5-02-tax-invoice-not-asked.test.cjs).
 * CALLED BY tests/api-problem-books.test.cjs (BOX_ROWS), which records them and writes the output_allowlist row of docs/contracts/api-hardening-evidence-areas.json with --write.
 * FLOW      X(id, route, status, extra) rows → patch taxmark.confirmFor → real route → 200 { confirmed, skipped, said } → recording → allow-list evidence
 * CARD      28-platform-and-operations/api-standard
 */
const ROUTE = 'POST /api/books/tax-invoice/confirm';
/** one flagged purchase is confirmed; the same press again marks nothing (it left the flag) */
const rows = (X, entry) => [
  X('tax-invoice-confirmed', ROUTE, 200, { body: { entry_ids: [entry] }, patch: { taxmark: { confirmFor: async () => ({ confirmed: 1, skipped: 0, said: null }) } } }),
  X('tax-invoice-already-confirmed', ROUTE, 200, { body: { entry_ids: [entry] }, patch: { taxmark: { confirmFor: async () => ({ confirmed: 0, skipped: 1, said: null }) } } }),
  X('tax-invoice-bad-date', ROUTE, 400, { body: { all: true, from: '31-12-2026' } }), /* a range's date that is not a date: the books' own date refusal, nothing read */
  X('tax-invoice-unknown-key', ROUTE, 422, { body: { entry_ids: [entry], tick: true } }) /* a key the door does not take: refused by the contract check, nothing marked */
];
module.exports = { rows };
