// @guard
'use strict';
/**
 * tests/move-in-links-todo-1223.test.cjs — THE WAITING MOVE-IN FILE IS ON THE TO DO, NOT ONLY ON THE RETURN (PLAN-ONCE-WEB-1; money: sales read as unpaid until the last file).
 *   A  addLinksWaiting adds ONE row move_in_links_waiting with the return's own sentence and a button that opens Move in; nothing waits → no row
 *   B  the kind is listed (KINDS) and sorts as late (it leads the tidy-ups)
 *   C  source: todo() reads move-in-proof.linksWaiting and hands it to addLinksWaiting
 * It goes red when: the row is dropped (A) · the kind is missing or sorted as a tidy-up (B) · todo() stops asking (C).
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
process.env.NODE_ENV = 'test';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Waiting = require('../lib/books-return-waiting');
const Proof = require('../lib/move-in-proof');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const rows = [];
const addRow = (kind, count, words, action) => { if (count > 0) rows.push({ kind, count, words, action }); };
Waiting.addLinksWaiting(addRow, false);
ok(rows.length === 0, 'A: nothing waits, no row');
Waiting.addLinksWaiting(addRow, true);
ok(rows.length === 1 && rows[0].kind === 'move_in_links_waiting' && rows[0].count === 1, 'A: one row when a file waits');
ok(rows[0].words === Proof.LINKS_WAITING_WORDS && /^Waiting for the last move-in file: sales not yet linked to payments/.test(rows[0].words), 'A: the return\'s own sentence');
ok(rows[0].action.screen === 'movein' && rows[0].action.label === 'Add the last file', 'A: the button opens Move in');
const Todo = require('../lib/books-todo');
ok(Todo.KINDS.includes('move_in_links_waiting'), 'B: the kind is listed');
const Order = require('../lib/books-todo-order');
ok(Order.toneOf({ kind: 'move_in_links_waiting' }, '2026-12-23') === 'late', 'B: it sorts as late');
ok(/linksWaiting: await require/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-todo.js'), 'utf8')) && /addLinksWaiting/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-todo.js'), 'utf8')), 'C: todo() asks and adds the row');
console.log(n + ' checks passed');
