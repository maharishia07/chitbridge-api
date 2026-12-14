'use strict';
/**
 * lib/books-box-rows.js — W-40: the ledgers a return box lists beyond the chart's own roles: the ones the period's ROWS sit on for a role that exists only on rows.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      rowsForGap(pack, ledgerRows, opts) → the rows the gap check reads: on the cash basis the pack's one cash reader's rows (paid share), else the ledger rows
 *           withRowLedgers(listed, roles, rows, chart) → listed + { code, name } for each row of one of `roles` whose code is not listed yet
 *           returnBoxes(read, listed) → { marked, based, boxes }: the listed boxes split by ledger (books-return-split), the gap marked, the basis marked
 *           returnAnswer(base, parts) → the base with the period's parts and the engine's payable / refund / net / cite
 * CALLED BY lib/books-period.boxesOf (the ONE lister of a box's ledgers), lib/books-period.taxReturn (returnBoxes)
 * FLOW      the box's chart ledgers (by role) ──▶ + the ledgers of the rows the engine read the box from (AU G1's sales_taxed_other: GST-taxed income on Sundry income, books-period-taxed) ──▶ splitBoxes reads each ledger's figure from the engine
 * CARD      14-accounting/README
 * ⭐ ONE READER: the drill lists the same rows the box was read from; it never sums anything itself (a mismatch is shown by split_ok, never recomputed).
 */
/** `listed` plus the ledgers of the rows whose role is one of `roles` and whose code is not in it yet (the name from the row, else the chart's, else the code) */
function withRowLedgers(listed, roles, rows, chart) {
  const out = listed.slice();
  (rows || []).forEach((row) => {
    if (roles.indexOf(row.role) < 0 || out.some((item) => item.code === String(row.code))) return;
    const named = (chart || []).find((item) => String(item.code) === String(row.code));
    out.push({ code: String(row.code), name: row.name || (named && named.name) || String(row.code) });
  });
  return out;
}
/**
 * the rows the gap check reads its taxable base from: on the CASH basis the ones the pack's ONE cash reader (returns.basis.read, the same call gst-returns.packReturn_ makes for the boxes) attributes to the period, so a sale is counted when it is PAID, as the tax in 1A is; every other return reads the raw ledger rows.
 * Without it a cash-basis shop with an unpaid invoice was told 'tax short' (the Sales ledger holds every raised invoice, the tax box only the paid share). A refusal of the reader leaves the raw rows (the return itself then refuses in words).
 */
function rowsForGap(pack, ledgerRows, opts) {
  var rule = opts && opts.basis === 'cash' && pack && pack.returns && pack.returns.basis;
  var cash = rule && typeof rule.read === 'function' ? rule.read(ledgerRows, opts.cash) : null;
  return cash && cash.ok && Array.isArray(cash.rows) ? cash.rows : ledgerRows;
}
/** the form's boxes as the return shows them: split by ledger, the gap marked (FW-32: taxable sales x the pack's rate against the tax collected), then each box's basis (RW2-04: one note says why it changed) */
function returnBoxes(read, listed) {
  const { pack, period, ledgerRows, opts, currency, need } = read;
  const split = require('./books-return-split').splitBoxes(require('./gst-returns').returnFor, pack, period.period, ledgerRows, opts, listed, currency);
  const marked = require('./books-return-gst-gap').markGap(pack, rowsForGap(pack, ledgerRows, opts), split, currency, need);
  const based = require('./books-return-basis').markBasis(pack, period.period, marked.boxes);
  const unsplit = based.boxes.filter((box) => box.split_ok === false).map((box) => box.code);
  if (!unsplit.length) return { marked, based, boxes: based.boxes };
  const boxes = based.boxes.map((box) => (box.split_ok === false ? Object.assign({}, box, { accounts: [], accounts_n: 0, accounts_more_n: 0, accounts_more_amount_minor: null, accounts_more_tax_minor: null }) : box));
  return { marked: Object.assign({}, marked, { notes: (marked.notes || []).concat([unsplitNote(unsplit)]) }), based, boxes };
}
/** a box whose ledger lines do not add up to it shows no lines, and says so in the return's notes: the box is the engine's one reading of all the rows, the lines were each read apart (never forced to fit) */
const unsplitNote = (codes) => 'The breakdown by account is not available for ' + codes.join(', ') + ' yet. The box is right.';
/** the return's answer: the base, the period's parts and the engine's own payable / refund / net / cite (copied, never recomputed) */
function returnAnswer(base, parts) {
  const { filed } = parts;
  return Object.assign(base, { asked: parts.asked, periods: parts.periods, period: parts.period, stage: parts.stage, boxes: parts.boxes, payable_minor: filed.payable_minor, refund_minor: filed.refund_minor, net_minor: filed.net_minor, notes: parts.notes, cite: filed.cite }, typeof filed.total_payable_minor === 'number' ? { payg_payable_minor: filed.payg_payable_minor, total_payable_minor: filed.total_payable_minor } : {}); /* W-32 (AU 1.0.8): what the BAS owes beside GST; read by books-remit-heads.basDue */
}
/** GET /returns: the answer the route sends, every key the pack's return can carry named (S34: the output allow-list); a key this return does not carry is undefined and JSON leaves it out */
function returnReply(form) {
  const keys = ['currency', 'pack', 'form', 'name', 'short', 'authority', 'portal', 'prepared', 'asked', 'needs', 'needs_code', 'why', 'periods', 'period', 'boxes', 'payable_minor', 'refund_minor', 'net_minor', 'notes', 'cite', 'unsupported_input', 'credit_waiting', 'needs_answer', 'emirates', 'staggers', 'period_choices', 'payg_payable_minor', 'total_payable_minor'];
  return Object.fromEntries(keys.map((key) => [key, form[key]]));
}
module.exports = { withRowLedgers, returnBoxes, returnAnswer, returnReply, rowsForGap };
