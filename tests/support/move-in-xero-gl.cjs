'use strict';
/**
 * tests/support/move-in-xero-gl.cjs — an ANONYMISED Xero-style ledger of a small cash-basis shop (example data, no real client): the journals, the opening trial
 * balance, and THEIR closing trial balance worked out here by an independent sum (never by our reader). The headers are the journal-shaped contract of
 * lib/move-in-ledger (columns confirmed by a person); real Xero report headers are INFERRED (REQ-MOVE-IN-QB-XERO-HISTORY section 3.1).
 */
const OPENING = [['Business Bank Account', '090', 500000, 0], ['Retained Earnings', '960', 0, 500000]]; /* as at 2026-06-30, cents */
/* [journal, date, source, reference, [[account, code, dr, cr], …]] — cents */
const JOURNALS = [
  [1, '2026-07-03', 'ACCREC', 'INV-001', [['Accounts Receivable', '610', 110000, 0, 'Bondi Pet Supplies'], ['Sales', '200', 0, 100000], ['GST', '820', 0, 10000]]],
  [2, '2026-07-10', 'ACCRECPAYMENT', 'INV-001', [['Business Bank Account', '090', 110000, 0], ['Accounts Receivable', '610', 0, 110000, 'Bondi Pet Supplies']]],
  [3, '2026-07-15', 'ACCPAY', 'BILL-9', [['Advertising', '400', 20000, 0], ['GST', '820', 2000, 0], ['Accounts Payable', '800', 0, 22000, 'Harbour Media']]],
  [4, '2026-08-02', 'ACCPAYPAYMENT', 'BILL-9', [['Accounts Payable', '800', 22000, 0, 'Harbour Media'], ['Business Bank Account', '090', 0, 22000]]],
  [5, '2026-08-20', 'CASHREC', 'RCPT-5', [['Business Bank Account', '090', 55000, 0], ['Sales', '200', 0, 50000], ['GST', '820', 0, 5000]]],
  [6, '2026-09-05', 'MANJOURNAL', 'JNL-6', [['Bank Fees', '404', 1500, 0], ['Business Bank Account', '090', 0, 1500]]],
  [7, '2026-09-30', 'ACCREC', 'INV-002', [['Accounts Receivable', '610', 33000, 0, 'Bondi Pet Supplies'], ['Sales', '200', 0, 33000]]]
];
const money = (cents) => (cents ? (cents / 100).toFixed(2) : '');
const quote = (cell) => '"' + String(cell).replace(/"/g, '""') + '"';
const csv = (header, rows) => [header].concat(rows).map((row) => row.map(quote).join(',')).join('\n') + '\n';

/** the opening trial balance file (as at 2026-06-30) */
const openingCsv = () => csv(['Account', 'Debit', 'Credit'], OPENING.map(([name, code, dr, cr]) => [name + ' (' + code + ')', money(dr), money(cr)]));
/** the journal file: one row per journal line, in file order (a re-sort must not matter: see the test) */
function ledgerCsv(withNumbers = true) {
  const rows = [];
  JOURNALS.forEach(([no, date, source, reference, lines]) => lines.forEach(([name, code, dr, cr, contact]) => rows.push([date, withNumbers ? no : '', source, reference, name + ' (' + code + ')', money(dr), money(cr), contact || ''])));
  return csv(['Date', 'Journal Number', 'Source', 'Reference', 'Account', 'Debit', 'Credit', 'Contact'], rows);
}
/** THEIR closing trial balance, summed here: net per account (Dr +) over the opening and every journal, nil accounts left out */
function theirNet(journals = JOURNALS) {
  const net = new Map(),
    names = new Map();
  const add = (name, code, cents) => { names.set(code, name); net.set(code, (net.get(code) || 0) + cents); };
  OPENING.forEach(([name, code, dr, cr]) => add(name, code, dr - cr));
  journals.forEach((journal) => journal[4].forEach(([name, code, dr, cr]) => add(name, code, dr - cr)));
  return Array.from(net.entries()).filter(([, cents]) => cents).map(([code, cents]) => ({ name: names.get(code), code, cents }));
}
function theirTbCsv(journals, tweak) {
  const rows = theirNet(journals).map(({ name, code, cents }) => { const c = tweak && tweak[code] ? cents + tweak[code] : cents; return [name + ' (' + code + ')', money(Math.max(c, 0)), money(Math.max(-c, 0))]; });
  return csv(['Account', 'Debit', 'Credit'], rows);
}
module.exports = { OPENING, JOURNALS, openingCsv, ledgerCsv, theirNet, theirTbCsv };
