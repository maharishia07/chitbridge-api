// @stage tested
// @stage-note [BOOKS · MOVE IN · MYOB] MYOB's General Ledger [Detail] export (account HEADINGS above their lines) is read as the three files a move-in takes: the chart, the opening balances, the journals.
'use strict';
/**
 * lib/move-in-myob.js — MYOB Business / AccountRight's GENERAL LEDGER [DETAIL] AS A MOVE-IN FILE (Athi, 11 Dec 2026: "build the MYOB move-in now").
 *
 * MYOB writes each account as a HEADING row ("1-1110 | Cheque Account") above its lines, repeats the column header under each account, puts the first heading just above the
 * header, and ends with title, total and blank rows. The columns: Date · Reference number · Transaction type · (Transaction description) · Open · Debit · Credit · Net activity · Balance
 * · Tax amount. The rule that carries a heading down to its lines is the one already written and proven on a real file in the anonymiser (PM/requests/ChitBridge-Anonymiser.html,
 * headingOf / carryAccounts); this is that rule, ported, once. A file that already has an account column (the anonymised copy) is read as it stands.
 *
 * OWNS      shape(kind, grid, deps): the file's cells → { headers, rows } for the kind it is read as — accounts (each account once, its type = its MYOB number), trial_balance
 *           (the OPENING balance of each account: the Open figure of its first line; the profit-and-loss accounts' openings, which MYOB has not rolled up, go to Retained earnings
 *           so the year starts clean), general_ledger (one row per line with its account carried down)
 * CALLED BY lib/move-in.js readInput (the one reader of an upload for a kind and a source)
 * FLOW      grid (rows of cells, from lib/move-in gridOf) ──▶ shape ──▶ the same { headers, rows } every other move-in file is ──▶ guess · cells · plan (lib/move-in, unchanged)
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * OWNER     cb-connect
 * RISK      money
 * ⭐ NOTHING HERE COMPUTES TAX OR POSTS: GST is a line on its own account (GST Collected, GST Paid) and is carried as it stands; a line with no amount is left for the journal
 *    planner to skip. Amounts are read at two decimals (Australian dollars: MYOB Business AU). One file is shaped once per kind; the person runs accounts, then trial_balance, then general_ledger.
 */
const csvPreflight = require('./csv-preflight');

const KINDS = ['accounts', 'trial_balance', 'general_ledger', 'contacts', 'open_bills'];
const AGED_KINDS = ['contacts', 'open_bills']; /* the Aged Receivables / Aged Payables report, read as the contacts and as their balances */
const AGED_NAME = ['name', 'colastname', 'customer', 'supplier', 'contact'];
const AGED_BALANCE = ['balancedue', 'balance', 'total', 'totaldue'];
const AGED_REF = 'Moved in from MYOB'; /* the reference of each balance: the placeholder's own name (lib/move-in-placeholder) */
const SCAN_ROWS = 40; /* a title block sits above the column header: look this far */
const OPEN_EQUITY = 'Retained earnings'; /* the name of the pack's retained-earnings ledger (engines reg-au, role retained); the trial-balance planner finds it by name */
const OPEN_SUSPENSE = 'Suspense'; /* the pack's suspense ledger (role suspense): the opening of an account MYOB's file leaves out (it has no lines) */
const CODE = /^\d-\d{3,5}$/;
const HEADING = /^(\d-\d{3,5})\s*[|:–-]?\s*(\S.*)$/;
const NOT_HEADING = /^(total|net\b|closing|opening|beginning|ending|balance|grand total|report|printed|page)/i;

const text = (value) => String(value == null ? '' : value).trim();
/** a column title as one word: "Debit ($)" → "debit", "Net activity ($)" → "netactivity" */
const titleKey = (value) => text(value).toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z]/g, '');
const refuse = (reason, deps) => deps.badRequest(reason);
const cents = (value) => {
  const read = csvPreflight.looseNumber(text(value));
  return read.value === null || read.value === undefined ? 0 : Math.round(read.value * 100);
};
const money = (minor) => (Math.abs(minor) / 100).toFixed(2);

/** the row that holds the column titles: has a Date column and a Debit or Credit column — its index, or -1 */
function headerRowOf(grid) {
  for (let at = 0; at < Math.min(grid.length, SCAN_ROWS); at++) {
    const keys = grid[at].map(titleKey);
    if (keys.includes('date') && (keys.includes('debit') || keys.includes('credit'))) return at;
  }
  return -1;
}

