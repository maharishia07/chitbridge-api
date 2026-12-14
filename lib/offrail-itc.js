/**
 * lib/offrail-itc.js — V-F-07 (walk V): THE OFF-RAIL PURCHASES' INPUT TAX AS A RETURN ENTRY.
 * OWNER     cb-accounting
 * RISK      money
 * FLOW      the month ledger rows -> the posted tax heads of the off-rail purchases -> one received-purchase entry for the return
 * OWNS      reading the input tax the month's off-rail purchases posted (POST /api/books/events: an expense with a bill, the bank sheet's input_tax_minor; they have NO chit) and giving it to
 *           the month's ledger as ONE received purchase, so GSTR-3B 4(A)(5) and /api/tax/ledger agree with the books (they said 0 beside Input IGST 180.00). Nothing is computed here: the
 *           posted lines are read (postedByRole); a blocked credit posted to cost, so it is not in them. The entry is flagged expense_itc, as ACC-269's (no lines; gstr3b adds it by head).
 *           IN-NEW-5 (interim): the same module reads the OTHER side, the typed OUTPUT entries (ev:sale_invoice / other_income / bank_sale / bank_sales_return and their reversals) the return does NOT count,
 *           and names them (noticeFor): entries, tax per head in minor units, taxable only where the entry holds it, one sentence. It moves NO figure of the return.
 * CALLED BY lib/tax-copy.js ledgerFor (the one reader of the month's rows).
 * CARD      14-accounting/gst-returns
 */
'use strict';
const { withEntity } = require('../db');
const { fromMinor } = require('./books-cashflow'); // the api's one minor -> major

/**
 * the input tax the month's off-rail purchases posted, in ONE query: sum (dr - cr) of the unreversed `ev:expense:` entries' lines on the input ROLES given, posted in [from, to). Same rules as
 * books-store.inputTaxOfChits: a reversal posted before `to` takes the entry away, a later one does not. → { <role>: minor } (nothing, or a net credit, is absent).
 */
async function postedByRole(db, shopId, roles, from, to) {
  const found = await db.query(
    `SELECT a.role, SUM(l.dr_minor - l.cr_minor) AS minor
       FROM journal_entry x JOIN journal_line l ON l.entry_id = x.entry_id AND l.entity_id = x.entity_id JOIN ledger_account a ON a.account_id = l.account_id
      WHERE x.entity_id = $1 AND x.source_ref LIKE 'ev:expense:%' AND x.reverses_entry_id IS NULL AND a.role = ANY($2::text[])
        AND to_char(x.posting_date, 'YYYY-MM-DD') >= $3 AND to_char(x.posting_date, 'YYYY-MM-DD') < $4
        AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = x.entity_id AND r.reverses_entry_id = x.entry_id AND to_char(r.posting_date, 'YYYY-MM-DD') < $4)
      GROUP BY 1`,
    [shopId, roles, from, to]
  );
  const out = {};
  found.rows.forEach((row) => {
    if (Number(row.minor) > 0) out[row.role] = Number(row.minor);
  });
  return out;
}
/** the pack's input-tax ledger roles by head (the pack's taxLedgers[head].input) */
const rolesOf = (pack) => ['cgst', 'sgst', 'igst', 'cess'].filter((head) => (pack.taxLedgers[head] || {}).input).map((head) => ({ head, role: pack.taxLedgers[head].input }));

/**
 * entriesOf(pack, shopId, month, span, shopParty) → [] or [the one entry]: `pack` is the country pack that reads input tax from the books (tax-copy.expenseItcPack; null = none, so []), `span` { from, to } the month's
 * days ('YYYY-MM-DD', `to` exclusive), `shopParty` the shop as a party. One query for the month.
 */
async function entriesOf(pack, shopId, month, span, shopParty) {
  const wanted = pack ? rolesOf(pack) : [];
  if (!wanted.length) return [];
  const posted = await withEntity(shopId, (db) => postedByRole(db, shopId, wanted.map((item) => item.role), span.from, span.to));
  const byHead = { cgst: 0, sgst: 0, igst: 0, cess: 0 };
  wanted.forEach((item) => {
    byHead[item.head] = fromMinor(posted[item.role] || 0, pack.currency);
  });
  if (!(byHead.cgst + byHead.sgst + byHead.igst + byHead.cess > 0)) return [];
  const invoice = { currency: pack.currency, DocDtls: { Typ: 'INV', No: 'offrail-' + month }, ValDtls: { AssVal: 0, CgstVal: byHead.cgst, SgstVal: byHead.sgst, IgstVal: byHead.igst, CesVal: byHead.cess }, ItemList: [] };
  const supplier = { LglNm: 'Purchases and expenses entered in the books', RegType: 'regular', Country: shopParty && shopParty.Country, entity_id: null };
  return [{ chit_id: 'offrail-' + month, direction: 'received', sells: false, me: shopParty, seller: supplier, invoice, provisional: false, expense_itc: true, day: span.from, period_of_record: month, prior_period: null }];
}

