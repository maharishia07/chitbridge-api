'use strict';
/**
 * tests/support/move-in-myob-gl.cjs — A SYNTHETIC MYOB "General Ledger [Detail]" (example names, no real client), as a CSV and as the rows of a workbook, and the figures worked out
 * HERE by an independent sum (never by our reader). Layout as MYOB writes it: title rows, the FIRST account heading above the column header, each account a HEADING row
 * ("1-1110 | Cheque Account") over its lines, the column header repeated under each later heading, a Total row after each account, a zero line.
 * All money in cents; Open = the balance before the line (MYOB's own column), Dr positive.
 */
const ACCOUNTS = [
  ['1-1110', 'Cheque Account', 500000],
  ['1-1200', 'Trade Debtors', 0],
  ['2-1310', 'GST Collected', 0],
  ['2-1330', 'GST Paid', 0],
  ['4-1100', 'Sales', -100000],
  ['6-1100', 'Advertising', 0],
  ['5-1700', 'Advertising', 0] /* MYOB numbers are unique, names are not: the same name as an expense, in cost of sales */
];
/* [date, reference, type, description, [[account, dr, cr, tax]]] — every journal balances; GST is its own line */
const JOURNALS = [
  ['03/07/2026', 'INV001', 'Invoice', 'Sale; Example Customer A', [['1-1200', 110000, 0, 0], ['4-1100', 0, 100000, 10000], ['2-1310', 0, 10000, 0]]],
  ['10/07/2026', 'CR001', 'Invoice payment', 'Payment; Example Customer A', [['1-1110', 110000, 0, 0], ['1-1200', 0, 110000, 0]]],
  ['15/07/2026', '501', 'Spend money', 'Example Media Co', [['6-1100', 20000, 0, 2000], ['2-1330', 2000, 0, 0], ['1-1110', 0, 22000, 0]]],
  /* a discount line on a sale invoice: sale 500.00, discount 50.00, GST on the net 450.00 is 45.00 (the discount took 5.00 off GST Collected) */
  ['02/08/2026', 'INV002', 'Invoice', 'Sale; Example Customer B', [['1-1200', 49500, 0, 0], ['4-1100', 0, 50000, 5000], ['4-1100', 5000, 0, -500], ['2-1310', 0, 4500, 0]]],
  /* a refund received on an expense account (Receive Money): the GST of the refund goes to GST Collected, as MYOB books it */
  ['20/08/2026', 'RM001', 'Receive money', 'Refund; Example Media Co', [['1-1110', 5500, 0, 0], ['6-1100', 0, 5000, -500], ['2-1310', 0, 500, 0]]],
  ['05/09/2026', '502', 'Spend money', 'Example Media Co', [['6-1100', 10000, 0, 1000], ['2-1330', 1000, 0, 0], ['1-1110', 0, 11000, 0]]],
  /* a line with no amount (MYOB writes these for a voided document): the importer skips it */
  ['10/09/2026', '504', 'Spend money', 'Example Print Co', [['5-1700', 3000, 0, 0], ['1-1110', 0, 3000, 0]]],
  ['06/09/2026', '503', 'Invoice', 'Void', [['4-1100', 0, 0, 0]]]
];
const dollars = (cents) => (cents ? (cents / 100).toFixed(2) : '0.00');
const COLUMNS = ['Date', 'Reference number', 'Transaction type', 'Transaction description', 'Open ($)', 'Debit ($)', 'Credit ($)', 'Net activity ($)', 'Balance ($)', 'Tax amount ($)'];

/** the grid as MYOB lays it out (rows of cells; text only, as a CSV or a workbook holds it) */
function grid() {
  const out = [['Example Trading Pty Ltd'], ['General Ledger [Detail]'], ['1 July 2026 to 30 September 2026'], []];
  ACCOUNTS.forEach(([code, name, open], index) => {
    out.push([code + ' | ' + name]);
    out.push(COLUMNS.slice()); /* MYOB writes the column header under every account heading (the first heading sits just above the first header) */
    let running = open;
    const lines = [];
    JOURNALS.forEach(([date, ref, type, desc, parts]) => parts.filter((part) => part[0] === code).forEach(([, dr, cr, tax]) => lines.push({ date, ref, type, desc, dr, cr, tax })));
    lines.sort((a, b) => a.date.split('/').reverse().join('').localeCompare(b.date.split('/').reverse().join('')));
    lines.forEach((line) => {
      const before = running;
      running += line.dr - line.cr;
      out.push([line.date, line.ref, line.type, line.desc, dollars(before), line.dr ? dollars(line.dr) : '', line.cr ? dollars(line.cr) : '', dollars(line.dr - line.cr), dollars(running), dollars(line.tax)]);
    });
    out.push(['Total ' + code + ' | ' + name, '', '', '', '', '', '', '', dollars(running)]);
    out.push([]);
  });
  return out;
}
/** MYOB's Aged Receivables [Summary] at the cut-over date: Customer B owes 540.00, Customer C is in credit 45.00 → 495.00, the closing Trade Debtors above (49500 cents) */
const AGED = [['Example Customer B', 54000], ['Example Customer C', -4500]];
function agedGrid() {
  const out = [['Example Trading Pty Ltd'], ['Aged Receivables [Summary]'], ['As at 30 September 2026'], [], ['Name', 'Current', '1 - 30', '31 - 60', '61 - 90', '91 and over', 'Balance Due ($)']];
  AGED.forEach(([name, cents]) => out.push([name, dollars(cents), '0.00', '0.00', '0.00', '0.00', dollars(cents)]));
  out.push(['Total', dollars(AGED.reduce((sum, item) => sum + item[1], 0)), '', '', '', '', dollars(AGED.reduce((sum, item) => sum + item[1], 0))]);
  return out;
}
const agedCsv = () => agedGrid().map((row) => row.join(',')).join('\n') + '\n';

/** the MYOB file as a CSV (cells with a comma are quoted) */
function csv() {
  const quote = (cell) => (/[",\n]/.test(cell) ? '"' + cell.replace(/"/g, '""') + '"' : cell);
  return grid().map((row) => row.map(quote).join(',')).join('\n') + '\n';
}
/** the same file as the rows of a workbook (tests/xlsx-fixture.book) */
const rows = () => grid().map((row) => row.slice());

/** THEIR figures, summed here: net per account (Dr +) of the year's lines, the opening of a balance-sheet account, and what the opening file must carry */
function expected() {
  const lines = {};
  JOURNALS.forEach(([, , , , parts]) => parts.forEach(([code, dr, cr]) => { lines[code] = (lines[code] || 0) + dr - cr; }));
  const open = Object.fromEntries(ACCOUNTS.map(([code, , o]) => [code, o]));
  const carried = ACCOUNTS.filter(([code]) => /^[456789]/.test(code)).reduce((sum, [, , o]) => sum + o, 0); /* the profit-and-loss opening, to Retained earnings */
  const sheetOpen = ACCOUNTS.filter(([code]) => /^[123]/.test(code)).reduce((sum, [, , o]) => sum + o, 0);
  const gap = sheetOpen + carried; /* debits less credits of the opening file before Suspense */
  return { lines, open, carried, gap, ledgers: ACCOUNTS.length };
}
module.exports = { AGED, agedGrid, agedCsv, ACCOUNTS, JOURNALS, COLUMNS, grid, csv, rows, expected };
