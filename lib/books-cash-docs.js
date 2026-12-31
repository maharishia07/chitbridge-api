/**
 * books-cash-docs.js — the documents and the dated payments the CASH-BASIS GST reader needs (AU pack 1.0.6, REQ-CASH-BASIS-GST-AU-2026-12-04)
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      cashInputs(handle, entity, ctx, start, end) → { documents, allocations } in the shape the pack's returns.basis.attribute reads · the one definition of "the buyer paid" for a return:
 *           an ALLOCATION row of party_item (ref_kind 'allocation', the payer's half against the bill), dated by its entryLines doc_date. A REVERSAL is money back on ITS OWN day: the allocation keeps its day and a mirror of it,
 *           minus, is dated the day of the reversal (of the payment or of the bill); the bill's reversing entry is taken out of the posted rows like the bill's own. A day already returned is never restated.
 * CALLED BY lib/books-period.js taxReturn (only when the shop's dated tax_basis is cash for the period)
 * FLOW      party_item bills up to the period's end → their entry's lines (journal_line by ledger code → role) → their allocations → held flags (credit note, opening, reversed) → engines returns.basis.attribute
 * CARD      14-accounting/README
 * Each line carries its LEDGER CODE beside its role (BAS-G1-LINES-1): the engine copies it to the rows it attributes, so the per-ledger split of a cash-basis box adds up to the box.
 * Nothing is worked out here: no share, no rounding, no GST. The engine's returns.basis does the arithmetic; this file reads rows and says which are held.
 */
'use strict';
const { notAbove } = require('./books-same-amount'); /* CUR-1 D0: the at-most compare in the bill's own currency */
const PAYER_KINDS = ['payment', 'receipt'];
const NOTE_KINDS = ['return', 'credit_note']; /* the party-item kinds of a credit note: the engine `return` (a keyed note, a chit credit note, the till's return) and the manual credit note (books-doc-kinds CREDIT_KIND) */
/** the kind the pack's allocation reads (AU 1.0.20): payment, receipt or credit_note; any other payer row (a write-off, a lost row) is left unnamed and the pack then holds the document */
function kindNamed(payerKind, onPurchase) {
  if (PAYER_KINDS.includes(payerKind)) return payerKind;
  return NOTE_KINDS.includes(payerKind) && !onPurchase ? 'credit_note' : null;
}
/**
 * BAS-G1-CASH-1218: the role a SALE document's line is read under. Income on a ledger that is not a sales ledger, in an entry that carries output tax, is read by the accrual return as the pack's taxed-other role
 * (books-period-taxed.addTaxedRows, the same three helpers); the cash read removes a document's posted rows and adds its attributed rows BY ROLE, so the document's line must carry that same role or the accrual row stays in G1
 * and the cash received never arrives (a ledger code as the role is read by no box). Opening documents are never in the accrual rows, so they keep their own role. Mixed entries follow the accrual rule: every income line of the entry. G1-ROLELESS-1219: an UNTAXED sale line on a ledger with NO role is read by its own tax code through books-movedin-tax.codedSaleRoleOf (gst_free and input_taxed are supply, as in the accrual return; no code or BAS excluded stays out); its posted line keeps the ledger's own role.
 */
