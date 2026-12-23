'use strict';
/**
 * lib/pay-run-basis.js — the fingerprint of a worked pay run, so Post can tell the figures it works out now are the ones the person saw at Preview (people; payroll build S05, 23 Dec 2026).
 * OWNER     cb-people
 * RISK      money
 * OWNS      basisOf(payDate, extraPayPeriod, lines) → a 32-character text over the pay date and every person's id and minor-unit figures · refOf(entity, payDate, period, lines) → the run's own client_ref (the same figures, the same text)
 * CALLED BY lib/pay-calc-run.js (preview answers it) · lib/pay-run-post.js (Post compares it)
 * FLOW      worked lines ──▶ sorted by person ──▶ sha256 of the minor-unit figures ──▶ text
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ NO MONEY WORKED OUT HERE: only the minor-unit figures lib/pay-calc.js already gave are hashed. A refused line hashes its code, so a run with a refused line has a basis that changes when it is fixed.
 * ⭐ THE REF IS THE FIGURES: a recalculation that changes any amount is a NEW ref, so a second Post never replays a different run's entry; the same figures replay the same entry (accountant, 23 Dec).
 */
const crypto = require('crypto');

const FIGURES = ['gross_minor', 'withheld_minor', 'super_minor', 'net_minor'];
const hashOf = (parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);

/** one worked line as the stable row the hash reads: person, then its four minor-unit figures, or its refusal code */
const rowOf = (line) => [line.person_id].concat(line.refused ? ['refused', line.refused.code] : FIGURES.map((key) => line[key]));
const sortedRows = (lines) => lines.map(rowOf).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

const basisOf = (payDate, extraPayPeriod, lines) => hashOf([payDate, !!extraPayPeriod, sortedRows(lines)]);
const refOf = (entity, payDate, period, lines) => 'pc-' + hashOf([entity, payDate, period.period_from, period.period_to, sortedRows(lines)]);

module.exports = { basisOf, refOf };
