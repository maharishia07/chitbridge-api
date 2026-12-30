// @stage tested
// @stage-note [BOOKS · MOVE IN · PAYMENT LINKS] a practice moves in the report that says which invoice or bill each payment paid, so the cash-basis tax is released by what was really paid.
'use strict';
/**
 * lib/move-in-pay-links.js — THE PAYMENT-TO-INVOICE LINKS OF A MOVE-IN (REQ-MOVEIN-CUTOVER-CASH rev 5 section 10, the owner 17 Dec 2026: "import Xero's payment reports").
 * OWNS      the `payment_links` kind (one row per payment applied to one invoice or bill) · billOwners · heldRefs · openingKey · sayAlreadyIn (the references the open bills and the payment links find already held, and a second trial balance or open list for a date already moved in) · its dry run (planLinks, pure) · its world read (worldOf) · its write (applyLinks)
 * CALLED BY lib/move-in.js (KINDS, PLANNERS, world, apply) · lib/books-movein.js (the side of the file)
 * FLOW      their payment report row (paid on · invoice number · contact · amount) ──▶ the moved-in INVOICE or BILL (by number, else by contact + invoice date + total) and the moved-in PAYMENT
 *           (by contact + day + amount, with money left) ──▶ ONE allocation through move-in-ledger.allocateTo (the writer CON-203 uses) ──▶ the cash reader (books-cash-docs) sees the payment
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * OWNER     cb-connect
 * RISK      money
 * ⭐ NO GST IS WORKED OUT HERE AND NO SECOND CASH CALCULATION: the file only says which payment paid which document. books-cash-docs reads the allocation and the pack's returns.basis releases the GST by amount paid.
 * Nothing is guessed: a row that finds no invoice, no payment, or two of either is HELD and listed with its sentence; a credit note, an overpayment and a prepayment are listed, never linked here
 * (the engine holds a document with a credit note, R9; an overpayment has no invoice). A payment or invoice before the day the books start is "settled before the books" (skipped, counted), not a gap.
 */
const HOLD = { invoice: 'invoice', payment: 'payment', credit_note: 'credit_note', overpayment: 'overpayment' };
const OTHER_HOLDS = { party: 'party', amount: 'amount', date: 'date' }; /* the codes the other kinds already say */
const KINDS_OF_ROW = [['credit_note', /credit/i], ['overpayment', /over\s*payment|prepayment|advance/i]]; /* a row's own word for what it is; anything else is a plain payment */
const trimmed = (value, size) => String(value == null ? '' : value).trim().replace(/\s+/g, ' ').slice(0, size || 200);
const lower = (value) => trimmed(value).toLowerCase();
const same = (left, right) => String(left).trim().toLowerCase() === String(right).trim().toLowerCase();

/** the fields of the kind: Xero's Receivable / Payable Invoice Detail and QuickBooks' Invoices and Received Payments / Bills and Applied Payments, as one tidy row per payment */
function kinds() {
  return {
    payment_links: {
      label: 'Payments and the invoice or bill each one paid',
      fields: [
        { key: 'paid_on', label: 'Payment date', req: true, syn: ['payment date', 'date', 'date paid', 'paid on', 'paid date', 'date of payment', 'payment dt'] },
        { key: 'invoice_no', label: 'Invoice or bill number', req: true, syn: ['invoice number', 'invoice no', 'bill number', 'bill no', 'invoice #', 'doc number', 'num', 'number', 'reference'] },
        { key: 'contact', label: 'Contact', req: true, syn: ['contact', 'contact name', 'customer', 'supplier', 'vendor', 'name', 'customer name', 'supplier name'] },
        { key: 'amount_paid', label: 'Amount paid on it', req: true, syn: ['amount paid', 'paid', 'payment amount', 'applied amount', 'amount applied', 'payment'] },
        { key: 'invoice_date', label: 'Invoice date', req: false, syn: ['invoice date', 'bill date', 'issue date', 'txn date'] },
        { key: 'invoice_total', label: 'Invoice total', req: false, syn: ['invoice total', 'bill total', 'invoice amount', 'gross', 'total'] },
        { key: 'pay_type', label: 'Payment type', req: false, syn: ['payment type', 'type', 'transaction type', 'applied as'] }
      ]
    }
  };
}