function roleReaderOf(ctx) {
  const Taxed = require('./books-period-taxed'), outputRole = Taxed.singleOutputRole(ctx.pack), other = outputRole ? Taxed.taxedOtherRoleOf(outputRole) : null, skip = Taxed.salesRolesOf(ctx.chart);
  const byCode = new Map();
  ctx.chart.forEach((item) => { if (!byCode.has(String(item.code))) byCode.set(String(item.code), item); }); /* the first ledger of a code, as `find` read it, without a walk of the chart per line (returns-speed-1218) */
  const accountOf = (code) => byCode.get(String(code));
  const roleOf = (code) => { const account = accountOf(code); return account && account.role ? account.role : null; };
  const reRoled = (chartRow, bill) => !!other && bill.side !== 'payable' && String(bill.kind || '') !== 'opening_balance' && !!chartRow && chartRow.nature === 'income' && !skip.includes(chartRow.role || '');
  /**
   * the roles of each of a document's entry lines: `read` (what the cash read attributes the line under) and `posted` (what its posted row is taken out under, the ledger's own role as the accrual return holds it).
   * read: in a TAXED entry a non-sales income line is the accrual return's taxed-other role (BAS-G1-CASH-1218); in an UNTAXED one a sale line on a ledger with no role that carries its own tax code reads as the accrual return's row for that
   * code, sales_gst_free or sales_input_taxed (G1-ROLELESS-1219, the ONE predicate: books-movedin-tax.codedSaleRoleOf); else the ledger's role, else the ledger code (no box reads a code: an uncoded or BAS-excluded line stays out, held and asked on the accrual basis).
   * posted: a taxed entry's is the same as read (its accrual row is sales_taxed_other); an untaxed document's is the ledger's own role or code, as the accrual return holds no row of it (reversing a sales_gst_free row would take G1 away that it never held).
   */
  const taxKit = require('./books-movedin-tax').kitOf(ctx.pack), carriesTax = (lines) => !taxKit || require('./books-movedin-tax').carriesTaxLine(lines.map((line) => Object.assign({}, line, { role: roleOf(line.code) })), taxKit); /* the ONE gate of 'no GST line at all' (an input line counts too), as the accrual reader asks it */
  const codedRoleOf = (bill, line) => {
    const account = accountOf(line.code);
    return bill.side === 'payable' || String(bill.kind || '') === 'opening_balance' || !account ? null : require('./books-movedin-tax').codedSaleRoleOf(Object.assign({}, account, { role: account.role || null, tax_code: line.tax_code }));
  };
  const rolesOf = (bill, lines) => {
    const taxed = !!outputRole && lines.some((line) => roleOf(line.code) === outputRole);
    const own = lines.map((line) => roleOf(line.code) || String(line.code));
    const noTax = !taxed && !carriesTax(lines);
    const read = lines.map((line, at) => (taxed ? (reRoled(accountOf(line.code), bill) ? other : own[at]) : (noTax && codedRoleOf(bill, line)) || own[at]));
    return { read, posted: taxed ? read : own };
  };
  return { roleOf, rolesOf };
}
/** the label of an ex-GST line: a sales ledger names it; a purchase line is taxable when its tax rate is above 0 */
function labelOf(role, rate) {
  if (role === 'sales_gst_free') return 'gst_free';
  if (role === 'sales_input_taxed') return 'input_taxed';
  if (role === 'sales_export') return 'export';
  if (role === 'sales') return 'taxable';
  return Number(rate) > 0 ? 'taxable' : 'free';
}
/** the tax ledger a document's GST line is read on: a purchase document's GST is input tax, a sale's is output tax, whichever of the pack's two tax roles the ledger holds (a moved-in book keeps one GST account for both; the pack's tax roles are named by its tax head, never here) */
function taxSideRole(kit, role, side) {
  return kit && kit.taxRoles.includes(role) ? (side === 'payable' ? kit.inputRole : kit.outputRole) : role;
}
/** the bills (sale or purchase documents) dated on or before `end`: one row each, with the flags the reader needs */
async function billRows(handle, entity, end) {
  const result = await handle.query(
    `SELECT b.ref, b.side, b.party_id, b.entry_id, b.currency, b.amount_minor, b.kind, COALESCE(b.doc_date, e.posting_date)::text AS doc_day,
            e.posting_date::text AS posting_day,
            EXISTS (SELECT 1 FROM party_item r WHERE r.entity_id = b.entity_id AND r.ref_kind = 'reversal' AND r.reverses_kind = 'bill' AND r.ref = b.ref) AS reversed,
            ${require('./books-allocation-sql').billReversedOnSql('b')} AS reversed_on, ${require('./books-allocation-sql').billReversalEntrySql('b')} AS reversal_entry
       FROM party_item b JOIN journal_entry e ON e.entry_id = b.entry_id
      WHERE b.entity_id = $1 AND b.ref_kind = 'bill' AND b.ref = b.against_ref AND COALESCE(b.doc_date, e.posting_date) <= $2::date`,
    [entity, end]
  );
  return result.rows;
}
/** the allocation halves against those bills with the payer's entryLines kind (a payment, a credit note...) and the day */
async function allocationRows(handle, entity, refs) {
  if (!refs.length) return [];
  const result = await handle.query(
    `SELECT a.against_ref AS doc, a.ref AS payer, a.item_id, a.currency, (-a.amount_minor) AS amount_minor, COALESCE(a.doc_date, a.created_at::date)::text AS day,
            payer.kind AS payer_kind, payer.entry_id AS payer_entry, payer.posting_day AS payer_posting_day, /* the payer's own DOCUMENT row, read ONCE for all three (never the allocation half a link wrote, kind NULL; an unordered LIMIT 1 read either by physical order: repeatable-links 23 Dec); a payment or receipt first, then the oldest */
            ${require('./books-allocation-sql').reversedSql('a')} AS reversed, ${require('./books-allocation-sql').allocationReversedOnSql('a')} AS reversed_on
       FROM party_item a
       LEFT JOIN LATERAL (SELECT p.kind, p.entry_id, (SELECT e.posting_date::text FROM journal_entry e WHERE e.entry_id = p.entry_id) AS posting_day FROM party_item p
                           WHERE p.entity_id = a.entity_id AND p.ref = a.ref AND p.ref = p.against_ref AND p.ref_kind IN ('bill', 'on_account', 'advance')
                           ORDER BY (p.kind IN ('payment', 'receipt')) DESC, p.created_at, p.item_id LIMIT 1) payer ON true
      WHERE a.entity_id = $1 AND a.ref_kind = 'allocation' AND a.ref <> a.against_ref AND a.against_ref = ANY($2::text[])`,
    [entity, refs]
  );
  return result.rows;
}
/**
 * the payments on account that no bill has taken (ACC-479 probe, 7 Dec): a move-in payment journal arrives as an on_account row with NO allocation, so the bill it paid looks unpaid. One row each:
 * dated on or before `end`, not applied to any bill, not reversed.
 */
