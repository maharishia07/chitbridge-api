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

/**
 * bridgeOf → { reconciliation } for a ledger return, or {} when the pack has no ledger return net.
 * given = { pack, period, currency, booksNet, net_minor, position (the return's own standing at the period's end), asOfDay, onCash }
 */
async function bridgeOf(handle, entity, shop, given) {
  const { pack, period, currency } = given;
  if (given.net_minor == null) return {};
  const before = Books.addDays(period.start, -1), asOfDay = given.asOfDay;
  const end = await pendingAt(handle, entity, shop, pack, period.end, asOfDay, currency);
  const start = await pendingAt(handle, entity, shop, pack, before, asOfDay, currency);
  const onCash = !!end.cash, zero = { sales: 0, purchases: 0 };
  const lastEnd = end.cash || zero, lastStart = start.cash || zero;
  const move = (a, b) => MoneyOps.diffMinor(a, b, currency);
  const waitEnd = onCash ? Waits.waitingAt(end.position, period.end) : Waits.holdBackAt(end.position, period.end),
    waitStart = onCash ? Waits.waitingAt(start.position, before) : Waits.holdBackAt(start.position, before);
  const salesUnpaid = move(lastEnd.sales, lastStart.sales), purchasesPending = move(lastEnd.purchases, lastStart.purchases), waiting = move(waitEnd, waitStart);
  const lines = [];
  if (onCash) {
    lines.push({ code: 'sales_not_yet_paid', label: 'GST on sales invoiced but not yet paid', amount_minor: move(0, salesUnpaid), cite: citeOf(pack, 'R1') });
    lines.push({ code: 'bills_not_yet_paid', label: 'GST on purchases not yet paid (or claimed in a later period)', amount_minor: move(purchasesPending, waiting), cite: citeOf(pack, 'R2') });
  }
  if (Waits.ruleOf(pack)) lines.push({ code: 'credit_waiting', label: 'GST on purchases that wait for a tax invoice', amount_minor: waiting, cite: pack.returns.creditWaits.cite || null });
  const total = MoneyOps.sumMinor(lines, currency, (line) => line.amount_minor), unexplained = move(given.net_minor, MoneyOps.addMinor(given.booksNet, total, currency));
  return { reconciliation: { currency, basis: onCash ? 'cash' : 'accrual', period: period.period || null, books_net_minor: given.booksNet, lines, bas_net_minor: given.net_minor, unexplained_minor: unexplained, ties: MoneyOps.isZeroMinor(unexplained) } };
}

module.exports = { booksNetOf, bridgeOf, headsOf };
