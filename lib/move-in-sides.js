'use strict';
/**
 * lib/move-in-sides.js — WHICH LIST A MOVED-IN CONTACT BELONGS ON (CON-206, laneMoveIn1207, 7 Dec 2026).
 * A Xero / QuickBooks contacts export does not say customer or supplier, so one file added to one list put every supplier on the customer list (or both lists
 * filled when it was run twice). The two OPEN files say it: a name on the open invoices is a customer, a name on the open bills is a supplier.
 * OWNS      the names the two open files mention · the split of one contacts file into its lists (the planner itself stays move-in.js's, run once per list) · the credit-row sentence (CON-207)
 * CALLED BY lib/books-movein.js (reads the body) · lib/move-in.js PLANNERS.contacts (side 'auto')
 * FLOW      body.aged_receivable / aged_payable ──▶ namesOf (the SAME readers the open-bills kind uses) ──▶ plan: customer rows · supplier rows (one planner call each) ──▶ rows by line
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * OWNER     cb-connect
 * RISK      money (it decides which list a party is on; it posts nothing and computes nothing)
 * A name on BOTH files lands on the customer list with a sentence saying to run the file again as suppliers (that rerun merges onto the same party).
 * A name on NEITHER (a paid-up supplier owes nothing) is HELD, code `side`: its list is never guessed.
 */
const moveInLib = () => require('./move-in');
const squeeze = (text) => String(text == null ? '' : text).trim().replace(/\s+/g, ' ').toLowerCase();
/** a name as two files may spell it: case, spacing, dots and commas, a trailing Pty Ltd folded */
const plain = (text) => squeeze(text).replace(/[.,]/g, '').replace(/\s+(pty ?(ltd|limited)|proprietary limited)$/, '');
/** a report's total line is no contact */
const isTotal = (text) => /^(total|subtotal|grand total)\b/.test(squeeze(text));
const nameKey = (text) => 'n:' + plain(text);
const idKey = (text) => 'r:' + squeeze(text);

/** the contact names and their ids one open file mentions → a Set of keys, or a refusal that names the file */
function namesOf(csvText, label) {
  const reader = moveInLib();
  try {
    const parsed = reader.readFile({ csv: csvText });
    const columns = reader
      .guess('open_bills', parsed.headers)
      .guess.filter((item) => item.field)
      .map((item) => ({ incoming: item.incoming, field: item.field }));
    const names = new Set();
    reader.cells('open_bills', parsed, columns).forEach((row) => {
      if (squeeze(row.contact) && !isTotal(row.contact)) names.add(nameKey(row.contact));
      if (squeeze(row.contact_ref)) names.add(idKey(row.contact_ref));
    });
    return names;
  } catch (e) {
    if (e && e.refused) e.message = 'The ' + label + ' file that sorts the contacts: ' + e.message;
    throw e;
  }
}
/** { receivable, payable } name sets from the body's two open files; a missing file is an empty set */
function read(body) {
  const given = body || {};
  return {
    receivable: given.aged_receivable ? namesOf(String(given.aged_receivable), 'open invoices') : new Set(),
    payable: given.aged_payable ? namesOf(String(given.aged_payable), 'open bills') : new Set()
  };
}
const onFile = (set, row) => set.has(nameKey(row.name)) || (!!squeeze(row.source_ref) && set.has(idKey(row.source_ref)));
/** the list of one contact row: customer · supplier · both (named on both open files) · none (named on neither) */
function sideOf(row, sides) {
  const sells = onFile(sides.receivable, row),
    buys = onFile(sides.payable, row);
  return sells && buys ? 'both' : buys ? 'supplier' : sells ? 'customer' : 'none';
}
const BOTH_WORDS = 'It is on your open bills too: run this file again as suppliers to add it to that list.';
const NONE_WORDS = 'It is on neither open file (nothing owed either way), so its list is not guessed: load it again with the list picked (customers or suppliers).';
const withWords = (item, words) =>
  Object.assign({}, item, { why: item.why + ' ' + words, data: item.data ? Object.assign({}, item.data, { notes: (item.data.notes || []).concat([words]) }) : item.data });
const heldRow = (row) => ({ line: row.line, what: String(row.name || ''), action: 'hold', code: 'side', why: NONE_WORDS, data: null });

/** `planOneList` is the contacts planner for ONE list; this runs it once per list over that list's rows and puts the rows back in file order */
function plan(input, planOneList) {
  const sides = input.sides || { receivable: new Set(), payable: new Set() };
  const kinds = new Map(input.rows.map((row) => [row.line, sideOf(row, sides)]));
  const rowsFor = (wanted) => input.rows.filter((row) => kinds.get(row.line) === wanted);
  const sold = planOneList(Object.assign({}, input, { side: 'customer', rows: rowsFor('customer').concat(rowsFor('both')) }));
  const bought = planOneList(Object.assign({}, input, { side: 'supplier', rows: rowsFor('supplier') }));
  const rows = sold.rows
    .map((item) => (kinds.get(item.line) === 'both' ? withWords(item, BOTH_WORDS) : item))
    .concat(bought.rows, rowsFor('none').map(heldRow))
    .sort((first, second) => first.line - second.line);
  const notes = sides.receivable.size || sides.payable.size ? [] : ['No open invoices or bills file was given, so no contact could be sorted.'];
  return { rows, side: null, notes }; /* each row names its own list; the proof's side CHECK takes customer, supplier or null */
}

/** CON-207: what a credit row says it is — a party-level credit, never tied to one invoice (the file does not name it) */
const creditNote = (bill) => (bill.amt < 0 ? ['a credit lowers ' + bill.p.name + "'s balance; it is not tied to one invoice"] : []);

module.exports = { read, plan, sideOf, namesOf, creditNote };