async function openPayments(handle, entity, end) {
  const result = await handle.query(
    `SELECT p.party_id, p.side, p.currency, ABS(p.amount_minor) AS amount_minor, COALESCE(p.doc_date, p.created_at::date)::text AS day
       FROM party_item p
      WHERE p.entity_id = $1 AND p.ref_kind IN ('on_account', 'advance') AND ${require('./books-allocation-sql').notCreditNoteSql('p')} AND p.ref = p.against_ref AND COALESCE(p.doc_date, p.created_at::date) <= $2::date
        AND NOT EXISTS (SELECT 1 FROM party_item a WHERE a.entity_id = p.entity_id AND a.ref_kind = 'allocation' AND a.ref = p.ref)
        AND NOT EXISTS (SELECT 1 FROM party_item r WHERE r.entity_id = p.entity_id AND r.ref_kind = 'reversal' AND (r.reverses = p.ref OR r.ref = p.ref))`,
    [entity, end]
  );
  return result.rows;
}
/** the lines of the bills' entries by ledger role (the party control lines stay: the engine tells the gross from them) */
async function lineRows(handle, entity, entryIds) {
  if (!entryIds.length) return [];
  const result = await handle.query(
    `SELECT l.entry_id, a.code, l.dr_minor, l.cr_minor, l.tax_rate, ${(await require('./books-store-movedin').taxCodeReady()) ? 'l.tax_code' : 'NULL::text'} AS tax_code FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id
      WHERE l.entity_id = $1 AND l.entry_id = ANY($2::uuid[]) ORDER BY l.entry_id, l.line_no`,
    [entity, entryIds]
  );
  return result.rows;
}
/**
 * a bill nothing was applied to, while its entryLines party has a payment on account no bigger than the bill, same side and currency, that no bill has taken: the payment is probably this bill's, so it is NAMED
 * (the engine's 'unallocated' hold, R13), never dropped silently. A bigger payment, another party or another currency is not matched by size alone: the bill stays plainly unpaid. CUR-1 D0: the compare is in the BILL's own currency (lib/books-same-amount notAbove); a bill with no currency, or a figure that is not whole, is not comparable, so it is not matched (plainly unpaid), never read as the shop's. No figure moves: a bill with nothing applied counts 0 either way.
 */
function waitsOnPayment(bill, payments) {
  const gross = Math.abs(Number(bill.amount_minor));
  if (payments instanceof Map) return !!bill.currency && payments.has(partyKey(bill)) && notAbove(payments.get(partyKey(bill)), gross, bill.currency);
  return (payments || []).some((pay) => pay.party_id === bill.party_id && pay.side === bill.side && pay.currency === bill.currency && notAbove(pay.amount_minor, gross, bill.currency));
}
/**
 * the payments on account by who they are from (party, side, currency) → the smallest amount of each: a bill waits on a payment when its party has one no bigger than it, so the smallest says it for every bill of that party at once.
 * SPEED (returns-speed-1218): asking every payment of every unpaid bill was the largest self cost of a cash read at 43,000 documents; the answer is the same as asking them all.
 */
