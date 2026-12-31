'use strict';
/**
 * lib/books-box-rows.js — W-40: the ledgers a return box lists beyond the chart's own roles: the ones the period's ROWS sit on for a role that exists only on rows.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      rowsForGap(pack, ledgerRows, opts) → the rows the gap check reads: on the cash basis the pack's one cash reader's rows (paid share), else the ledger rows
 *           withRowLedgers(listed, roles, rows, chart) → listed + { code, name } for each row of one of `roles` whose code is not listed yet
 *           returnBoxes(read, listed) → { marked, based, boxes }: the listed boxes split by ledger (books-return-split), the gap marked, the basis marked
 *           returnAnswer(base, parts) → the base with the period's parts and the engine's payable / refund / net / cite
 *           returnReply(form) → what GET /returns sends: the named keys; box 9 left out when PAYG is withheld (ACC-571)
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
  const unsplit = based.boxes.filter(isUnsplit).map((box) => box.code);
  if (!unsplit.length) return { marked, based, boxes: based.boxes };
  const boxes = based.boxes.map((box) => (isUnsplit(box) ? Object.assign({}, box, { accounts: [], accounts_n: null, accounts_more_n: null, accounts_more_amount_minor: null, accounts_more_tax_minor: null }) : box));
  return { marked: Object.assign({}, marked, { notes: (marked.notes || []).concat([unsplitNote(unsplit)]) }), based, boxes };
}
/** a box the pack lists ledgers for (accounts_n above 0) whose lines do not add up to it: a box the pack builds from other boxes lists no ledger, so it never lands here */
const isUnsplit = (box) => box.split_ok === false && box.accounts_n > 0;
/** one plain sentence for the boxes shown without their lines: only what is known (two readings disagree), never that the box is right */
const unsplitNote = (codes) => 'The breakdown by account does not add up to ' + (codes.length > 1 ? 'boxes ' + codes.slice(0, -1).join(', ') + ' and ' + codes[codes.length - 1] : 'box ' + codes[0]) + ', so it is not shown. The amount in each box is not changed by this.'; /* P1-CLOSE-1217 (rewalk N2): ONE sentence for all the boxes, never the same sentence once per box */
/** the return's answer: the base, the period's parts and the engine's own payable / refund / net / cite (copied, never recomputed) */
function returnAnswer(base, parts) {
  const { filed } = parts;
  return Object.assign(base, { asked: parts.asked, periods: parts.periods, period: parts.period, stage: parts.stage, boxes: parts.boxes, payable_minor: filed.payable_minor, refund_minor: filed.refund_minor, net_minor: filed.net_minor, notes: parts.notes, cite: filed.cite }, typeof filed.total_payable_minor === 'number' ? { payg_payable_minor: filed.payg_payable_minor, total_payable_minor: filed.total_payable_minor } : {}, parts.moved_in ? { moved_in: parts.moved_in } : {}); /* W-32 (AU 1.0.8): what the BAS owes beside GST; read by books-remit-heads.basDue */
}
/** ACC-571: the boxes the reply sends. With PAYG withheld, box 9 (the GST alone) reads as the amount to pay, so it is left out; total_payable_minor carries the whole amount. labels['9'] and net_minor are not touched. */
const sentBoxes = (form) => (require('./books-money-ops').signMinor(form.payg_payable_minor, { blank: 'zero' }) > 0 && Array.isArray(form.boxes) ? form.boxes.filter((box) => String(box.code) !== '9') : form.boxes); /* blank is zero: a return without the member (another country) withholds nothing */
/** GET /returns: the answer the route sends, every key the pack's return can carry named (S34: the output allow-list); a key this return does not carry is undefined and JSON leaves it out */
function returnReply(form) {
  const keys = ['currency', 'pack', 'form', 'name', 'short', 'authority', 'portal', 'prepared', 'asked', 'needs', 'needs_code', 'why', 'periods', 'period', 'stage', 'moved_in', 'boxes', 'payable_minor', 'refund_minor', 'net_minor', 'notes', 'cite', 'unsupported_input', 'credit_waiting', 'tax_basis', 'cash_waiting', 'late_empty', 'links_waiting', 'reconciliation', 'closed_state', 'needs_answer', 'outside_words', 'emirates', 'staggers', 'period_choices', 'payg_payable_minor', 'total_payable_minor'];
  return Object.fromEntries(keys.map((key) => [key, key === 'boxes' ? sentBoxes(form) : form[key]]));
}
module.exports = { withRowLedgers, returnBoxes, returnAnswer, returnReply, rowsForGap, unsplitNote };
