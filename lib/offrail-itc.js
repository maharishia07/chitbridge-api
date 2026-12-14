/**
 * lib/offrail-itc.js — V-F-07 (walk V) + L1-HC4: THE OFF-RAIL PURCHASES' INPUT TAX, AND ITS TAKE-BACK, AS RETURN ENTRIES.
 * OWNER     cb-accounting
 * RISK      money
 * FLOW      the month ledger rows -> the posted tax heads of the off-rail purchases (+ what a reversal posted this month took back) -> one received-purchase entry and, when something was taken back, one credit-note entry for the return
 * OWNS      reading the input tax the month's off-rail purchases posted (POST /api/books/events: an expense with a bill, the bank sheet's input_tax_minor; they have NO chit) and giving it to
 *           the month's ledger as ONE received purchase, so GSTR-3B 4(A)(5) and /api/tax/ledger agree with the books (they said 0 beside Input IGST 180.00). Nothing is computed here: the
 *           posted lines are read (postedByRole); a blocked credit posted to cost, so it is not in them. The entry is flagged expense_itc, as ACC-269's (no lines; gstr3b adds it by head).
 *           L1-HC4: the same query reads the TAKE-BACK (`back`): the input tax a reversal posted INSIDE the month took away from an entry posted BEFORE it (a typed purchase, or an expense chit's entry named by
 *           the caller). It becomes ONE credit-note entry (expense_itc, side itc_cn) that tax-lines.expenseBackOf hands the engine as an ITC reversal: GSTR-3B 4(B)(2) (Circular 170/02/2022-GST para 4.3(C)).
 *           A filed month is never rewritten: the month the original was posted in still holds it, the reversal's month takes it back.
 * CALLED BY lib/tax-copy.js ledgerFor (the one reader of the month's rows).
 * CARD      14-accounting/gst-returns
 */
'use strict';
const { withEntity } = require('../db');
const { fromMinor } = require('./books-cashflow'); // the api's one minor -> major
const { sumMinor, signMinor, isZeroMinor } = require('./books-money-ops'); // the books' one sum and one sign test over minor units
const { moneyWords } = require('./money-words'); // the one way an amount is written in words

/**
 * the input tax the month's off-rail purchases posted, in ONE query, by input ROLE, for [from, to) ('YYYY-MM-DD'):
 *   minor = sum (dr - cr) of the unreversed `ev:expense:` entries' lines posted in the range (a reversal posted before `to` takes the entry away; a later one does not: a filed month stays as filed)
 *   back  = sum (cr - dr) of the lines of REVERSAL entries posted in the range whose original was posted BEFORE `from` and is a typed purchase (`ev:expense:`) or one of `chitIds`' entries (`chit:<id>`):
 *           what the books took away from an earlier month. A reversal of a reversal is refused by the books, so there is no such clause. A reversal in the original's own month nets (minor) and is not `back`.
 * → { <role>: { minor, back } } (minor-unit integers; a role with neither is absent).
 */
async function postedByRole(db, shopId, roles, from, to, chitIds) {
  const dayText = (alias) => `to_char(${alias}.posting_date, 'YYYY-MM-DD')`;
  const found = await db.query(
    `SELECT a.role, COALESCE(SUM(l.dr_minor - l.cr_minor) FILTER (WHERE x.reverses_entry_id IS NULL AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = x.entity_id AND r.reverses_entry_id = x.entry_id AND ${dayText('r')} < $4)), 0) AS minor,
            COALESCE(SUM(l.cr_minor - l.dr_minor) FILTER (WHERE x.reverses_entry_id IS NOT NULL AND ${dayText('o')} < $3), 0) AS back
       FROM journal_entry x JOIN journal_line l ON l.entry_id = x.entry_id AND l.entity_id = x.entity_id JOIN ledger_account a ON a.account_id = l.account_id
       LEFT JOIN journal_entry o ON o.entity_id = x.entity_id AND o.entry_id = x.reverses_entry_id
      WHERE x.entity_id = $1 AND a.role = ANY($2::text[]) AND ${dayText('x')} >= $3 AND ${dayText('x')} < $4
        AND ((x.reverses_entry_id IS NULL AND x.source_ref LIKE 'ev:expense:%') OR (x.reverses_entry_id IS NOT NULL AND (o.source_ref LIKE 'ev:expense:%' OR substring(o.source_ref from '^chit:([0-9a-f-]{36})') = ANY($5::text[]))))
      GROUP BY 1`,
    [shopId, roles, from, to, (chitIds || []).map(String)]
  );
  const out = {};
  found.rows.forEach((row) => {
    const figures = { minor: Number(row.minor || 0), back: Number(row.back || 0) };
    if (!isZeroMinor(figures.minor) || !isZeroMinor(figures.back)) out[row.role] = figures; /* a head with a take-back only is kept: it is the whole of that head's month */
  });
  return out;
}
/** the pack's input-tax ledger roles by head (the pack's taxLedgers[head].input) */
const rolesOf = (pack) => ['cgst', 'sgst', 'igst', 'cess'].filter((head) => (pack.taxLedgers[head] || {}).input).map((head) => ({ head, role: pack.taxLedgers[head].input }));
const HEADS = ['cgst', 'sgst', 'igst', 'cess'];
/** the heads' minor amounts added, in the pack's currency (the books' one sum) */
const totalMinor = (byHead, currency) => sumMinor(HEADS, currency, (head) => byHead[head]);
/** a figure when it is a credit, else 0: a net debit posted by a typed entry is no purchase and a net credit no take-back */
const creditOf = (figure) => (signMinor(figure) > 0 ? figure : 0);

