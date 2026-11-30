// @guard
// @type: contract
/**
 * one-figure-counter-today.test.cjs - ONE-FIGURE (28 Nov 2026, drift exit): the counter's day figures have ONE reader, dayFigures() in till.html (docs/one-figure/counter-today.json).
 *  - the golden: two sales (1000 + 500), a 400 cash return, a 100 cash expense and a despatch note -> Sales 1500, 2 bills, Returns 400, Expenses 100, Net 1000, cash 1000 - the same through the engine and through the page's fallback.
 *  - the header (CloudHost.state), the menu card (menuFig) and the day panel (menuTodayBody) each call dayFigures and none adds the rows up by hand.
 *  - MUTATION: menuFig put back to summing every row by hand, and a second CBRollup.totals( call, turn the scan red.
 * Offline. Run: node tests/one-figure-counter-today.test.cjs
 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const API = path.join(__dirname, '..');
const spec = JSON.parse(fs.readFileSync(path.join(API, 'docs', 'one-figure', 'counter-today.json'), 'utf8'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const html = fs.readFileSync(path.join(API, spec.owner), 'utf8');
const NL = String.fromCharCode(10);
const fnText = (src, name) => { let i = src.indexOf(NL + 'function ' + name + '('); if (i < 0) i = src.indexOf(NL + 'async function ' + name + '('); if (i < 0) return ''; const j = src.slice(i + 1).indexOf(NL + '}' + NL); return src.slice(i, i + 1 + j + 2); };
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const scan = (src) => {
  const out = [], body = (n) => strip(fnText(src, n));
  const state = (() => { const i = src.indexOf('async state(){'); return i < 0 ? '' : strip(src.slice(i, i + 4200)); })();
  ['menuFig', 'menuTodayBody'].forEach((n) => { if (!/dayFigures\(/.test(body(n))) out.push(n + ' does not read dayFigures'); });
  if (!/dayFigures\(/.test(state)) out.push('CloudHost.state does not read dayFigures');
  const hand = /\.reduce\(function\(a, b\)\{ return (?:rmoney\()?a \+ \(Number\(b\.total\) \|\| 0\)/;
  ['menuFig', 'menuTodayBody'].forEach((n) => { if (hand.test(body(n))) out.push(n + ' adds the rows up by hand'); });
  const calls = (strip(src).match(/CBRollup\.totals\(/g) || []).length;
  if (calls !== 1) out.push(calls + ' calls of CBRollup.totals( (must be 1, inside dayFigures)');
  return out;
};
ok('the owner function dayFigures exists in ' + spec.owner, /\nfunction dayFigures\(/.test(html));
const bad = scan(html);
ok('every reader (header, menu card, day panel) reads dayFigures and none adds by hand', bad.length === 0, bad.join('; '));
/* the golden, through the page's own function text */
const rollup = require(path.join(API, 'tools', 'tally-connector', 'rollup.js'));
const rows = [
  { no: 'A1', kind: 'cash', total: 1000, payments: [{ how: 'cash', amount: 1000 }] },
  { no: 'A2', kind: 'cash', total: 500, payments: [{ how: 'cash', amount: 500 }] },
  { no: 'R1', kind: 'credit_note', total: -400, refunds: [{ how: 'cash', amount: 400 }] },
  { no: 'E1', kind: 'expense', total: -100, spent: [{ how: 'cash', amount: 100 }] },
  { no: 'D1', kind: 'despatch', doc: 'despatch', total: 0 }
];
const run = (withEngine) => {
  const sandbox = Object.assign({ window: withEngine ? { CBRollup: rollup } : {} }, withEngine ? { CBRollup: rollup } : {}, { rmoney: (n) => Math.round(n * 100) / 100, creditNoteSplit: (note) => { const whole = Math.abs(note.total); const paid = (note.refunds || []).reduce((a, x) => a + x.amount, 0); return { refunded: Math.min(paid, whole), reduced: whole - Math.min(paid, whole) }; } });
  vm.createContext(sandbox); vm.runInContext(fnText(html, 'dayFigures'), sandbox);
  return sandbox.dayFigures(rows);
};
for (const withEngine of [true, false]) {
  const f = run(withEngine);
  ok('golden (' + (withEngine ? 'engine' : 'fallback') + '): Sales 1500 · 2 bills · returns 400 · expenses 100 · Net 1000 · cash 1000', f.gross === 1500 && f.count === 2 && f.refunds + f.reduced === 400 && f.expenses === 100 && f.total === 1000 && f.by.cash === 1000, JSON.stringify(f));
}
if (!process.env.ONE_FIGURE_INNER) {
  ok('MUTATION: menuFig back to adding every row by hand turns the scan red', scan(html.replace("return money(dayFigures(TODAY_BILLS || []).total);", "var t = (TODAY_BILLS || []).reduce(function(a, b){ return a + (Number(b.total) || 0); }, 0); return money(t);")).length > 0);
  ok('MUTATION: a second CBRollup.totals( call turns the scan red', scan(html + '\nfunction second(rows){ return CBRollup.totals(rows); }\n').length > 0);
}
console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0;