function smallestPayments(payments) {
  const smallest = new Map();
  (payments || []).forEach((pay) => {
    const amount = Number(pay.amount_minor), key = partyKey(pay);
    if (pay.currency && Number.isSafeInteger(amount) && (!smallest.has(key) || amount < smallest.get(key))) smallest.set(key, amount);
  });
  return smallest;
}
/** who a bill or a payment is from: the party, the side and the currency (a payment matches a bill only on all three) */
function partyKey(row) {
  return JSON.stringify([row.party_id, row.side, row.currency]);
}
/** the held flag a bill carries before the engine looks at it: a carried-in balance (R11) is held; the rest the engine sees itself */
function heldOf(bill, allocs, payments) {
  if (String(bill.kind || '') === 'opening_balance') return 'opening';
  if (!allocs.length && waitsOnPayment(bill, payments)) return 'unallocated';
  if (allocs.some((a) => PAYER_KINDS.indexOf(String(a.payer_kind || '')) < 0)) return allocs.some((a) => a.payer_kind == null) ? 'unallocated' : 'credit_note';
  return null;
}
/**
 * the rows a cash read needs up to `end`: bills, open payments, their allocations and the bills' lines. SPEED (returns-speed-1218): a return asks them three times (the period's own read, then the GST not yet attributed at its last day and the day before its start),
 * so while the handle keeps reads (books-credit-waits.withKeptReads) the first, widest read stays and a narrower one is cut from it by day (bills by doc day, payments by day, allocations to the kept bills): the same rows in the same order as a read of its own.
 * WHAT INVALIDATES IT: the end of the kept scope and nothing else (a read-only caller only); a later `end` than the kept one reads again.
 */
async function bookRows(handle, entity, end) {
  const read = async (upTo) => {
    const bills = await billRows(handle, entity, upTo);
    const payments = await openPayments(handle, entity, upTo);
    const allocRows = await allocationRows(handle, entity, bills.map((bill) => bill.ref));
    const lines = await lineRows(handle, entity, Array.from(new Set(bills.map((bill) => bill.entry_id).concat(bills.map((bill) => bill.reversal_entry).filter(Boolean), allocRows.filter((row) => kindNamed(row.payer_kind) === 'credit_note' && row.payer_entry).map((row) => row.payer_entry)))));
    return { end: upTo, bills, payments, allocRows, lines, built: new Map() };
  };
  const kept = await require('./books-credit-waits').keptRead(handle, 'cashBook|' + entity, () => read(end));
  if (kept.end < end) return read(end);
  if (kept.end === end) return kept;
  const bills = kept.bills.filter((bill) => bill.doc_day <= end), refs = new Set(bills.map((bill) => bill.ref));
  return { end, bills, payments: kept.payments.filter((pay) => pay.day <= end), allocRows: kept.allocRows.filter((row) => refs.has(row.doc)), lines: kept.lines, built: kept.built };
}
/**
 * what a document is made of that does not depend on the period asked: the entry lines under their roles, the money lines and the lines under the side the document is on. SPEED (returns-speed-1218): a return builds its documents three times (the period, then two pending readings) and this was
 * 5 s of 3 returns at 43,000 documents; it is built once per request and kept with the rows it was built from (bookRows's built map), under the signature of everything it reads of the ledger context (the chart's code, role and nature, the pack, its version and its tax head ledgers: a same-version pack edit is caught):
 * a read with another chart or pack builds its own. The kept lists are only read afterwards (the posted rows, the held flag and the reversed flag are made per ask).
 */
