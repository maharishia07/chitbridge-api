// lib/typed-sales.js — the sales a shop TYPED into its books (a keyed sale invoice has no chit) read as the return's documents (IN-NEW-5, PR 1)
// OWNER     cb-accounting
// RISK      money and tax: nothing is computed here. Every figure is a posted journal line (integer minor units, converted once); the engines build the return from the documents
// OWNS      entriesFromRows (the typed rows → whole entries) · classify (counted / netted / named: ONE partition, exhaustive, no overlap) · figuresOf (what the notice says is left out, from the NAMED entries only) · documentsOf (a counted entry → a ledger row in the engine's invoice shape) · COUNTED_FROM
// FLOW      lib/offrail-itc.js monthFor (the one statement) ──▶ entriesFromRows ──▶ classify ──▶ documentsOf (the buyer and place read only when something is counted) ──▶ lib/tax-copy.js sealLedger (rows beside the chit rows) ──▶ tax-lines ledger / gstr1 / gstr3b, unchanged
// CALLED BY lib/offrail-itc.js (the only caller: the one reader of the month's typed rows)
// CARD      14-accounting/gst-returns
'use strict';
const { toMinor } = require('./books-cashflow'); // the api's one major -> minor
const { sumMinor, diffMinor, signMinor, addMinor } = require('./books-money-ops'); // the books' one sum and one sign test over minor units

/**
 * ⭐ THE FILED-MONTH RULE, ONE CONSTANT (Athi 14 Dec 09:08: "filed months stay as they are; what was missed is shown"; decided 14 Dec 17:52: typed sales and bank income count from DECEMBER 2026, and a shop that files by QUARTER from the January 2027 quarter).
 * A typed sale counts in the return of its POSTING month when that month is the start month or later; an earlier month is never rewritten: its typed sales stay NAMED by the notice.
 * COUNTED_FROM is the start month of a shop that files every month. A quarterly shop starts at the first WHOLE quarter on or after it (countedFromFor: 2026-12 → 2027-01), so an October to December return is never half counted.
 * The shop's frequency is the held answer `asked.period` ('monthly' | 'quarterly') in its registration record (offrail-itc.heldFrequencyOf), the one key the period ask writes. Nothing writes it for an India shop yet (the pack states no period choices: lib/country-asks.js periodAsk),
 * so a shop that has not said is read as MONTHLY: the decision's December start. The books keep the CURRENT answer only, not its history: a shop that changes between monthly and quarterly has every month read under the answer it holds now.
 */
const COUNTED_FROM = '2026-12';
/** the start month for a shop's filing frequency: monthly (or not said) → base; quarterly → the first month on or after base that opens a calendar quarter (a quarterly return is never half counted) */
function countedFromFor(frequency, base) {
  const from = String(base || COUNTED_FROM);
  if (frequency !== 'quarterly') return from;
  let month = Number(from.slice(5, 7)), year = Number(from.slice(0, 4));
  while ((month - 1) % 3 !== 0) { month += 1; if (month > 12) { month = 1; year += 1; } }
  return year + '-' + String(month).padStart(2, '0');
}

const HEADS = ['cgst', 'sgst', 'igst', 'cess'];
const KINDS = new Set(['sale_invoice', 'other_income', 'bank_customer_sale']); // the typed kinds counted; bank_sale and its return stay named (the door is shut in India)
const UNNUMBERED_KINDS = new Set(['other_income', 'bank_customer_sale']); // a bank receipt is no issued invoice: no number, B2CS only (a customer WITH a tax number is B2B, which needs a number: that one stays named, see documentsOf)
const rateOf = (text) => { // journal_line.tax_rate is TEXT: '18', '18.0' and '18.00' are one rate; no rate or one that is no number is null (never 0)
  if (text === null || text === undefined || String(text).trim() === '') return null;
  const figure = Number(String(text).trim());
  return Number.isFinite(figure) ? figure : NaN;
};