/** what the row is: 'payment' (the plain case), 'credit_note' or 'overpayment', from its own type word */
const rowKindOf = (word) => (KINDS_OF_ROW.find((pair) => pair[1].test(String(word || ''))) || ['payment'])[0];

/** hand the world a row of the plan reads: the moved-in documents of the side and the payments with money left, by party; copies the planner may use up */
function stock(world) {
  const links = (world && world.links) || { bills: [], payments: [], firstDay: null };
  return { firstDay: links.firstDay || null, bills: links.bills.map((bill) => Object.assign({}, bill)), payments: links.payments.map((pay) => Object.assign({}, pay)) };
}
/** the one invoice or bill a row names: by its number, else by contact + invoice date + total (never by amount alone); { bill } | { none } | { many } */
function billOf(row, party, stockOf, minor) {
  const mine = stockOf.bills.filter((bill) => bill.party_id === String(party.party_id));
  const byNo = mine.filter((bill) => row.invoice_no && same(bill.ref, row.invoice_no));
  const found = byNo.length ? byNo : mine.filter((bill) => row.invoice_date && row.invoice_total && bill.doc_date === row.invoice_date && bill.gross_minor === minor(row.invoice_total));
  return found.length === 1 ? { bill: found[0] } : found.length ? { many: found.length } : { none: true };
}
/** the one moved-in payment this row was paid by: this contact, this day, money left that covers it (an exact amount first, else the smallest that covers) */
function payOf(row, party, stockOf) {
  const fits = stockOf.payments.filter((one) => one.party_id === String(party.party_id) && one.day === row.paid_on && one.left_minor >= row.minor);
  const exact = fits.filter((one) => one.left_minor === row.minor);
  const pool = (exact.length ? exact : fits).slice().sort((a, b) => a.left_minor - b.left_minor);
  return pool[0] || null;
}
/** the sentence of a row that links nothing */
const heldSentence = {
  invoice: (row) => 'No moved-in invoice or bill ' + row.invoice_no + ' for this contact' + (row.invoice_date ? ' (' + row.invoice_date + ')' : '') + ' — listed, not guessed.',
  invoice_many: (row) => 'More than one moved-in document fits ' + row.invoice_no + ' for this contact — listed, not guessed.',
  payment: (row, words) => 'No moved-in payment from this contact on ' + row.paid_on + ' with ' + words + ' left — listed, not guessed.',
  credit_note: () => 'A credit note applied to an invoice is listed, not linked: the cash basis holds a document with a credit note and says so.',
  overpayment: () => 'An overpayment or prepayment has no invoice to link: it stays on account.',
  amount: (row, words, left) => 'The payment is ' + words + ' but only ' + left + ' of the invoice is still unpaid — listed, not linked.'
};

/** one row of the file read to its numbers and words → { row } | { hold } (a bad date or amount) */
function readRow(item, deps, currency) {
  const paid_on = deps.isoDate(item.paid_on), minor = deps.toMinor(item.amount_paid, currency);
  if (!paid_on) return { hold: [OTHER_HOLDS.date, 'The payment date on line ' + item.line + ' is not a date.'] };
  if (minor === null || minor <= 0) return { hold: [OTHER_HOLDS.amount, 'The amount paid on line ' + item.line + ' is not an amount above nothing.'] };
  return { row: { paid_on, minor, invoice_no: deps.trimmed(item.invoice_no, 60), invoice_date: deps.isoDate(item.invoice_date), invoice_total: item.invoice_total, kind: rowKindOf(item.pay_type) } };
}

