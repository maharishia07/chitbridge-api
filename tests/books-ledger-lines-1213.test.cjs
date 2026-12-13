// @guard
/**
 * books-ledger-lines-1213.test.cjs — 13 Dec 2026: the ledger's lines are built in lib/books-ledger-lines.js (moved out of routes/books.js, nothing changed in them).
 * Unit, offline. Hand: opening 1000.00 (100000); a sale line Dr 5500.00 then a receipt Cr 2000.00 -> running 650000 then 450000; the page's `run` is the balance after the last line (450000).
 * A newest-first page (pg.desc) carries no running balance (null) but the same `run`. A row whose amount is missing is never read as a quiet 0: the running balance is NaN (fails closed, the page shows nothing rather than a wrong figure).
 * CI or a SIT box runs it; never the laptop.
 */
'use strict';
const path = require('path');
const Lines = require(path.join(__dirname, '..', 'lib', 'books-ledger-lines'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const row = (no, dr, cr) => ({ entry_id: 'e' + no, entry_no: no, event_type: 'sale_bill', posting_date: '2026-11-10', doc_date: '2026-11-10', dr_minor: dr, cr_minor: cr, party_id: null, entry_lines: [] });
const rows = [row('JE-1', 550000, 0), row('JE-2', 0, 200000)];
const asc = Lines.linesOf(rows, 100000, { pg: null, taxRoles: [] });
ok('hand: running 650000 then 450000, and run = 450000', asc.lines.map((line) => line.running_minor).join() === '650000,450000' && asc.run === 450000, JSON.stringify(asc.lines.map((line) => line.running_minor)));
const desc = Lines.linesOf(rows, 100000, { pg: { desc: true }, taxRoles: [] });
ok('a newest-first page carries no running balance, the same run', desc.lines.every((line) => line.running_minor === null) && desc.run === 450000);
ok('the money is Numbers in minor units', asc.lines[0].dr_minor === 550000 && asc.lines[1].cr_minor === 200000);
const unreadable = Lines.linesOf([row('JE-3', undefined, 0)], 100000, { pg: null, taxRoles: [] });
ok('an amount that is missing fails closed: the running balance is NaN, never a quiet 0', Number.isNaN(unreadable.run), String(unreadable.run));
console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0;