/** the empty entry the first row of an entry_id opens; `rated` stays true until a taxed line has no usable rate */
const newEntry = (row, currency) => ({ currency, id: row.entry_id, kind: row.kind || null, day: row.day || null, reverses: row.reverses || null, no: row.entry_no || null, docRef: null, party: null, foreign: false, tax: 0, heads: {}, taxable: null, byRate: new Map(), rated: true, sales: false });
/** the entry-level facts any one of its rows may carry: the document reference, the customer, foreign money */
function noteFacts(entry, row) {
  entry.docRef = entry.docRef || row.doc_ref || null;
  entry.party = entry.party || row.party_id || null;
  entry.foreign = entry.foreign || row.foreign_money === true;
}
/** the figures of one rate of an entry (opened on first use) */
function slabOf(entry, rate) {
  if (!entry.byRate.has(rate)) entry.byRate.set(rate, { taxable: 0, heads: {} });
  return entry.byRate.get(rate);
}
const usable = (rate) => rate !== null && !Number.isNaN(rate);
/** a line with no amount (null, not a number): the entry is named; a missing figure is never read as 0 */
const missing = (row) => row.minor === null || row.minor === undefined || !Number.isSafeInteger(row.minor); /* a posted line is a whole number of minor units (a bigint column): anything else is no figure, never read */
/** an output-tax line: the head's posted tax, in the entry and in its rate's slab */
function addTaxRow(entry, row, head, rate) {
  if (missing(row)) { entry.noFigure = true; return; }
  entry.tax = addMinor(entry.tax, row.minor, entry.currency);
  entry.heads[head] = addMinor(entry.heads[head] || 0, row.minor, entry.currency);
  if (!usable(rate)) { entry.rated = false; return; }
  const slab = slabOf(entry, rate);
  slab.heads[head] = addMinor(slab.heads[head] || 0, row.minor, entry.currency);
}
/** a line that carries a rate (a taxed or 0% sales line; debtors, bank and round-off lines carry none): the taxable, in the entry and in its rate's slab */
function addSalesRow(entry, row, rate) {
  if (missing(row)) { entry.noFigure = true; return; }
  entry.taxable = addMinor(entry.taxable || 0, row.minor, entry.currency);
  entry.sales = true;
  if (Number.isNaN(rate)) entry.rated = false;
  else { const slab = slabOf(entry, rate); slab.taxable = addMinor(slab.taxable, row.minor, entry.currency); }
}
/**
 * the typed rows → whole entries (one per entry_id): { id, kind, day, reverses, no, docRef, party, foreign, tax, heads: { cgst..cess: minor }, taxable, byRate: Map(rate → { taxable, heads }), rated, sales }.
 * A row is { entry_id, role, is_tax, minor, rate?, kind?, day?, reverses?, entry_no?, doc_ref?, party_id?, foreign_money? }; the older shape without the extras reads as an entry of no known kind (named).
 */
function entriesFromRows(rows, wanted, currency) {
  const headOf = new Map(wanted.map((item) => [item.role, item.head]));
  const byId = new Map();
  rows.forEach((row) => {
    const entry = byId.get(row.entry_id) || newEntry(row, currency);
    noteFacts(entry, row);
    if (row.is_tax) addTaxRow(entry, row, headOf.get(row.role), rateOf(row.rate));
    else if (row.rate !== null) addSalesRow(entry, row, rateOf(row.rate));
    byId.set(row.entry_id, entry);
  });
  return Array.from(byId.values());
}

/** can this entry be a document of the return: a kind this PR counts, no reversal, every line taxed at a usable rate above 0, some tax posted and none negative, in the shop's currency */
function countableButNumber(entry) {
  if (!KINDS.has(entry.kind) || entry.reverses || entry.foreign || entry.noFigure || !entry.rated || !entry.sales) return false;
  const rates = Array.from(entry.byRate.keys());
  const positive = Object.keys(entry.heads).every((head) => signMinor(entry.heads[head]) >= 0) && signMinor(entry.tax) > 0;
  return positive && rates.length > 0 && rates.every((rate) => rate > 0);
}
const countable = (entry) => countableButNumber(entry) && (!!numberOf(entry) || UNNUMBERED_KINDS.has(entry.kind));