/** a plan row that links nothing: 'hold' (code, sentence) or 'skip' (settled before the books) */
const stopRow = (item, what, action, code, why) => ({ line: item.line, what, action, why, code: code || undefined, data: null });
/** the invoice or bill and the payment one row names → { found, pay } | a stop row; settled history is a skip, the rest a hold */
function findBoth(item, what, row, party, context) {
  const before = context.left.firstDay && (row.paid_on < context.left.firstDay || (row.invoice_date && row.invoice_date < context.left.firstDay));
  const found = billOf(row, party, context.left, (value) => context.deps.toMinor(value, context.currency));
  if (!found.bill) return before ? stopRow(item, what, 'skip', null, 'Settled before your books start (' + context.left.firstDay + '): nothing to link.') : stopRow(item, what, 'hold', HOLD.invoice, found.many ? heldSentence.invoice_many(row) : heldSentence.invoice(row));
  const paid = payOf(row, party, context.left);
  if (!paid) return row.paid_on < context.left.firstDay ? stopRow(item, what, 'skip', null, 'Paid before your books start (' + context.left.firstDay + '): nothing to link.') : stopRow(item, what, 'hold', HOLD.payment, heldSentence.payment(row, context.words(row.minor)));
  if (row.minor > found.bill.open_minor) return stopRow(item, what, 'hold', OTHER_HOLDS.amount, heldSentence.amount(row, context.words(row.minor), context.words(found.bill.open_minor)));
  return { bill: found.bill, paid };
}
/** one file row → its plan row: a link ('add'), a settled-history 'skip', or a 'hold' with its code and sentence; uses up the money it links */
function planRow(item, context) {
  const what = [context.deps.trimmed(item.contact, 150), context.deps.trimmed(item.invoice_no, 60)].filter(Boolean).join(' · '), read = readRow(item, context.deps, context.currency);
  if (read.hold) return stopRow(item, what, 'hold', read.hold[0], read.hold[1]);
  const row = read.row, party = context.parties.get(context.deps.lower(item.contact));
  if (row.kind !== 'payment') return stopRow(item, what, 'hold', HOLD[row.kind], heldSentence[row.kind](row));
  if (!party) return stopRow(item, what, 'hold', OTHER_HOLDS.party, 'The contact "' + context.deps.trimmed(item.contact) + '" is not on your ' + context.flag + ' list: move the contacts in first.');
  const both = findBoth(item, what, row, party, context);
  if (!both.bill) return both;
  both.bill.open_minor -= row.minor;
  both.paid.left_minor -= row.minor;
  const link = { side: context.side, party_id: party.party_id, name: party.name, credit_ref: both.paid.ref, against_ref: both.bill.ref, amount_minor: row.minor, date: row.paid_on };
  return { line: item.line, what, action: 'add', why: context.words(row.minor) + ' of ' + row.invoice_no + ' paid on ' + row.paid_on + '.', data: link };
}

/** the dry context: one plan row per file row, in file order */
function planLinks(input) {
  const deps = Object.assign({}, require('./move-in'), { trimmed, lower }), currency = input.currency || input.pack.currency;
  const side = input.side === 'payable' ? 'payable' : 'receivable', flag = side === 'payable' ? 'supplier' : 'customer';
  const context = { deps, currency, side, flag, words: (minor) => deps.moneyWords(minor, currency), parties: deps.billParties_(input.world || {}, flag, input.source).byName, left: stock(input.world) };
  const rows = input.rows.map((item) => planRow(item, context));
  return { rows, refusal: null, notes: ['Nothing is worked out here: each payment is linked to the invoice or bill it paid, and the tax is released by the cash basis as before. A row that finds nothing is listed, never guessed.'] };
}

/* undone: every entry that opened this reference for this party has been reversed, so the bill is no longer there to protect (books-store.itemOwners, with that one mark) */
const HELD_REFS_SQL = `SELECT p.ref, p.party_id, bool_and(EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = p.entity_id AND r.reverses_entry_id = p.entry_id)) AS undone
    FROM party_item p WHERE p.entity_id = $1 AND p.account_id = $2 AND p.ref = p.against_ref AND p.ref_kind <> 'reversal' AND p.ref = ANY($3::text[]) GROUP BY p.ref, p.party_id`;
/** which of the file's references the control account already holds, and for whom — ONE read; `readText` is the importer's own cell reader (move-in.js trimmed) */
async function billOwners(conn, entity, chart, options, readText) {
  const role = options.side === 'payable' || options.side === 'supplier' ? 'creditors' : 'debtors';
  const control = (chart || []).find((x) => x.role === role),
    refs = Array.from(new Set((options.rows || []).map((x) => readText(x.invoice_no, 60)).filter(Boolean)));
  if (!control || !refs.length) return [];
  return require('../db').trySavepoint(conn, async () => (await conn.query(HELD_REFS_SQL, [entity, control.account_id, refs])).rows, []);
}

