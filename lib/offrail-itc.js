/**
 * lib/offrail-itc.js — V-F-07 (walk V) + L1-HC4: THE OFF-RAIL PURCHASES' INPUT TAX, AND ITS TAKE-BACK, AS RETURN ENTRIES.
 * OWNER     cb-accounting
 * RISK      money
 * FLOW      the month ledger rows -> the posted tax heads of the off-rail purchases (+ what a reversal posted this month took back) -> one received-purchase entry and, when something was taken back, one credit-note entry for the return
 * OWNS      typedSaleRow (a counted typed sale as the engine's invoice and ledger row, from its posted lines only: the one builder, so every CgstVal / ValDtls writer stays in the one-figure guard's homes) · reading the input tax the month's off-rail purchases posted (POST /api/books/events: an expense with a bill, the bank sheet's input_tax_minor; they have NO chit) and giving it to
 *           the month's ledger as ONE received purchase, so GSTR-3B 4(A)(5) and /api/tax/ledger agree with the books (they said 0 beside Input IGST 180.00). Nothing is computed here: the
 *           posted lines are read (postedByRole); a blocked credit posted to cost, so it is not in them. The entry is flagged expense_itc, as ACC-269's (no lines; gstr3b adds it by head).
 *           IN-NEW-5 (interim): the same module reads the OTHER side, the typed OUTPUT entries (ev:sale_invoice / other_income / bank_sale / bank_sales_return / bank_customer_sale and their reversals) the return does NOT count,
 *           and names them (noticeFor): entries, tax per head in minor units, taxable only where the entry holds it, one sentence. It moves NO figure of the return.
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
const { UNISSUED } = require('./tax-unissued'); // the id of a document that is no issued invoice
const typedSales = require('./typed-sales'); // the typed sale invoices as the return's documents (classify: counted / netted / named)

/**
 * the input tax the month's off-rail purchases posted, in ONE query, by input ROLE, for [from, to) ('YYYY-MM-DD'):
 *   minor = sum (dr - cr) of the unreversed `ev:expense:` entries' lines posted in the range (a reversal posted before `to` takes the entry away; a later one does not: a filed month stays as filed)
 *   back  = sum (cr - dr) of the lines of REVERSAL entries posted in the range whose original was posted BEFORE `from` and is a typed purchase (`ev:expense:`) or one of `chitIds`' entries (`chit:<id>`):
 *           what the books took away from an earlier month. A reversal of a reversal is refused by the books, so there is no such clause. A reversal in the original's own month nets (minor) and is not `back`.
 * → { <role>: { minor, back } } (minor-unit integers; a role with neither is absent).
 */
const dayText = (alias) => `to_char(${alias}.posting_date, 'YYYY-MM-DD')`;
/** the purchases statement; `p` names its parameters ($1 shop, $3 from, $4 to are shared with the typed statement when both go in one) */
const purchasesSql = (p) => `SELECT a.role, COALESCE(SUM(l.dr_minor - l.cr_minor) FILTER (WHERE x.reverses_entry_id IS NULL AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = x.entity_id AND r.reverses_entry_id = x.entry_id AND ${dayText('r')} < $4)), 0) AS minor,
            COALESCE(SUM(l.cr_minor - l.dr_minor) FILTER (WHERE x.reverses_entry_id IS NOT NULL AND ${dayText('o')} < $3), 0) AS back
       FROM journal_entry x JOIN journal_line l ON l.entry_id = x.entry_id AND l.entity_id = x.entity_id JOIN ledger_account a ON a.account_id = l.account_id
       LEFT JOIN journal_entry o ON o.entity_id = x.entity_id AND o.entry_id = x.reverses_entry_id
      WHERE x.entity_id = $1 AND a.role = ANY(${p.roles}::text[]) AND ${dayText('x')} >= $3 AND ${dayText('x')} < $4
        AND ((x.reverses_entry_id IS NULL AND x.source_ref LIKE 'ev:expense:%') OR (x.reverses_entry_id IS NOT NULL AND (o.source_ref LIKE 'ev:expense:%' OR substring(o.source_ref from '^chit:([0-9a-f-]{36})') = ANY(${p.chits}::text[]))))
      GROUP BY 1`;