/**
 * classify(entries, month, countedFrom = COUNTED_FROM) → { counted, netted, named }: EVERY entry read is in exactly one.
 *   counted  a sale invoice posted in the month (>= countedFrom), not reversed in it, every line taxed at a rate: it becomes a document
 *   netted   a sale invoice and its reversal, both in the month (>= countedFrom): nothing was supplied; neither is in the return, neither is named
 *   named    everything else (another kind, a credit note whose original is an earlier month, a no-rate / 0% / foreign-money line, a month before countedFrom): the notice says it is left out
 */
function classify(entries, month, countedFrom) {
  const open = String(month) >= String(countedFrom || COUNTED_FROM);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const out = { counted: [], netted: [], named: [] };
  const pairedOriginal = (entry) => (entry.reverses && open ? byId.get(entry.reverses) : null);
  const nettedIds = new Set();
  entries.forEach((entry) => {
    const original = pairedOriginal(entry);
    if (original && KINDS.has(original.kind) && !original.reverses) { nettedIds.add(entry.id); nettedIds.add(original.id); }
  });
  entries.forEach((entry) => {
    if (nettedIds.has(entry.id)) out.netted.push(entry);
    else if (open && countable(entry)) out.counted.push(entry);
    else out.named.push(entry);
  });
  return out;
}

/** a typed sale invoice that would otherwise be counted but has no number of its own: named with its own reason, never numbered by us */
const lacksNumber = (entry) => countableButNumber(entry) && !numberOf(entry) && !UNNUMBERED_KINDS.has(entry.kind);
/** a bank income that holds tax but no usable rate on its lines: named, with the way to put it right */
const lacksRate = (entry) => UNNUMBERED_KINDS.has(entry.kind) && !entry.reverses && !entry.noFigure && Object.keys(entry.heads).length > 0 && (!entry.sales || !entry.rated);
/** a bank income too big for B2CS between states: the return would list it in B2CL by an invoice number it does not have (set by documentsOf) */
const largeUnnumbered = (entry) => entry.demotedFor === 'large';
/**
 * the figures of the NAMED entries the return leaves out: { entries, credit_notes, no_tax_entries, tax_minor, taxable_minor | null } or null when there are none. An entry is named when it holds output tax or a sales line (a 0% sale is named, with no tax);
 * a credit note is a NEGATIVE entry, so the tax is NET. taxable_minor is null unless EVERY named entry holds a rated line (never a guess).
 */
function figuresOf(named) {
  const left = named.filter((entry) => Object.keys(entry.heads).length || entry.sales || entry.noFigure);
  if (!left.length) return null;
  const tax_minor = { cgst: 0, sgst: 0, igst: 0, cess: 0 };
  const shopCurrency = left[0].currency;
  left.forEach((entry) => Object.keys(entry.heads).forEach((head) => { tax_minor[head] = addMinor(tax_minor[head], entry.heads[head], shopCurrency); }));
  const known = left.every((entry) => entry.taxable !== null);
  let taxable_minor = known ? 0 : null;
  if (known) left.forEach((entry) => { taxable_minor = addMinor(taxable_minor, entry.taxable, shopCurrency); });
  return { entries: left.length, credit_notes: left.filter((entry) => entry.tax < 0).length, no_number_entries: left.filter(lacksNumber).length, no_rate_entries: left.filter(lacksRate).length, large_unnumbered_entries: left.filter(largeUnnumbered).length, no_figure_entries: left.filter((entry) => entry.noFigure === true).length, no_tax_entries: left.filter((entry) => !Object.keys(entry.heads).length && !entry.noFigure).length, tax_minor, taxable_minor };
}

const stateOf = (number) => require('./buyer-state').stateOfGstin(number);

/** the place of the supply: the entry's own tag, else the buyer's number; the SHOP's state only when no IGST was posted (an inter-State supply to your own State cannot be); otherwise unknown → null (the entry is named, never guessed) */
function placeOf(entry, tag, gstin, me) {
  const said = (tag && tag.state) || stateOf(gstin);
  if (said) return String(said);
  return signMinor(entry.heads.igst || 0) > 0 ? null : stateOf(me && me.Gstin) || null;
}

