/**
 * books-return-bridge.js — "why the return's GST differs from the GST in the books": the bridge, as ONE block on a return's answer (BAS-BRIDGE, 17 Dec 2026, value-check found BAS 735.91 vs books 114.21).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      booksNetOf(pack, rows, currency) · bridgeOf(handle, entity, shop, given) → { reconciliation } (carried totals side by side; no figure of the return moves)
 * CALLED BY lib/books-period.taxReturn (booksNet before the credit-waits re-tag, the block after the boxes are built)
 * FLOW      posted tax ledgers (period movement) ──▶ books_net ──▶ + lines (what the books hold that the return does not, and the reverse) ──▶ the return's own net_minor
 * CARD      14-accounting/README
 *
 * ⭐ ONE CALCULATION, THREE CARRIED TOTALS. books_net is the posted tax ledgers' movement (read from the rows BEFORE the credit-waits re-tag); bas_net is the engine's own net_minor; each timing line is the DIFFERENCE of
 *   two readings of the SAME existing reader (books-return-tax-basis.pendingFor, the GST the cash basis has not yet attributed, as at the period's last day and the day before it; books-credit-waits.holdBackAt /
 *   waitingAt for the credits that wait). Nothing is recomputed here: lines = pending(end) − pending(start − 1). `unexplained_minor` = bas_net − (books_net + lines): when it is not 0 the block says so and `ties` is false,
 *   it is never forced to zero.
 * ⚠️ NO LAW HERE: the cite of each line is the pack's own rule row (pack.returns.basis.rules R1 s 29-5, R2 s 29-10 on AU; pack.returns.creditWaits), or null. A pack with neither rule gets lines of 0.
 * SIGN: every line is the amount that is ADDED to books_net to reach bas_net (positive = more GST to pay on the return than the books show).
 */
'use strict';
const MoneyOps = require('./books-money-ops');
const Books = require('./books');
const Waits = require('./books-credit-waits');
const TaxBasis = require('./books-return-tax-basis');

/** the pack's tax heads with their output and input ledger roles (the same reading headsOf in books-period makes) */
const headsOf = (pack) => (pack.taxHeads || []).map((head) => Object.assign({ head }, (pack.taxLedgers && pack.taxLedgers[head]) || {}));

/** the posted GST of the period as the books hold it: output tax (credit less debit) less input tax (debit less credit), by the pack's own tax roles → minor. Call BEFORE the credit-waits re-tag moves rows. */
function booksNetOf(pack, rows, currency) {
  const roles = new Set();
  headsOf(pack).forEach((item) => [item.output, item.input].filter((role) => typeof role === 'string').forEach((role) => roles.add(role)));
  const mine = (rows || []).filter((row) => roles.has(row.role));
  return MoneyOps.diffMinor(MoneyOps.sumMinor(mine, currency, (row) => row.cr_minor), MoneyOps.sumMinor(mine, currency, (row) => row.dr_minor), currency);
}

/** the GST the cash basis has not attributed as at a day, summed over the heads → { sales, purchases } | null when the shop is not on cash that day (or its pack cannot read it) */
async function pendingAt(handle, entity, shop, pack, day, asOfDay, currency) {
  const position = await Waits.positionAt(handle, entity, shop, pack, { end: day }, undefined, asOfDay);
  const found = await TaxBasis.pendingFor(handle, entity, pack, headsOf(pack), day, position);
  if (!found || found.refusal) return { position, cash: null };
  const heads = headsOf(pack).map((item) => item.head);
  return { position, cash: { sales: MoneyOps.sumMinor(heads, currency, (head) => found.output[head] || 0), purchases: MoneyOps.sumMinor(heads, currency, (head) => found.input[head] || 0) } };
}

/** the one cite a line carries: the pack's own rule row, or null */
const citeOf = (pack, id) => {
  const rule = pack.returns && pack.returns.basis && pack.returns.basis.rules && pack.returns.basis.rules[id];
  return rule && rule.cite ? rule.cite : null;
};

/** what each reading of a day holds: the GST not yet attributed (cash only) and the credit that waits for a tax invoice, both as at the day */
async function readingAt(handle, entity, shop, given, day) {
  const { pack, currency } = given;
  const found = await pendingAt(handle, entity, shop, pack, day, given.asOfDay, currency), onCash = !!found.cash;
  return { onCash, sales: onCash ? found.cash.sales : 0, purchases: onCash ? found.cash.purchases : 0, waiting: onCash ? Waits.waitingAt(found.position, day) : Waits.holdBackAt(found.position, day) };
}

/** the lines of the bridge from the two readings: what is added to the books' GST to reach the return's (cash lines only on a cash period) */
function linesOf(pack, currency, end, start) {
  const move = (a, b) => MoneyOps.diffMinor(a, b, currency), waiting = move(end.waiting, start.waiting), lines = [];
  if (end.onCash) {
    lines.push({ code: 'sales_not_yet_paid', label: 'Tax on sales invoiced but not yet paid', amount_minor: move(0, move(end.sales, start.sales)), cite: citeOf(pack, 'R1') });
    lines.push({ code: 'bills_not_yet_paid', label: 'Tax on purchases not yet paid (or claimed in a later period)', amount_minor: move(move(end.purchases, start.purchases), waiting), cite: citeOf(pack, 'R2') });
  }
  if (Waits.ruleOf(pack)) lines.push({ code: 'credit_waiting', label: 'Tax on purchases that wait for a tax invoice', amount_minor: waiting, cite: pack.returns.creditWaits.cite || null });
  return lines;
}

/**
 * bridgeOf → { reconciliation } for a ledger return, or {} when the return carries no net.
 * given = { pack, period, currency, booksNet, net_minor, asOfDay }
 */
async function bridgeOf(handle, entity, shop, given) {
  if (given.net_minor == null) return {};
  const { pack, period, currency } = given, before = Books.addDays(period.start, -1);
  const end = await readingAt(handle, entity, shop, given, period.end), start = await readingAt(handle, entity, shop, given, before);
  const lines = linesOf(pack, currency, end, start), total = MoneyOps.sumMinor(lines, currency, (line) => line.amount_minor);
  const unexplained = MoneyOps.diffMinor(given.net_minor, MoneyOps.addMinor(given.booksNet, total, currency), currency);
  return { reconciliation: { currency, basis: end.onCash ? 'cash' : 'accrual', period: period.period || null, books_net_minor: given.booksNet, lines, bas_net_minor: given.net_minor, unexplained_minor: unexplained, ties: MoneyOps.isZeroMinor(unexplained) } };
}

module.exports = { booksNetOf, bridgeOf, headsOf };
