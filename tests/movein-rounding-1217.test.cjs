// @guard
'use strict';
/**
 * tests/movein-rounding-1217.test.cjs — AN ACCOUNT IS MERGED BY ITS KIND, NEVER BY NAME ALONE (lane movein-rounding-1217; real books xero1, xero2, xero3 verdicts 17 Dec 2026).
 * Made-up Xero chart (invented codes and figures), the adopted AU pack, pure over the planners. HAND FIGURES:
 *   chart   860 Rounding (Current Liability) · 610 Accounts Receivable and 611 Accounts Receivables (both Current Asset) · 800 Accounts Payable (Current Liability) · 489 Rounding Gain (Expense, same NAME as ours is not here)
 *   A  their Rounding is a LIABILITY: it is ADDED as its own ledger "Rounding (Xero 860)" under Current Liabilities; our Rounding 6900 (expense) is NOT used.  (the old merge by name put it in the profit and loss)
 *   B  their Rounding typed EXPENSE (another org) still merges onto our Rounding 6900.
 *   C  610 is our Customers control (merge); 611, a SECOND receivable account, is its own ledger in the Customers group, code 611 kept.  (the old plan: "code clash" skip)
 *   D  trial balance at 30 Jun: Dr bank 1,000.00 · Dr 610 300.00 · Cr 611 75.00 · Cr 860 5.00 · Cr Retained earnings 1,220.00 (Dr 1,300.00 = Cr 1,300.00):
 *        860 opens 5.00 CREDIT on its own ledger (not rolled into retained earnings) · 611 opens 75.00 CREDIT · 610 is the control: 300.00 held for the bill-wise file · the same file by NAME only lands the same way
 *   E  every merge is said: "Xero 610 "Accounts Receivable" → your 1500 …"
 * MIN fail-closed: a type that is not the ledger's kind is refused the merge (tested A, D).
 * It goes red when: the merge goes back to name only (A) · the second receivable is skipped (C) · a TB line finds our Rounding by name (D).
 */