/** the typed outputs: the door kinds whose entries carry output tax and have NO chit (the source_ref is ev:<kind>:<ref>; a reversal is read through the entry it reverses, never its own reverse:<id>) */
const TYPED_OUTPUT = '^ev:(sale_invoice|other_income|bank_sale|bank_sales_return):';

/**
 * the typed output entries POSTED in [from, to), and the reversals posted in it of such an entry (whenever it was posted), ONE query: per entry and role, sum (cr - dr) of the output-tax lines and of the lines that carry a rate (the taxable).
 * A sale and its reversal in the same month are BOTH here (the return holds neither). → [{ entry_id, role, is_tax, minor }]
 */
async function typedRows(db, shopId, roles, from, to) {
  const postingDay = (alias) => `to_char(${alias}.posting_date, 'YYYY-MM-DD')`;
  const found = await db.query(
    `SELECT x.entry_id, a.role, (a.role = ANY($2::text[])) AS is_tax, SUM(l.cr_minor - l.dr_minor) AS minor
       FROM journal_entry x JOIN journal_line l ON l.entry_id = x.entry_id AND l.entity_id = x.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
       LEFT JOIN journal_entry o ON o.entity_id = x.entity_id AND o.entry_id = x.reverses_entry_id
      WHERE x.entity_id = $1 AND ${postingDay('x')} >= $3 AND ${postingDay('x')} < $4 AND (a.role = ANY($2::text[]) OR l.tax_rate IS NOT NULL)
        AND ((x.reverses_entry_id IS NULL AND x.source_ref ~ $5) OR (x.reverses_entry_id IS NOT NULL AND o.source_ref ~ $5))
      GROUP BY 1, 2, 3`,
    [shopId, roles, from, to, TYPED_OUTPUT]
  );
  return found.rows.map((row) => ({ entry_id: row.entry_id, role: row.role, is_tax: row.is_tax, minor: Number(row.minor) }));
}
/**
 * the figures of the typed entries the return leaves out: { entries, credit_notes, tax_minor: { cgst, sgst, igst, cess }, taxable_minor | null } or null when there are none. An entry counts when it holds output tax; a credit note or reversal is a
 * NEGATIVE entry, so the tax is NET (a sale 90 and its reversal -90 is 2 entries, tax 0). taxable_minor is null unless EVERY counted entry holds a rated line (never a guess).
 */
function leftOutFrom(rows, wanted) {
  const headOf = new Map(wanted.map((item) => [item.role, item.head]));
  const byEntry = new Map();
  rows.forEach((row) => {
    const one = byEntry.get(row.entry_id) || { tax: 0, taxable: null, heads: {} };
    if (row.is_tax) { one.tax += row.minor; one.heads[headOf.get(row.role)] = (one.heads[headOf.get(row.role)] || 0) + row.minor; } else one.taxable = (one.taxable || 0) + row.minor;
    byEntry.set(row.entry_id, one);
  });
  const counted = Array.from(byEntry.values()).filter((one) => Object.keys(one.heads).length);
  if (!counted.length) return null;
  const tax_minor = { cgst: 0, sgst: 0, igst: 0, cess: 0 };
  counted.forEach((one) => Object.keys(one.heads).forEach((head) => { tax_minor[head] += one.heads[head]; }));
  const known = counted.every((one) => one.taxable !== null);
  return { entries: counted.length, credit_notes: counted.filter((one) => one.tax < 0).length, tax_minor, taxable_minor: known ? counted.reduce((sum, one) => sum + one.taxable, 0) : null };
}
/**
 * noticeFor(pack, shopId, month, span) → undefined (a country with no such return, or nothing left out) | the notice { checked, entries, credit_notes, tax_minor, taxable_minor, currency, words } the return carries as `typed_not_in_return`.
 * A read that fails is NEVER "nothing is missing": it answers { checked: false } with null figures and says it could not be checked. Nothing here changes the return's figures.
 */
async function noticeFor(pack, shopId, month, span) {
  const wanted = pack ? outputRolesOf(pack) : [];
  if (!wanted.length) return undefined;
  const words = require('./tax-copy-words');
  try {
    const rows = await withEntity(shopId, (db) => typedRows(db, shopId, wanted.map((item) => item.role), span.from, span.to));
    const left = leftOutFrom(rows, wanted);
    return left ? words.typedNotice(Object.assign(left, { currency: pack.currency }), month) : undefined;
  } catch (failure) {
    require('./logger').fellBack('offrail-itc noticeFor: the typed sales could not be read — the return says it could not check', failure);
    return words.typedNotice({ currency: pack.currency, unchecked: true }, month);
  }
}
/** the pack's output-tax ledger roles by head (taxLedgers[head].output) */
const outputRolesOf = (pack) => ['cgst', 'sgst', 'igst', 'cess'].filter((head) => (pack.taxLedgers[head] || {}).output).map((head) => ({ head, role: pack.taxLedgers[head].output }));

module.exports = { entriesOf, noticeFor, leftOutFrom };