/** a heading row ("1-1110 | Cheque Account", or the number and the name in two cells) → { code, name }; null for a line, a total, a title or a blank row */
function headingOf(row, columns, isoDate) {
  if (columns.date.some((at) => isoDate(row[at]))) return null; /* a DATE in the date column: a line (the heading's own text may sit in that column too) */
  if (columns.money.some((at) => text(row[at]))) return null;
  const first = row.findIndex((cell) => text(cell));
  if (first < 0 || first > 1) return null;
  const cell = text(row[first]),
    next = text(row[first + 1]);
  if (NOT_HEADING.test(cell)) return null;
  if (CODE.test(cell) && next) return { code: cell, name: next };
  const found = HEADING.exec(cell);
  return found ? { code: found[1], name: found[2].trim() } : null;
}

/** the column positions the shape needs, by their titles */
function columnsOf(head) {
  const keys = head.map(titleKey),
    at = (name) => keys.indexOf(name);
  const ownColumns = { code: keys.findIndex((key) => key === 'accountcode' || key === 'accountnumber'), name: keys.findIndex((key) => key === 'accountname' || key === 'account') };
  return {
    keys,
    date: [at('date')],
    money: ['open', 'debit', 'credit', 'netactivity', 'balance'].map(at).filter((index) => index >= 0),
    open: at('open'),
    own: ownColumns.code >= 0 || ownColumns.name >= 0 ? ownColumns : null
  };
}

/** a row that is the column titles again (MYOB writes them under every account heading): at least half of the titled cells equal the header's */
function repeatsHeader(row, head) {
  const named = head.map((cell, index) => (text(cell) ? index : -1)).filter((index) => index >= 0);
  return named.filter((index) => text(row[index]) === text(head[index])).length * 2 >= named.length;
}

/** the first account heading, which MYOB puts just above the column header (null when the file has an Account column instead) */
function firstHeading(grid, at, columns, deps) {
  return grid
    .slice(Math.max(0, at - 3), at)
    .map((row) => headingOf(row, columns, deps.isoDate))
    .filter(Boolean)
    .pop() || null;
}

/** the account of one dated line: its own columns when the file has them, else the heading carried down; a refusal when there is none */
function accountOfLine(row, columns, current, deps) {
  const code = columns.own ? text(row[columns.own.code]) : current && current.code,
    name = columns.own ? text(row[columns.own.name]) : current && current.name;
  if (!code && !name) throw refuse('A line dated ' + text(row[columns.date[0]]) + ' has no account above it: the file must keep the account headings (or have an Account column).', deps);
  return { code, name };
}

/** the file as its lines: [{ code, name, cells }] — the account carried down from the heading above, a repeated column title and every row that is not a dated line dropped */
function linesOf(grid, deps) {
  const at = headerRowOf(grid);
  if (at < 0) throw refuse('That does not look like a MYOB General Ledger [Detail] file: no row has a Date column and a Debit or Credit column. Export "General Ledger [Detail]" with the Reference number, Debit and Credit columns.', deps);
  const head = grid[at],
    columns = columnsOf(head),
    lines = [];
  let current = columns.own ? null : firstHeading(grid, at, columns, deps);
  grid.slice(at + 1).forEach((row) => {
    if (repeatsHeader(row, head)) return;
    const found = columns.own ? null : headingOf(row, columns, deps.isoDate);
    if (found) current = found;
    else if (deps.isoDate(row[columns.date[0]])) lines.push(Object.assign(accountOfLine(row, columns, current, deps), { cells: row })); /* anything else is a title, a total, a blank */
  });
  return { head, columns, lines };
}

/** each account once, in file order: [{ code, name, open (cents, Dr +) }] — the Open figure is the first line's */
function accountsOf(read) {
  const seen = new Map();
  read.lines.forEach((line) => {
    const key = line.code || line.name;
    if (!seen.has(key)) seen.set(key, { code: line.code, name: line.name, open: read.columns.open >= 0 ? cents(line.cells[read.columns.open]) : null });
  });
  return Array.from(seen.values());
}

/** the aged report's header row: a name column and a balance column (the LAST one: the ageing buckets sit between) → { at, name, balance } or null */
function agedHeaderOf(grid) {
  for (let at = 0; at < Math.min(grid.length, SCAN_ROWS); at++) {
    const keys = grid[at].map(titleKey),
      name = keys.findIndex((key) => AGED_NAME.includes(key));
    let balance = -1;
    keys.forEach((key, index) => {
      if (AGED_BALANCE.includes(key)) balance = index;
    });
    if (name >= 0 && balance > name) return { at, name, balance };
  }
  return null;
}