/** the day of each document (bill or payment on account) of one control ledger: its own document date, else the day its entry posted (a moved-in journal sets no document date): { ref → 'YYYY-MM-DD' } */
async function dayOf(handle, entity, accountId) {
  const found = await handle.query(
    `SELECT p.ref, COALESCE(p.doc_date, e.posting_date)::text AS day FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id
      WHERE p.entity_id = $1 AND p.account_id = $2 AND p.ref = p.against_ref AND p.ref_kind IN ('bill', 'on_account')`,
    [entity, accountId]
  );
  return new Map(found.rows.map((row) => [String(row.ref), row.day]));
}
/** the moved-in documents of the side and their payments with money left, read once: { bills, payments, firstDay } */
async function worldOf(handle, entity, chart, options, setting) {
  const role = options.side === 'payable' || options.side === 'supplier' ? 'creditors' : 'debtors', control = (chart || []).find((account) => account.role === role);
  if (!control) return { bills: [], payments: [], firstDay: null };
  const items = await require('./books-store').items(handle, entity, null, control.account_id), nets = new Map(), reversed = new Set(), days = await dayOf(handle, entity, control.account_id);
  items.forEach((item) => { nets.set(item.against_ref, (nets.get(item.against_ref) || 0) + item.amount_minor); if (item.ref_kind === 'reversal') reversed.add(String(item.reverses)); });
  const standing = (item) => item.ref === item.against_ref && !reversed.has(item.ref), base = (item) => ({ ref: item.ref, party_id: String(item.party_id), day: days.get(item.ref) || null });
  const bills = items.filter((item) => standing(item) && item.ref_kind === 'bill').map((item) => { const one = base(item); return { ref: one.ref, party_id: one.party_id, doc_date: one.day, gross_minor: Math.abs(item.amount_minor), open_minor: Math.abs(nets.get(item.ref) || 0) }; });
  const payments = items.filter((item) => standing(item) && item.ref_kind === 'on_account').map((item) => Object.assign(base(item), { left_minor: Math.abs(nets.get(item.ref) || 0) }));
  const Books = require('./books');
  return { bills, payments, firstDay: setting ? Books.ledgerStart(setting, Books.packOf(setting)) : null };
}

/** apply: each planned link is ONE allocation on its own savepoint through the writer the books already have; a refusal holds THAT row only */
async function applyLinks(handle, entity, planned, ctx, out) {
  planned.rows.filter((item) => item.action === 'skip').forEach((item) => { out.skipped++; out.rows.push({ line: item.line, what: item.what, why: item.why }); });
  let step = 0;
  for (const item of planned.rows.filter((row) => row.action === 'add')) {
    const data = item.data, mark = 'mi_pl_' + ++step;
    try {
      await require('./move-in-ledger').allocateTo(handle, entity, ctx, mark, data);
      out.added++;
    } catch (error) {
      out.held++;
      out.rows.push({ line: item.line, what: item.what, why: String(error.message || error), code: 'refused' });
    }
  }
  return out;
}

/** the references the shop holds, as the open-bills planner reads them: who each belongs to, and which are still open (ref|party) */
function heldRefs(found) {
  const rows = found || [];
  return { owners: new Map(rows.map((row) => [String(row.ref), String(row.party_id)])), open: new Set(rows.filter((row) => !row.undone).map((row) => row.ref + '|' + row.party_id)) };
}

/* NO SILENT LOSS: a trial balance, and the open list of one side, post once for a date (the replay key holds no figure), so a second file holding OTHER figures would post nothing. Preview and import read this one answer. */
/** the replay key of that ONE opening entry: move-in.js writes it, the second-file answer reads it */
const openingKey = (kind, side, asAt, clientRef) => clientRef || 'movein:' + (kind === 'trial_balance' ? 'tb' : side || 'receivable') + ':' + asAt;

/** the live moved-in entry of this file's kind, side and date, or null: the same key the import posts under (a reversed one is passed over) */
async function postedOpening(db, entity, plan, request) {
  const ref = await require('./move-in').freeOpeningRef(db, entity, openingKey(plan.kind, plan.side, request.as_at, request.client_ref));
  return require('./books-store').entryBySource(db, entity, 'opening:' + require('./books-input').clientRef(ref));
}

/** one bill as the posting keeps it: who, which document, how much (the sign is the side's), and the due day when the file gives one */
const billKey = (party, ref, minor) => party + '|' + String(ref).toUpperCase() + '|' + Math.abs(Number(minor));

