// @guard
/**
 * clearing-unmatched-one-reader.test.cjs — W-23/W-25 (walk 2 Dec 2026): a clearing account (card 1520, UPI 1510) in CREDIT is read ONCE (lib/books-card-clearing.unmatchedClearing) and the trial balance row and the To do copy it.
 * HAND-COMPUTED (minor units): card 1520 net -55,000 (a payout with no sale: A$550.00 in credit) → unmatched_minor 55,000; UPI 1510 net -12,000 → 12,000; a card in DEBIT (+30,000) is not flagged; a bank account in credit is never read here (R9 owns it).
 * ONE LIST: the roles are lib/cash-roles TRANSIT_ROLES (card · upi), never a literal in books-card-clearing.js; an IN UPI ledger must not be missed.
 * Run: node tests/clearing-unmatched-one-reader.test.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const Clearing = require(path.join(__dirname, '..', 'lib', 'books-card-clearing.js'));
const { TRANSIT_ROLES } = require(path.join(__dirname, '..', 'lib', 'cash-roles.js'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const chart = [
  { account_id: 'c1', code: '1520', name: 'Card and EFTPOS settlements', role: 'card' },
  { account_id: 'u1', code: '1510', name: 'UPI collections', role: 'upi' },
  { account_id: 'b1', code: '1500', name: 'Business bank account', role: 'bank' },
  { account_id: 'g1', code: '1500G', name: 'Bank accounts', role: 'card', is_group: true }
];
const handleOf = (nets) => ({ query: async () => ({ rows: Object.keys(nets).map((id) => ({ account_id: id, net_minor: String(nets[id]) })) }) });
(async () => {
  ok('the one list is card and upi', TRANSIT_ROLES.slice().sort().join() === 'card,upi', TRANSIT_ROLES.join());
  const both = await Clearing.unmatchedClearing(handleOf({ c1: -55000, u1: -12000, b1: -99999 }), 'e1', chart, '2026-12-02', 'AUD');
  ok('card -55,000 and upi -12,000 are read as 55,000 and 12,000; the bank in credit is not read here; a group is no ledger', both.length === 2 && both.find((x) => x.code === '1520').unmatched_minor === 55000 && both.find((x) => x.code === '1510').unmatched_minor === 12000 && both.every((x) => x.currency === 'AUD'), JSON.stringify(both));
  const debit = await Clearing.unmatchedClearing(handleOf({ c1: 30000 }), 'e1', chart, '2026-12-02', 'AUD');
  ok('a card in DEBIT (takings not yet paid out) is not flagged', debit.length === 0, JSON.stringify(debit));
  ok('no transit ledger in the chart: nothing, and no query', (await Clearing.unmatchedClearing({ query: async () => { throw new Error('no query expected'); } }, 'e1', [{ account_id: 'b1', code: '1500', role: 'bank' }], '2026-12-02', 'AUD')).length === 0);
  const rows = [];
  Clearing.addUnmatchedRow((kind, count, words, action, items) => rows.push({ kind, count, words, action, items }), both);
  ok('the To do row: kind clearing_not_cleared, names 1520, says no sale is behind it, opens Bank, carries the minor units', rows[0] && rows[0].kind === 'clearing_not_cleared' && rows[0].count === 2 && /1520 Card and EFTPOS settlements and 1 more hold/.test(rows[0].words) && /no sale/.test(rows[0].words) && rows[0].action.screen === 'bank' && rows[0].items[0].unmatched_minor === 55000, JSON.stringify(rows[0]));
  ok('a read that cannot be made leaves the flag out and never fails the caller (unmatchedOf)', (await Clearing.unmatchedOf({ query: async () => { throw new Error('no table'); } }, 'e1', '2026-12-02', 'AUD')).length === 0);
  const none = [];
  Clearing.addUnmatchedRow((kind) => none.push(kind), []);
  ok('nothing in credit: no row', none.length === 0);
  const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-card-clearing.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(\/\/|\*).*$/gm, '');
  ok('GUARD: books-card-clearing.js holds no role literal (the list is cash-roles)', !/role\s*===?\s*'(card|upi)'/.test(source) && /TRANSIT_ROLES/.test(source));
  const routes = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-tb-series.js'), 'utf8'); /* ACC-471: the route hands the trial balance's one read to books-tb-series.readAll / lineOf */
  ok('the trial balance row copies the one read (clearing_unmatched), it does not re-derive it', /unmatchedOf\(handle, e/.test(routes) && /clearing_unmatched: true/.test(routes));
  console.log('\n' + (pass + fail) + ' checks, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