/** the invoice number the shop typed at the door (party_item.ref; the default ref the books give an unnumbered entry starts with ev:), or null. NEVER one we make up: a filing carries only numbers the shop gave */
const numberOf = (entry) => (entry.docRef && !/^ev:/.test(entry.docRef) ? String(entry.docRef) : null);
/** the engine's B2CL limit for the month (its own data, B2CL_LIMITS: the latest row not after the month), in major units */
function b2clLimitOf(month) {
  let limit = null;
  for (const row of require('./tax-return-docs').gstReturns.B2CL_LIMITS) if (row.from <= month) limit = row.limit;
  return limit;
}
/** would the engine list this entry in B2CL (Table 5, invoice by invoice)? inter-state, no buyer number, value over the limit: it has no invoice number to list there, so it must not be counted */
function listedInB2cl(entry, ctx) {
  if (signMinor(entry.heads.igst || 0) <= 0) return false;
  const limit = b2clLimitOf(ctx.month); /* the engine compares the invoice total with its limit by paise: so do we, in minor units (a copy of its rule, said in the plan; the unissued id in B2CL would show it drifted) */
  return limit !== null && signMinor(diffMinor(sumMinor([entry.taxable, entry.tax], ctx.currency), toMinor(limit, ctx.currency), ctx.currency)) === 1;
}
/** a bank-line sale to a REGISTERED buyer is invoice-wise (rule 59(4)(a)(i)) and has no number of ours: named, never filed as B2CS */
const needsOwnNumber = (entry, buyer) => !!buyer.gstin && !numberOf(entry) && entry.kind === 'bank_customer_sale';
/**
 * documentsOf(counted, ctx) → { rows, demoted, b2b_no_hsn }: ctx = { me, currency, month, rowOf (entry, buyer, pos → the ledger row, offrail-itc.typedSaleRow), buyers: Map(party_id → { gstin, name }), tags: Map(entry_id → { state }) }.
 * An entry whose place cannot be known (IGST posted, no tag, no number) is DEMOTED to the named side, never guessed. A sale with no number of its own never gets here (countable refuses it: named with its own reason).
 */
function documentsOf(counted, ctx) {
  const rows = [], demoted = [];
  let b2bNoHsn = 0;
  counted.forEach((entry) => {
    if (entry.party && !ctx.buyers.has(entry.party)) { demoted.push(entry); return; } /* a customer the party list no longer returns (merged or removed): named, never filed as an unregistered buyer */
    const buyer = (entry.party && ctx.buyers.get(entry.party)) || {};
    const pos = placeOf(entry, ctx.tags.get(String(entry.id)), buyer.gstin, ctx.me);
    if (!pos) { demoted.push(entry); return; }
    if (!numberOf(entry) && listedInB2cl(entry, ctx)) { entry.demotedFor = 'large'; demoted.push(entry); return; }
    if (needsOwnNumber(entry, buyer)) { demoted.push(entry); return; }
    b2bNoHsn += buyer.gstin ? 1 : 0;
    rows.push(ctx.rowOf(entry, buyer, pos)); /* the document is built where the books' one document builder lives (offrail-itc.typedSaleRow) */
  });
  return { rows, demoted, b2b_no_hsn: b2bNoHsn };
}

/** what the counted documents come to: { entries, tax_minor, taxable_minor, b2b_no_hsn } (the entries' own posted figures, summed) */
function countedFigures(made) {
  const tax_minor = { cgst: 0, sgst: 0, igst: 0, cess: 0 };
  let taxable_minor = 0;
  made.rows.forEach((row) => {
    HEADS.forEach((head) => { tax_minor[head] = addMinor(tax_minor[head], row._entry.heads[head] || 0, row._entry.currency); });
    taxable_minor = addMinor(taxable_minor, row._entry.taxable, row._entry.currency);
  });
  return { entries: made.rows.length, tax_minor, taxable_minor, b2b_no_hsn: made.b2b_no_hsn };
}

module.exports = { COUNTED_FROM, countedFromFor, HEADS, numberOf, entriesFromRows, classify, figuresOf, documentsOf, countedFigures };