const assert = require('assert');
const MI = require('../lib/move-in');
const E = require('../lib/books-engines');
const AU = require('../lib/reg-au');
const Merge = require('../lib/move-in-merge');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
function chartFromPack(pack) {
  const rows = E.chartRows(pack), ids = new Map();
  return rows.map((r, i) => {
    const id = '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0');
    ids.set(r.code, id);
    return { account_id: id, code: r.code, name: r.name, parent_id: r.parent ? ids.get((rows.find((x) => x.key === r.parent && x.is_group) || {}).code) || null : null, is_group: r.is_group, nature: r.nature, role: r.role || null, active: true, source_code: null };
  });
}
const HEAD = ['*Code', '*Name', '*Type', '*Tax Code'], FIELD = { '*Code': 'code', '*Name': 'name', '*Type': 'type', '*Tax Code': 'tax_code' };
const world = (chart) => ({ pack: AU, chart: chart || chartFromPack(AU) });
function planAccounts(lines, chart) {
  const rows = lines.map((l) => Object.fromEntries(HEAD.map((h, i) => [h, l[i]])));
  const cells = MI.cells('accounts', { headers: HEAD, rows }, HEAD.map((h) => ({ incoming: h, field: FIELD[h] })));
  return MI.plan('accounts', { source: 'xero', currency: 'AUD', country: 'AU', source_country: 'AU', rows: cells, world: world(chart) });
}
/** what apply does to the chart: each ADD becomes a ledger under its group with their code kept; each MERGE keeps their code on ours */
function applied(chart, plan) {
  const out = chart.map((x) => Object.assign({}, x)); let next = 9000;
  plan.rows.forEach((r) => {
    if (r.action === 'merge' && r.data.source_code) out.find((x) => x.account_id === r.data.account_id).source_code = r.data.source_code;
    if (r.action === 'add') { const group = out.find((x) => x.account_id === r.data.group_id); out.push({ account_id: 'new-' + next, code: String(next++), name: r.data.name, parent_id: group.account_id, is_group: false, nature: group.nature, role: null, active: true, source_code: r.data.source_code }); }
  });
  return out;
}
const tbPlan = (lines, chart) => {
  const head = ['Account Code', 'Account', 'Debit', 'Credit'], fields = { 'Account Code': 'code', Account: 'account', Debit: 'debit', Credit: 'credit' };
  const rows = lines.map((l) => Object.fromEntries(head.map((h, i) => [h, l[i]])));
  const cells = MI.cells('trial_balance', { headers: head, rows }, head.map((h) => ({ incoming: h, field: fields[h] })));
  return MI.plan('trial_balance', { source: 'xero', currency: 'AUD', country: 'AU', source_country: 'AU', rows: cells, world: world(chart) });
};
const CHART = [['860', 'Rounding', 'Current Liability', ''], ['610', 'Accounts Receivable', 'Current Asset', ''], ['611', 'Accounts Receivables', 'Current Asset', ''], ['800', 'Accounts Payable', 'Current Liability', '']];
const base = chartFromPack(AU), ours = base.find((x) => x.name === 'Rounding'), customers = base.find((x) => x.role === 'debtors');
const pl = planAccounts(CHART);
const row = (code) => pl.rows.find((r) => r.what && r.data && String(r.data.source_code) === code) || pl.rows.find((r) => r.line === 2 + CHART.findIndex((l) => l[0] === code));
const A = row('860');
eq([A.action, A.data.name, A.data.group_code], ['add', 'Rounding (Xero 860)', 'current_liabilities'], 'A: their liability Rounding is its own ledger under Current Liabilities, not our expense');
eq(ours.nature, 'expense', 'A: ours is an expense (the premise)');
const B = planAccounts([['489', 'Rounding', 'Expense', '']]).rows[0];
eq([B.action, B.data.code], ['merge', ours.code], 'B: their Rounding typed Expense still merges onto our Rounding');
const C1 = pl.rows.find((r) => r.line === 3), C2 = pl.rows.find((r) => r.line === 4);
eq([C1.action, C1.data.code], ['merge', customers.code], 'C: 610 is our Customers control');
eq([C2.action, C2.data.name, C2.data.source_code, C2.data.group_id], ['add', 'Accounts Receivables', '611', customers.parent_id], 'C: 611 is its own ledger in the Customers group, code kept');
const chart2 = applied(base, pl), own = (c) => chart2.find((x) => x.source_code === c);
const lines = [['', 'Bank', '1000.00', ''], ['610', 'Accounts Receivable', '300.00', ''], ['611', 'Accounts Receivables', '', '75.00'], ['860', 'Rounding', '', '5.00'], ['', 'Retained earnings', '', '1220.00']];
const tb = tbPlan(lines.slice(), chart2), opened = (p) => p.rows.filter((r) => r.action === 'add').map((r) => [r.data.name, r.data.dr_minor, r.data.cr_minor]);
const bank = base.find((x) => x.role === 'bank'), retained = base.find((x) => x.role === 'retained');
eq(tb.refusal, null, 'D: the made-up file balances (Dr 1,300.00 = Cr 1,300.00)');
eq(opened(tb).filter((r) => /Rounding|Receivables/.test(r[0])), [[own('860').name, 0, 500], [own('611').name, 0, 7500]], 'D: 860 opens 5.00 credit on its own ledger, 611 opens 75.00 credit');
eq(tb.control.debtors_minor, 30000, 'D: 610 (the control) stays held, 300.00, for the bill-wise file');
eq(tb.rows.filter((r) => r.action === 'skip' && /profit-and-loss/.test(r.why || '')).length, 0, 'D: nothing of theirs is rolled into retained earnings as profit and loss');
const byName = tbPlan(lines.map((l) => ['', l[1], l[2], l[3]]), chart2);
eq(opened(byName).filter((r) => /Rounding/.test(r[0])), [[own('860').name, 0, 500]], 'D: the same file with NO codes finds their Rounding, not ours, by its plain name');
eq(Merge.mergeNotes(pl.rows, 'Xero').filter((s) => /610/.test(s)).length, 1, 'E: the merge of 610 is said, their code first');
eq(/^Xero 610 "Accounts Receivable" → your /.test(Merge.mergeNotes(pl.rows, 'Xero').find((s) => /610/.test(s))), true, 'E: their code and name → our ledger');
eq([bank.role, retained.role], ['bank', 'retained'], 'premise: pack roles');
console.log('movein-rounding-1217: ' + n + ' checks passed');
