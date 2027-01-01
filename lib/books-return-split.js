/**
 * books-return-split.js — what each ledger adds to a return's box (ACC-357, W15-103b): "6 ledgers ▸" opens a panel, one line per ledger with ITS amount for the period.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      isZeroLine · splitBoxes(returnFor, pack, period, rows, opts, boxes) → boxes with `accounts` sorted largest first, each { code, name, amount_minor, tax_minor }, cut to the top TOP, with accounts_n · accounts_more_n · accounts_more_amount_minor · accounts_more_tax_minor (what the cut ledgers add: shown + this = the box) · split_ok
 * CALLED BY lib/books-period.taxReturn
 * CARD      14-accounting/README
 * ⭐ ONE CALCULATION: a ledger's figure is the ENGINE's own box answer (gst-returns.returnFor) over that ledger's rows alone — no formula here. `split_ok` compares two CARRIED totals (the ledgers' sum against the box) and says so; it never recomputes the box.
 */
'use strict';
const TOP = 10; /* the panel shows ten, then "and n more": a shop with hundreds of ledgers is never sent whole */

/** a line that holds no amount and no tax (an absent figure counts as none) */
const isZeroLine = (line) => [line.amount_minor, line.tax_minor].every((value) => value == null || require('./books-money-ops').isZeroMinor(value));
const sizeOf = (item) => Math.abs(Number(item.amount_minor != null ? item.amount_minor : item.tax_minor || 0));
const sumOf = (list, key, currency) => require('./books-money-ops').sumMinor(list, currency, (item) => item[key]); /* the engine's plusMoney, in the return's currency (CUR-1) */

/** every ledger the box lists adds nothing (cash basis): no lines. It ties exactly when the box itself is 0 (nothing paid yet, an empty month): no count and no note; a box holding an amount no ledger explains stays split_ok false with the count, and the note says so */
const noneAdds = (box, ties) => Object.assign({}, box, { accounts: [], accounts_n: ties ? 0 : box.accounts.length, accounts_more_n: 0, accounts_more_amount_minor: null, accounts_more_tax_minor: null, split_ok: ties });

/**
 * SPEED (returns-speed-1218): the documents that can add a row to ONE ledger: a row the cash reader attributes carries the ledger code of a line of its own document, so a document with no line on this ledger adds nothing to it and is not handed to the reader again
 * (it read every document of the book once per ledger). A line with no code keeps its document in; what is not a list of documents is passed on unchanged. The documents that stay are whole, so every share and held flag is read as before.
 */
function documentsOn(documents, code) {
  if (!Array.isArray(documents)) return documents;
  return documents.filter((doc) => !doc || !Array.isArray(doc.lines) || doc.lines.some((line) => line.code == null || String(line.code) === code));
}

/** the ledgers behind each box of a return: one line per ledger, largest first, the top few and "and n more" (see the header) */
function splitBoxes(returnFor, pack, period, rows, opts, boxes, currency) {
  const cash = !!(opts && opts.cash); /* the cash basis: a ledger that adds nothing is not listed */
  const codes = new Set();
  boxes.forEach((box) => box.accounts.forEach((item) => codes.add(String(item.code))));
  const answers = new Map();
  codes.forEach((code) => {
    const ledgerOpts = opts && opts.cash ? Object.assign({}, opts, { cash: Object.assign({}, opts.cash, { only_code: code, documents: documentsOn(opts.cash.documents, code) }) }) : opts; /* the cash reader keeps THIS ledger's document rows only (reg-au-v106 merge onlyCode) */
    const filed = returnFor(pack, period, rows.filter((row) => String(row.code) === code), ledgerOpts);
    answers.set(code, filed && filed.ok ? filed.boxes : []);
  });
  return boxes.map((box) => {
    const all = box.accounts
      .map((item) => {
        const mine = (answers.get(String(item.code)) || []).find((x) => x.code === box.code) || {};
        return { code: item.code, name: item.name, amount_minor: mine.amount_minor == null ? null : mine.amount_minor, tax_minor: mine.tax_minor == null ? null : mine.tax_minor };
      })
      .filter((line) => !cash || !isZeroLine(line)) /* on the cash basis a ledger that adds nothing to the box is not listed (the BAS and Xero breakdowns list no zero rows); on accrual a zero ledger the form names stays (Box 14 lists all three VAT ledgers) */
      .sort((a, b) => sizeOf(b) - sizeOf(a) || String(a.code).localeCompare(String(b.code)));
    const same = (key) => box[key] == null || sumOf(all, key, currency) === box[key]; /* the box's carried figure against the lines' carried sum: ONE comparison for every branch */
    if (cash && box.accounts.length && !all.length) return noneAdds(box, same('amount_minor') && same('tax_minor'));
    const leftOut = all.slice(TOP); /* the ledgers behind "and n more": their own sum, so the shown lines + this line = the box (net-gross #5), never a count alone */
    return Object.assign({}, box, { accounts: all.slice(0, TOP), accounts_n: all.length, accounts_more_n: leftOut.length, accounts_more_amount_minor: leftOut.length && box.amount_minor != null ? sumOf(leftOut, 'amount_minor', currency) : null, accounts_more_tax_minor: leftOut.length && box.tax_minor != null ? sumOf(leftOut, 'tax_minor', currency) : null, split_ok: same('amount_minor') && same('tax_minor') });
  });
}

module.exports = { splitBoxes, documentsOn, sumOf, TOP };