async function postedByRole(db, shopId, roles, from, to, chitIds) {
  const found = await db.query(purchasesSql({ roles: '$2', chits: '$5' }), [shopId, roles, from, to, (chitIds || []).map(String)]);
  return postedFrom(found.rows);
}
/** the purchases rows { role, minor, back } as { <role>: { minor, back } } */
function postedFrom(rows) {
  const out = {};
  rows.forEach((row) => {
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
  return entriesFrom(pack, month, span, shopParty, wanted, posted);
}
/** the purchases entry and the take-back entry from the posted figures (no read) */
function entriesFrom(pack, month, span, shopParty, wanted, posted) {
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

/** the typed outputs: the door kinds whose entries carry output tax and have NO chit (the source_ref is ev:<kind>:<ref>; a reversal is read through the entry it reverses, never its own reverse:<id>) */
const TYPED_OUTPUT = '^ev:(sale_invoice|other_income|bank_sale|bank_sales_return|bank_customer_sale):';

/**
 * the typed output entries POSTED in [from, to), and the reversals posted in it of such an entry (whenever it was posted), ONE query: per entry and role, sum (cr - dr) of the output-tax lines and of the lines that carry a rate (the taxable).
 * A sale and its reversal in the same month are BOTH here (the return holds neither). → [{ entry_id, role, is_tax, minor }]
 */
const typedSql = (p) => `SELECT x.entry_id, a.role, (a.role = ANY(${p.roles}::text[])) AS is_tax, l.tax_rate AS rate, SUM(l.cr_minor - l.dr_minor) AS minor,
       substring(COALESCE(o.source_ref, x.source_ref) from '^ev:([a-z_]+):') AS kind, ${dayText('x')} AS day, x.reverses_entry_id::text AS reverses, x.entry_no,
       (SELECT MIN(pi.ref) FROM party_item pi WHERE pi.entity_id = x.entity_id AND pi.entry_id = x.entry_id) AS doc_ref,
       MAX(l.party_id::text) AS party_id, COALESCE(bool_or(l.txn_currency IS NOT NULL AND l.txn_currency <> l.currency), false) AS foreign_money
       FROM journal_entry x JOIN journal_line l ON l.entry_id = x.entry_id AND l.entity_id = x.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
       LEFT JOIN journal_entry o ON o.entity_id = x.entity_id AND o.entry_id = x.reverses_entry_id
      WHERE x.entity_id = $1 AND ${dayText('x')} >= $3 AND ${dayText('x')} < $4
        AND ((x.reverses_entry_id IS NULL AND x.source_ref ~ ${p.ref}) OR (x.reverses_entry_id IS NOT NULL AND o.source_ref ~ ${p.ref}))
      GROUP BY x.entry_id, x.entity_id, a.role, l.tax_rate, x.source_ref, o.source_ref, x.posting_date, x.reverses_entry_id, x.entry_no`;
async function typedRows(db, shopId, roles, from, to) {
  const found = await db.query(typedSql({ roles: '$2', ref: '$5' }), [shopId, roles, from, to, TYPED_OUTPUT]);
  return typedFrom(found.rows);
}
/** the typed rows with minor as a number: { entry_id, role, is_tax, rate, minor, kind, day, reverses, entry_no, doc_ref, party_id, foreign_money } (every LINE of the entry, so its customer, number and every rate are read) */
function typedFrom(rows) {
  return rows.map((row) => Object.assign({}, row, { minor: row.minor === null || row.minor === undefined ? null : Number(row.minor) })); /* a line with no amount stays null: the entry is named, never read as 0 */
}
/**
 * the figures of the typed entries the return leaves out, from the rows (the older shape: no kind, so every entry is named): see typed-sales.figuresOf. Kept as the name the interim's tests use.
 */
function leftOutFrom(rows, wanted, currency) {
  return typedSales.figuresOf(typedSales.entriesFromRows(rows, wanted, currency));
}
/**
 * the buyers (their tax number, by the books' ONE readers: books-store.parties, party-tax-ids) and the place tags of the COUNTED entries: read ONLY when something is counted, in ONE withEntity.
 * → { buyers: Map(party_id → { gstin, name }), tags: Map(entry_id → { state }) }
 */
async function lookupsFor(shopId, counted, pack) {
  const ids = Array.from(new Set(counted.map((entry) => entry.party).filter(Boolean)));
  return withEntity(shopId, async (db) => {
    const PartyTaxIds = require('./party-tax-ids');
    const tags = await require('./place-of-supply-tag').tagsOf(db, shopId, counted.map((entry) => String(entry.id)));
    const listed = ids.length ? await require('./books-store').parties(db, shopId, ids) : [];
    const taxIds = await PartyTaxIds.taxIdsByParty(db, shopId, ids);
    const word = require('./profile').taxIdWordOf(pack);
    const buyers = new Map(listed.map((row) => [String(row.party_id), { gstin: PartyTaxIds.taxIdOf(taxIds.get(String(row.party_id)), word, row.gstin) || '', name: row.legal_name || row.name || '' }]));
    return { buyers, tags };
  });
}
/** one counted entry → the engine's invoice, from its posted lines only (per rate one slab and one line); nothing is computed beyond conversion of integer minor units */
function typedSaleInvoice(entry, ctx, buyer, pos, docNo) {
  const rates = Array.from(entry.byRate.keys()).sort((first, second) => first - second);
  const money = (minor) => fromMinor(minor, ctx.currency);
  const sumHeads = (slab, picks) => sumMinor(picks, ctx.currency, (head) => slab.heads[head] || 0);
  const sum = { taxable: 0, cgst: 0, sgst: 0, igst: 0, cess: 0, total: 0 };
  const slabs = [], items = [];
  rates.forEach((rate) => {
    const slab = entry.byRate.get(rate), taxMinor = sumHeads(slab, typedSales.HEADS), totalMinor = sumMinor([slab.taxable, taxMinor], ctx.currency);
    slabs.push({ GstRt: rate, AssVal: money(slab.taxable), CgstVal: money(slab.heads.cgst || 0), SgstVal: money(slab.heads.sgst || 0), IgstVal: money(slab.heads.igst || 0), CesVal: money(slab.heads.cess || 0) });
    items.push({ SlNo: String(items.length + 1), PrdDesc: 'Typed invoice', HsnCd: '', Unit: 'OTH', Qty: 1, GstRt: rate, TotAmt: money(slab.taxable), AssAmt: money(slab.taxable), CgstAmt: money(slab.heads.cgst || 0), SgstAmt: money(slab.heads.sgst || 0), IgstAmt: money(slab.heads.igst || 0), CesAmt: money(slab.heads.cess || 0), TotItemVal: money(totalMinor) });
    sum.taxable += slab.taxable; sum.total += totalMinor;
    typedSales.HEADS.forEach((head) => { sum[head] += slab.heads[head] || 0; });
  });
  const supply = signMinor(entry.heads.igst || 0) > 0 ? 'inter' : 'intra';
  const invoice = {
    TranDtls: { RegRev: 'N' },
    SellerDtls: { Gstin: (ctx.me && ctx.me.Gstin) || '', LglNm: (ctx.me && ctx.me.LglNm) || '' },
    BuyerDtls: { Gstin: buyer.gstin || '', LglNm: buyer.name || '', Pos: pos, State: pos },
    ItemList: items,
    ValDtls: { AssVal: money(sum.taxable), CgstVal: money(sum.cgst), SgstVal: money(sum.sgst), IgstVal: money(sum.igst), CesVal: money(sum.cess), TotInvVal: money(sum.total) },
    currency: ctx.currency,
    _cb: { supply, slabs } // never place_of_supply here: it would override BuyerDtls.Pos
  };
  return require('./tax-lines').withDocDtls(invoice, { purpose: 'invoice', doc_no: docNo, at: entry.day, seller: ctx.me }); /* the one enforcer of the date of issue (tax-lines.withDocDtls) */
}

/** one counted entry as the ledger row the return reads (an outward sale of the shop, in the engine's invoice shape) */
function typedSaleRow(entry, ctx, buyer, pos) {
  const docNo = typedSales.numberOf(entry);
  const unissued = !docNo; /* only a bank receipt gets here without a number (countable): it is no issued invoice */
  const buyerParty = Object.assign({ Gstin: buyer.gstin || '', State: pos, Pos: pos }, ctx.me && ctx.me.Country ? { Country: ctx.me.Country } : null);
  return { chit_id: unissued ? UNISSUED + entry.id + ':unnumbered' : 'typed-' + (entry.no || entry.id), unissued, doc_no: docNo, direction: 'sent', sells: true, me: ctx.me, seller: ctx.me, buyer: buyerParty, invoice: typedSaleInvoice(entry, ctx, buyer, pos, docNo),
    provisional: false, typed: true, day: entry.day, at: entry.day + 'T00:00:00.000Z', period_of_record: ctx.month, prior_period: null, _entry: entry };
}
/** the shop's return frequency as it answered the period ask ('monthly' | 'quarterly'), or null when it has not said (read only when something typed is read; the start month follows it: typed-sales.countedFromFor) */
async function heldFrequencyOf(shopId, handle) {
  const ask = (db) => db.query('SELECT tax_registration FROM entity_governance WHERE entity_id = $1', [shopId]);
  const row = (await (handle ? ask(handle) : withEntity(shopId, ask))).rows[0]; /* the close reads it inside its own transaction (typed-period-gate), the return outside one */
  const said = row && row.tax_registration && row.tax_registration.asked ? row.tax_registration.asked.period : null;
  return said === 'monthly' || said === 'quarterly' ? said : null;
}
/**
 * what the month's typed entries come to: the documents the return counts (rows, with their figures) and the notice for what is still left out. ONE partition (typed-sales.classify): the notice is figuresOf the NAMED entries only,
 * so what is counted leaves it by itself. A lookup that fails names the entries instead (never a guess, never a silent drop). → { rows, counted, notice }
 */
async function resultOf(pack, shopId, month, typed, shopParty, countedFrom, count) {
  const words = require('./tax-copy-words'), said = typed.length ? await heldFrequencyOf(shopId) : null, from = countedFrom || typedSales.countedFromFor(said, typedSales.COUNTED_FROM);
  const part = typedSales.classify(typed, month, from);
  let made = { rows: [], demoted: [], b2b_no_hsn: 0 }, named = part.named;
  if (count === false) named = named.concat(part.counted);
  else if (part.counted.length) {
    try {
      const looked = await lookupsFor(shopId, part.counted, pack);
      made = typedSales.documentsOf(part.counted, { me: shopParty, currency: pack.currency, month, buyers: looked.buyers, tags: looked.tags, rowOf: (entry, buyer, pos) => typedSaleRow(entry, { me: shopParty, currency: pack.currency, month }, buyer, pos) });
      named = named.concat(made.demoted);
    } catch (failure) {
      require('./logger').fellBack('offrail-itc: the buyers or places of the typed sales could not be read — they are named, not counted', failure);
      named = named.concat(part.counted);
    }
  }
  const left = typedSales.figuresOf(named);
  const counted = made.rows.length ? typedSales.countedFigures(made) : null;
  return { rows: made.rows.map((row) => { const { _entry, ...document } = row; return document; }), counted: counted && words.typedCounted(Object.assign(counted, { currency: pack.currency }), month),
    notice: left ? words.typedNotice(Object.assign(left, { currency: pack.currency }), month, from) : undefined, filing_period: require('./typed-period-gate').gapWhenUnsaid(pack, month, typed.length, said) };
}
/**
 * noticeFor(pack, shopId, month, span) → undefined (a country with no such return, or nothing left out) | the notice { checked, entries, credit_notes, no_tax_entries, tax_minor, taxable_minor, currency, words } the return carries as `typed_not_in_return`.
 * Nothing is counted here: this is the interim's reading, for a pack that reads output tax but no input tax. A read that fails is NEVER "nothing is missing": { checked: false }.
 */
async function noticeFor(pack, shopId, month, span) {
  const wanted = pack ? outputRolesOf(pack) : [];
  if (!wanted.length) return undefined;
  const words = require('./tax-copy-words');
  try {
    const rows = await withEntity(shopId, (db) => typedRows(db, shopId, wanted.map((item) => item.role), span.from, span.to));
    return (await resultOf(pack, shopId, month, typedSales.entriesFromRows(rows, wanted, pack.currency), null, null, false)).notice;
  } catch (failure) {
    require('./logger').fellBack('offrail-itc noticeFor: the typed sales could not be read — the return says it could not check', failure);
    return words.typedNotice({ currency: pack.currency, unchecked: true }, month);
  }
}
/**
 * monthFor(pack, shopId, month, span, shopParty, chitIds, countedFrom) → { entries, notice, sales, counted }: what entriesOf and noticeFor answer, and the typed sale documents the return COUNTS, read in ONE statement (SPD-48):
 * the purchases statement and the typed statement UNION ALL, told apart by entry_id (null = a purchases row). The buyer and place of the counted entries are read ONLY when something is counted (one more trip then, none otherwise).
 * If the one statement fails, the purchases are read again alone (entriesOf, as before: a failure there still throws) and the notice says checked:false, so a typed read that fails never takes the purchases credit down with it.
 */
async function monthFor(pack, shopId, month, span, shopParty, chitIds, countedFrom) {
  const wanted = pack ? rolesOf(pack) : [], outputs = pack ? outputRolesOf(pack) : [];
  if (!wanted.length || !outputs.length) return { entries: await entriesOf(pack, shopId, month, span, shopParty, chitIds), notice: await noticeFor(pack, shopId, month, span), sales: [], counted: null };
  const sql = `SELECT NULL::text AS entry_id, role, NULL::boolean AS is_tax, minor, back, NULL::text AS rate, NULL::text AS kind, NULL::text AS day, NULL::text AS reverses, NULL::text AS entry_no, NULL::text AS doc_ref, NULL::text AS party_id, NULL::boolean AS foreign_money FROM (${purchasesSql({ roles: '$2', chits: '$5' })}) bought
     UNION ALL SELECT entry_id::text, role, is_tax, minor, 0::numeric, rate, kind, day, reverses, entry_no, doc_ref, party_id, foreign_money FROM (${typedSql({ roles: '$6', ref: '$7' })}) typed`;
  const args = [shopId, wanted.map((item) => item.role), span.from, span.to, (chitIds || []).map(String), outputs.map((item) => item.role), TYPED_OUTPUT];
  const words = require('./tax-copy-words');
  try {
    const rows = (await withEntity(shopId, (db) => db.query(sql, args))).rows;
    const result = await resultOf(pack, shopId, month, typedSales.entriesFromRows(typedFrom(rows.filter((row) => row.entry_id != null)), outputs, pack.currency), shopParty, countedFrom);
    return { entries: entriesFrom(pack, month, span, shopParty, wanted, postedFrom(rows.filter((row) => row.entry_id == null))), notice: result.notice, sales: result.rows, counted: result.counted, filing_period: result.filing_period };
  } catch (failure) {
    require('./logger').fellBack('offrail-itc monthFor: the one read failed — the purchases are read again alone and the return says the typed sales could not be checked', failure);
    return { entries: await entriesOf(pack, shopId, month, span, shopParty, chitIds), notice: words.typedNotice({ currency: pack.currency, unchecked: true }, month), sales: [], counted: null };
  }
}
/** the pack's output-tax ledger roles by head (taxLedgers[head].output) */
const outputRolesOf = (pack) => ['cgst', 'sgst', 'igst', 'cess'].filter((head) => (pack.taxLedgers[head] || {}).output).map((head) => ({ head, role: pack.taxLedgers[head].output }));

module.exports = { entriesOf, noticeFor, monthFor, leftOutFrom, typedSaleRow, heldFrequencyOf, typedRows, outputRolesOf, TYPED_OUTPUT };