/** the heads in words ('IGST ₹180.00'), for the month's `reversed` list: each amount written by the one money-words formatter */
const headWords = (byHead, currency) => ['igst', 'cgst', 'sgst', 'cess'].filter((head) => !isZeroMinor(byHead[head])).map((head) => head.toUpperCase() + ' ' + moneyWords(byHead[head], currency)).join(', ');
/** the received entry the ledger reads: no lines, the posted heads in ValDtls; the take-back has purpose 'credit_note' (the ledger subtracts a credit note from the input credit) */
function entryOf(pack, shopParty, month, span, byHead, back) {
  const id = (back ? 'offrail-back-' : 'offrail-') + month;
  const invoice = { currency: pack.currency, DocDtls: { Typ: back ? 'CRN' : 'INV', No: id }, ValDtls: { AssVal: 0, CgstVal: fromMinor(byHead.cgst, pack.currency), SgstVal: fromMinor(byHead.sgst, pack.currency), IgstVal: fromMinor(byHead.igst, pack.currency), CesVal: fromMinor(byHead.cess, pack.currency) }, ItemList: [] };
  const supplier = { LglNm: back ? 'Purchases entered in the books and reversed' : 'Purchases and expenses entered in the books', RegType: 'regular', Country: shopParty && shopParty.Country, entity_id: null };
  const own = { chit_id: id, direction: 'received', sells: false, me: shopParty, seller: supplier, invoice, provisional: false, expense_itc: true, day: span.from, period_of_record: month, prior_period: null };
  return back ? Object.assign(own, { purpose: 'credit_note', doc_no: 'CN-' + id }) : own;
}
/** the month's `reversed` item for the take-back, in the chit path's shape (tax-copy-words reversedGap): said in words, never netted in silence */
const backItem = (month, byHead, currency) => ({
  chit_id: 'offrail-back-' + month,
  kind: 'reversed_after_filed',
  credit_note: true,
  month,
  words: 'Purchases entered in the books in an earlier month were reversed in ' + month + ': ' + headWords(byHead, currency) + ' of input tax comes off in this return (table 4(B)(2)). The earlier month still holds them as filed and is not reopened.'
});

/**
 * entriesOf(pack, shopId, month, span, shopParty, chitIds) → [] or [the purchases entry] and/or [the take-back entry]: `pack` is the country pack that reads input tax from the books (tax-copy.expenseItcPack; null = none, so []),
 * `span` { from, to } the month's days ('YYYY-MM-DD', `to` exclusive), `shopParty` the shop as a party, `chitIds` the expense chits an earlier month held that a reversal of this month took away (read like a typed purchase).
 * The take-back entry carries `reversed_item` (the words the return names it by). One query for the month.
 */
async function entriesOf(pack, shopId, month, span, shopParty, chitIds) {
  const wanted = pack ? rolesOf(pack) : [];
  if (!wanted.length) return [];
  const posted = await withEntity(shopId, (db) => postedByRole(db, shopId, wanted.map((item) => item.role), span.from, span.to, chitIds));
  const bought = { cgst: 0, sgst: 0, igst: 0, cess: 0 },
    back = { cgst: 0, sgst: 0, igst: 0, cess: 0 };
  wanted.forEach((item) => {
    const row = posted[item.role] || { minor: 0, back: 0 };
    bought[item.head] = creditOf(row.minor); /* minor units until the entry is made; a net credit posted by a typed entry is no purchase: absent, as before */
    back[item.head] = creditOf(row.back);
  });
  const out = [];
  if (signMinor(totalMinor(bought, pack.currency)) > 0) out.push(entryOf(pack, shopParty, month, span, bought, false));
  if (signMinor(totalMinor(back, pack.currency)) > 0) out.push(Object.assign(entryOf(pack, shopParty, month, span, back, true), { reversed_item: backItem(month, back, pack.currency) }));
  return out;
}

module.exports = { entriesOf };