/** the file's bills that the entry does not hold */
async function otherBills(db, entity, entryId, adds) {
  const found = await db.query('SELECT party_id, ref, amount_minor, due_date::text AS due_date FROM party_item WHERE entity_id = $1 AND entry_id = $2 AND ref = against_ref', [entity, entryId]);
  const held = new Map(found.rows.map((row) => [billKey(row.party_id, row.ref, row.amount_minor), row.due_date]));
  return adds.filter(({ data }) => {
    const key = billKey(data.party_id, data.bill_ref, data.dr_minor || data.cr_minor);
    return !held.has(key) || (!!data.due_date && held.get(key) !== String(data.due_date));
  });
}

/* each ledger the file names, with what the entry put on it; Suspense is marked, it also takes the entry's own difference */
const ENTRY_FIGURES_SQL = `SELECT a.code, a.role, coalesce(sum(l.dr_minor - l.cr_minor), 0)::bigint AS net FROM ledger_account a
    LEFT JOIN journal_line l ON l.entity_id = a.entity_id AND l.account_id = a.account_id AND l.entry_id = $2 WHERE a.entity_id = $1 AND a.code = ANY($3::text[]) GROUP BY a.code, a.role`;
/** the file's trial balance figures that differ from the entry's, ledger by ledger */
async function otherFigures(db, entity, entryId, adds, currency) {
  const money = require('./books-money-ops');
  const found = await db.query(ENTRY_FIGURES_SQL, [entity, entryId, adds.map((row) => String(row.data.code))]);
  const held = new Map(found.rows.map((row) => [String(row.code), row]));
  return adds.filter(({ data }) => {
    const one = held.get(String(data.code));
    return !one || (one.role !== 'suspense' && Number(one.net) !== money.diffMinor(data.dr_minor, data.cr_minor, currency));
  });
}

/** per kind of file: how its other rows are found, the code a held row carries, and the words */
const SECOND_FILE = {
  open_bills: { others: otherBills, code: 'bill_key', of: 'Open bills of ', are: 'are', these: 'the open bills of this date are', noun: 'bill',
    way: (entryNo, them) => 'To add ' + them + ', reverse ' + entryNo + ' in the Day book while none of its bills is paid, then move in one file that holds all the bills.' },
  trial_balance: { others: otherFigures, code: 'refused', of: 'The trial balance of ', are: 'is', these: 'the trial balance of this date is', noun: 'figure',
    way: () => 'To change a figure, pass a journal for the difference in the Day book.' }
};

/** the sentence both doors show */
function words(kind, asAt, entryNo, count) {
  const one = count === 1, rule = SECOND_FILE[kind];
  return rule.of + require('./books-lock-note').dayWords(asAt) + ' ' + rule.are + ' already in (' + entryNo + '). This file has ' + count + ' other ' + rule.noun + (one ? '' : 's') + '. ' +
    (one ? 'It was' : 'They were') + ' not added. ' + rule.way(entryNo, one ? 'it' : 'them');
}

/** every row held, with the entry and the count of the other rows, when the date is already moved in and the file holds other rows */
async function sayAlreadyIn(db, entity, plan, request, currency) {
  const rule = SECOND_FILE[plan.kind], adds = plan.rows.filter((row) => row.action === 'add');
  if (!rule || plan.refusal || !adds.length) return;
  const posted = await postedOpening(db, entity, plan, request);
  if (!posted) return;
  const others = await rule.others(db, entity, posted.entry_id, adds, currency);
  if (!others.length) return; /* the same file, or a part of it: the replay answers it */
  adds.forEach((row) => {
    Object.assign(row, { action: 'hold', code: rule.code, why: (others.includes(row) ? 'Not added: ' + rule.these + ' already in as ' : 'Already in, as ') + posted.entry_no + '.' });
    delete row.data;
  });
  Object.assign(plan.counts, { add: 0, hold: plan.counts.hold + adds.length });
  plan.notes = plan.notes.concat(words(plan.kind, request.as_at, posted.entry_no, others.length));
}


module.exports = { kinds, planLinks, worldOf, billOwners, heldRefs, openingKey, sayAlreadyIn, applyLinks, rowKindOf, HOLD };