/** the aged report as the contacts file or the balances file: one row per name with a balance (a total row and a nil balance are left out) → { headers, rows } */
function agedFile(kind, grid, head) {
  const people = grid
    .slice(head.at + 1)
    .map((row) => ({ name: text(row[head.name]), minor: cents(row[head.balance]) }))
    .filter((item) => item.name && item.minor && !/^(total|totals|grand total)\b/i.test(item.name));
  if (kind === 'contacts') return { headers: ['Name'], rows: people.map((item) => ({ Name: item.name })) };
  const signed = (minor) => (minor < 0 ? '-' : '') + money(minor);
  return { headers: ['Contact', 'Invoice number', 'Amount still owed'], rows: people.map((item) => ({ Contact: item.name, 'Invoice number': AGED_REF, 'Amount still owed': signed(item.minor) })) };
}

/** the number's class: 1 assets · 2 liabilities · 3 equity are the balance sheet; 4 to 9 are the year's profit and loss (MYOB 1- to 9-, help.myob.com.au › Set up accounts) */
const isBalanceSheet = (code) => /^[123]/.test(code || '');

/** MYOB's NUMBER is unique, its name is not (a real file has "Clothing" as income 4-1112 and as cost of sales 5-1700): a name used twice carries its number, so the two do not land on one ledger */
function accountsFile(read) {
  const list = accountsOf(read),
    used = list.reduce((seen, item) => seen.set(item.name, (seen.get(item.name) || 0) + 1), new Map());
  const named = (item) => (used.get(item.name) > 1 ? item.name + ' (' + item.code + ')' : item.name);
  return { headers: ['Account code', 'Account name', 'Account type'], rows: list.map((item) => ({ 'Account code': item.code, 'Account name': named(item), 'Account type': item.code })) };
}

/** the opening trial balance: a balance-sheet account's Open figure on its own row; every profit-and-loss Open (MYOB keeps them until its year-end rollover) on ONE Retained earnings row */
function openingFile(read, deps) {
  if (read.columns.open < 0) throw refuse('This file has no Open column, so there is no opening balance to read. Export General Ledger [Detail] with Open, Debit, Credit and Balance.', deps);
  const rows = [];
  let carried = 0;
  accountsOf(read).forEach((item) => {
    if (!item.open) return;
    if (isBalanceSheet(item.code)) rows.push(item);
    else carried += item.open;
  });
  const sheet = rows.map((item) => ({ Account: item.name, 'Account code': item.code, Debit: item.open > 0 ? money(item.open) : '', Credit: item.open < 0 ? money(item.open) : '' }));
  if (carried) sheet.push({ Account: OPEN_EQUITY, 'Account code': '', Debit: carried > 0 ? money(carried) : '', Credit: carried < 0 ? money(carried) : '' });
  const openingGap = rows.reduce((sum, item) => sum + item.open, 0) + carried; /* debits less credits: not nil when an account with no line in the year is missing from the file */
  if (openingGap) sheet.push({ Account: OPEN_SUSPENSE, 'Account code': '', Debit: openingGap < 0 ? money(openingGap) : '', Credit: openingGap > 0 ? money(openingGap) : '' });
  return { headers: ['Account', 'Account code', 'Debit', 'Credit'], rows: sheet };
}

/** the journal lines: the file's own columns with the carried-down account first (the column titles, de-duplicated, as the other readers do) */
function ledgerFile(read) {
  const ownIndexes = read.columns.own ? [read.columns.own.code, read.columns.own.name] : [];
  const kept = read.head.map((title, index) => ({ title: text(title), index })).filter((item) => item.title && !ownIndexes.includes(item.index));
  const headers = ['Account code', 'Account name'].concat(kept.map((item) => item.title));
  const rows = read.lines.map((line) => {
    const row = { 'Account code': line.code, 'Account name': line.name };
    kept.forEach((item) => {
      row[item.title] = text(line.cells[item.index]);
    });
    return row;
  });
  return { headers, rows };
}

/**
 * the upload's cells read as `kind`. deps: { isoDate, badRequest } (lib/move-in's, handed in: the two files call each other).
 * → { headers, rows, headerRow } in the shape lib/move-in readFile gives, or null when the kind is not one this file shapes (the caller reads it as any other file)
 */
function shape(kind, grid, deps) {
  if (!KINDS.includes(kind)) return null;
  if (AGED_KINDS.includes(kind)) {
    const head = agedHeaderOf(grid);
    return head ? Object.assign({ headerRow: 1 }, agedFile(kind, grid, head)) : null; /* no aged layout: the plain reader */
  }
  const read = linesOf(grid, deps);
  const made = kind === 'accounts' ? accountsFile(read) : kind === 'trial_balance' ? openingFile(read, deps) : ledgerFile(read);
  return Object.assign({ headerRow: 1 }, made);
}

module.exports = { shape, headingOf, headerRowOf, KINDS };