function builtOf(built, ctx, taxKit, readers) {
  const signature = [ctx.pack && ctx.pack.id, ctx.pack && ctx.pack.version, JSON.stringify(require('./books-remit-heads').taxLedgersOf(ctx.pack))].concat(ctx.chart.map((item) => item.code + '|' + item.role + '|' + item.nature)).join(';');
  if (built.signature !== signature) { built.clear(); built.signature = signature; }
  /** one bill's money lines and side-tagged lines, built the first time it is asked and kept after */
  function builtFor(bill, rawLines) {
    if (built.has(bill.ref)) return built.get(bill.ref);
    const roles = readers.rolesOf(bill, rawLines);
    const entryLines = rawLines.map((line, at) => ({ role: roles.read[at], posted_role: roles.posted[at], code: String(line.code), tax_rate: line.tax_rate, dr_minor: Number(line.dr_minor), cr_minor: Number(line.cr_minor), label: labelOf(readers.roleOf(line.code), line.tax_rate) }));
    /* MOVEIN-BAS-1217: the posted rows leave under the ledger's OWN role; the attributed rows carry the SIDE the document is on (one GST account in the old books holds both sales and purchase GST) */
    const made = { money: entryLines.filter((line) => line.role !== 'debtors' && line.role !== 'creditors').map((line) => Object.assign({}, line, { role: line.posted_role })), lines: entryLines.map((line) => Object.assign({}, line, { role: taxSideRole(taxKit, line.role, bill.side) })) };
    built.set(bill.ref, made);
    return made;
  }
  return builtFor;
}
/**
 * THE ONE FEED OF A CREDIT NOTE TO THE CASH READER (AU pack 1.0.20): every note, whichever door made it (a keyed note, a chit credit note, the till's return), reaches the books as an allocation row of its sale; the document carries
 * `notes` [{ date: the note's own day, posted: the rows the note's entry posted INSIDE [start, end], under the ledger's own role }] and each allocation names its `kind` (payment | receipt | credit_note). The pack decides: a sale paid in
 * full before the note is released (the note a decreasing adjustment of its own period), any other sale with a note is held and the note's posted rows are taken back out. A PURCHASE with a note is held the same way, so its note's
 * rows are taken out too (without them the bill was left out and the note left in: a negative 1B). Its allocation still carries no kind (kindNamed), so the pack never releases it. Nothing is decided here.
 */
function notesOf(bill, allocs, builtFor, byEntry, start, end) {
  return allocs.filter((row) => NOTE_KINDS.includes(row.payer_kind) && !row.reversed).map((row) => {
    const inside = row.payer_posting_day >= start && row.payer_posting_day <= end;
    const posted = inside ? builtFor({ ref: row.payer, side: bill.side, kind: 'credit_note' }, byEntry.get(row.payer_entry) || []).money.map((line) => ({ role: line.role, code: line.code, dr_minor: line.dr_minor, cr_minor: line.cr_minor, tax_rate: line.tax_rate })) : [];
    return { date: row.day, posted, entry: String(row.payer_entry) }; /* entry: host-side only (books-credit-waits.applyToCash reads it; the engine reads date and posted) */
  });
}
/**
 * can this bill's reversals be read BY THEIR DAY? Yes when money is all that was taken back (payments and receipts, each with its reversal's day) and the bill, if reversed, carries its reversal's day and entry.
 * Anything else (a reversed credit note, a reversal with no day) stays as it was: the engine holds the document and says so, never a guess.
 */
