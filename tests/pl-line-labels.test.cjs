#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/pl-line-labels.test.cjs - the firm's practice PROFIT tile reads the P&L's own membership test (laneProfitTile1211, the owner 11 Dec 2026).
 * The engine counts an account in the P&L when its pack statement line is 'pl'; the stored account carries that line's LABEL (ledger_account.sch3_line), so the practice SQL asks books-pl-class.plLineSql.
 * This guard settles the two risks of that design, on every registered pack and version: (a) no P&L label equals a balance-sheet label (a collision would count a balance-sheet account in the profit);
 * (b) every chart account's stored label (its pack extras) names the SAME statement the engine gives it; and (c) no P&L label holds a quote, a semicolon or a backslash (the label is written into SQL text).
 * Also: the practice statement takes its profit from plIncomeSql / plExpenseSql, never from a nature-only sum (a planted nature-only copy is caught).
 * OWNS      the label collision guard · the stored-label statement check · the no-nature-only-profit scan      CALLED BY npm guards      CARD  14-accounting/statements-tb-pandl-bs-party-statement
 */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const PL = require('../lib/books-pl-class');
const regulation = require('../lib/regulation');
const packs = regulation.list().flatMap((pack) => (Array.isArray(pack.previous) ? pack.previous : []).concat([pack]));
assert.ok(packs.length >= 8, 'every country pack is registered (' + packs.length + ')');
const linesOf = (pack) => Object.values((pack.presentation && pack.presentation.lines) || {});
const plAll = new Set(), bsAll = new Set();
for (const pack of packs) for (const line of linesOf(pack)) (line.st === 'pl' ? plAll : bsAll).add(line.label);
/* (a) the collision: a label that is P&L in one pack or version and balance sheet in another */
const collide = [...plAll].filter((label) => bsAll.has(label));
assert.deepStrictEqual(collide, [], 'a statement-line label is both P&L and balance sheet: ' + collide.join(' | '));
assert.deepStrictEqual(PL.plLineLabels(), [...plAll].sort(), 'the helper lists exactly the P&L labels of every pack and version');
/* (c) the SQL text */
assert.deepStrictEqual([...plAll].filter((label) => /['";\\]/.test(label)), [], 'a P&L label holds a quote, semicolon or backslash');
/* (b) the stored label of every chart account is its line's label, and names the statement the engine gives it */
const accountsPacks = require('../lib/accounts-packs');
let checked = 0;
for (const pack of packs) {
  const groups = Array.isArray(pack.groups) ? pack.groups : Object.values(pack.groups || {});
  const groupOf = (code) => groups.find((item) => item.code === code) || (pack.groups && pack.groups[code]);
  for (const group of accountsPacks.tree(pack)) for (const ledger of group.ledgers) {
    const extras = pack.accountExtras(ledger, groupOf(group.group), pack);
    const label = extras.sch3_line || extras.line_label;
    assert.ok(label, pack.id + ' ' + ledger.code + ' has a stored line label');
    assert.strictEqual(PL.isPlLine(label, group.nature), extras.statement === 'pl', pack.id + ' ' + ledger.code + ': the label and the engine statement disagree');
    checked++;
  }
}
/* the rule, both directions, by hand: a P&L label counts, a balance-sheet label does not, no line falls back to the nature */
assert.ok(PL.isPlLine('Revenue', 'income') && PL.isPlLine('Other expenses', 'expense'));
assert.ok(PL.isPlLine('Cost of sales', 'asset'), 'an asset-natured account on a P&L line is in the P&L (the engine counts any non-income pl account as an expense)');
assert.ok(!PL.isPlLine('Cash and cash equivalents', 'expense'), 'an expense-natured account on a balance-sheet line is not in the P&L');
assert.ok(!PL.isPlLine('Trade and other payables', 'income'), 'an income-natured account on a balance-sheet line is not in the P&L');
assert.ok(PL.isPlLine(null, 'expense') && PL.isPlLine(null, 'income') && !PL.isPlLine(null, 'asset'), 'no stored line: the nature decides');
assert.ok(PL.plExpenseSql('ab.sch3_line', 'ab.nature').includes("ab.nature <> 'income'") && PL.plIncomeSql('ab.sch3_line', 'ab.nature').includes("ab.nature = 'income'"));
/* the practice statement uses the one rule, and a nature-only profit sum anywhere in lib/ is refused */
const SCAN = [[/\bab\.nature\s*=\s*'(?:expense|income)'/, "a nature-only profit sum (use books-pl-class plIncomeSql / plExpenseSql)"]];
const scan = (name, text) => SCAN.filter(([re]) => re.test(text)).map(([, what]) => name + ': ' + what);
const LIB = path.join(__dirname, '..', 'lib');
const found = fs.readdirSync(LIB).filter((f) => f.endsWith('.js') && f !== 'books-pl-class.js').flatMap((f) => scan(f, fs.readFileSync(path.join(LIB, f), 'utf8')));
assert.deepStrictEqual(found, [], 'a second profit rule in lib/: ' + found.join(' | '));
assert.strictEqual(scan('planted.js', "SUM(CASE WHEN ab.nature = 'expense' THEN 1 END)").length, 1, 'the planted nature-only copy is caught');
const practice = require('../lib/books-practice').statement(['cash'], false);
assert.ok(practice.includes(PL.plExpenseSql('ab.sch3_line', 'ab.nature')) && practice.includes(PL.plIncomeSql('ab.sch3_line', 'ab.nature')), 'the practice statement carries the one rule');
console.log('   ok   pl-line-labels (' + packs.length + ' packs and versions, ' + plAll.size + ' P&L labels, ' + checked + ' chart accounts checked)');