function datedReversals(bill, allocs) {
  if (bill.reversed && !(bill.reversed_on && bill.reversal_entry)) return false;
  return allocs.every((row) => !row.reversed || (!!row.reversed_on && PAYER_KINDS.includes(String(row.payer_kind || ''))));
}
/** one allocation row as the engine reads it; dated reversals add the mirror, minus, on the day the money went back (the payment's reversal or the bill's, the earlier) */
function allocationsOf(row, bill, dated) {
  const kind = kindNamed(row.payer_kind, !!bill && bill.side === 'payable');
  const one = Object.assign({ doc: row.doc, on: row.day, amount_minor: Number(row.amount_minor), currency: row.currency }, kind ? { kind } : {});
  if (!dated) return [Object.assign(one, { reversed: !!row.reversed })];
  const back = [row.reversed && row.reversed_on, bill.reversed && bill.reversed_on].filter(Boolean).sort()[0];
  one.reversed = false;
  if (!back || !PAYER_KINDS.includes(String(row.payer_kind || ''))) return [one];
  return [one, Object.assign({}, one, { on: back > row.day ? back : row.day, amount_minor: -one.amount_minor })];
}
/** what a set of built lines posted, as the engine takes it out of the posted rows */
const postedOf = (money) => money.map((line) => ({ role: line.role, code: line.code, dr_minor: line.dr_minor, cr_minor: line.cr_minor }));
/** a bill reversed by the period's end: its day is said, and the reversing entry leaves the posted rows too (the cash read says what is taken back) */
function takenBackInto(doc, bill, read) {
  doc.reversed_on = bill.reversed_on; /* host-side: the pending read leaves a reversed bill out (books-return-tax-basis); the engine does not read it */
  if (bill.reversed_on < read.start) return;
  const back = read.builtFor({ ref: 'reversal:' + bill.ref, side: bill.side, kind: bill.kind }, read.byEntry.get(bill.reversal_entry) || []).money;
  doc.posted = doc.posted.concat(postedOf(back));
}
/** a reversed bill: read by its day where that can be done, else the engine is told it is reversed and holds it */
function reversalInto(doc, bill, dated, read) {
  if (!bill.reversed) return;
  if (!dated) doc.reversed = true;
  else if (bill.reversed_on <= read.end) takenBackInto(doc, bill, read);
}
/** what else the engine is told about a bill: why it is held, and its credit notes */
function marksInto(doc, bill, allocs, read) {
  const held = heldOf(bill, allocs, read.waiting);
  if (held) doc.held = held;
  const notes = notesOf(bill, allocs, read.builtFor, read.byEntry, read.start, read.end);
  if (notes.length) doc.notes = notes;
}
/** one bill as the document the engine reads */
function documentOf(bill, read) {
  const { money, lines } = read.builtFor(bill, read.byEntry.get(bill.entry_id) || []);
  const inside = bill.posting_day >= read.start && bill.posting_day <= read.end;
  const doc = { ref: bill.ref, kind: bill.side === 'payable' ? 'purchase' : 'sale', date: bill.doc_day, currency: bill.currency, gross_minor: Math.abs(Number(bill.amount_minor)), lines, posted: inside ? postedOf(money) : [] };
  const dated = read.datedOf.get(bill.ref), allocs = read.allocByDoc.get(bill.ref) || [];
  reversalInto(doc, bill, dated, read);
  marksInto(doc, bill, allocs, read);
  return doc;
}
/**
 * cashInputs → { documents, allocations }. A document's `posted` is what its entry posted INSIDE [start, end] (so the engine can take it out of the posted rows); `lines` is the whole entry.
 * Each document names its entryLines `gross_minor` (the bill's amount): the engine holds one whose lines do not add up to it.
 */
async function cashInputs(handle, entity, ctx, start, end) {
  const { bills, payments, allocRows, lines: posted, built } = await bookRows(handle, entity, end);
  const lines = await require('./books-asset-sale').cashLines(handle, entity, ctx, posted); /* ACC-620: an asset sale's document reads the sale, not the profit */
  const taxKit = require('./books-movedin-tax').kitOf(ctx.pack); /* null for a pack with more than one tax head (India reads documents, not these rows) */
  const builtFor = builtOf(built, ctx, taxKit, roleReaderOf(ctx));
  const byEntry = new Map();
  lines.forEach((line) => { const list = byEntry.get(line.entry_id) || []; list.push(line); byEntry.set(line.entry_id, list); });
  const waiting = smallestPayments(payments), allocByDoc = new Map();
  allocRows.forEach((row) => { const list = allocByDoc.get(row.doc) || []; list.push(row); allocByDoc.set(row.doc, list); });
  const datedOf = new Map(bills.map((bill) => [bill.ref, datedReversals(bill, allocByDoc.get(bill.ref) || [])]));
  const gone = (bill) => datedOf.get(bill.ref) && bill.reversed && bill.reversed_on < start; /* reversed before this period: paid and taken back both lie behind it, nothing of it is read */
  const read = { builtFor, byEntry, allocByDoc, waiting, datedOf, start, end };
  const documents = bills.filter((bill) => !gone(bill)).map((bill) => documentOf(bill, read));
  const billOf = new Map(bills.map((bill) => [bill.ref, bill]));
  const allocations = [].concat(...allocRows.filter((row) => !(billOf.get(row.doc) && gone(billOf.get(row.doc)))).map((row) => allocationsOf(row, billOf.get(row.doc), datedOf.get(row.doc))));
  const entryOf = {}; /* ref -> the bill's entry id: host-side only (books-credit-waits.applyToCash reads it; the engine never sees it as a document key) */
  bills.forEach((bill) => { entryOf[bill.ref] = String(bill.entry_id); });
  return { documents, allocations, entry_of: entryOf };
}
module.exports = { cashInputs, notesOf, allocationRows, labelOf, heldOf, waitsOnPayment, smallestPayments, taxSideRole };
