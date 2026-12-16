// @guard
'use strict';
/**
 * tests/msc-hand-1216-trial-balance.test.cjs — MSC hand sweep 16 Dec 2026: the trial-balance plan adds and takes away through the books' money door (lib/books-money-ops), AUD passed in.
 * Hand figures (A$): Cash 1,234.56 Dr + 100.00 Dr = 1,334.56 Dr; Sales 1,334.56 Cr. Balanced: totals 133,456 / 133,456 minor, no refusal.
 * Off by one cent (Sales 1,334.55): the refusal names the difference A$0.01.
 * Pure over the planner (no database). Run: node tests/msc-hand-1216-trial-balance.test.cjs
 */
const assert = require('assert');
const MI = require('../lib/move-in');
const E = require('../lib/books-engines');
const AU = require('../lib/reg-au');

const chart = E.chartRows(AU).map((r, i) => ({
  account_id: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
  code: r.code,
  name: r.name,
  parent_id: null,
  is_group: r.is_group,
  nature: r.nature,
  role: r.role || null,
  active: true,
  source_code: null
}));
const leaf = (nature) => chart.find((a) => !a.is_group && a.nature === nature && a.role === null) || chart.find((a) => !a.is_group && a.nature === nature);
const asset = leaf('asset'),
  income = leaf('income');
const planOf = (rows) => MI.plan('trial_balance', { source: 'xero', currency: 'AUD', country: 'AU', source_country: 'AU', rows, world: { pack: AU, chart, parties: [] } });
const line = (n, account, debit, credit) => ({ line: n, account: account.name, code: account.code, debit, credit });

const ok = planOf([line(1, asset, '1234.56', ''), line(2, asset, '100.00', ''), line(3, income, '', '1334.56')]);
assert.strictEqual(ok.refusal, null, 'balanced: ' + ok.refusal);
assert.deepStrictEqual(ok.totals, { dr_minor: 133456, cr_minor: 133456 });

const off = planOf([line(1, asset, '1334.56', ''), line(2, income, '', '1334.55')]);
assert.deepStrictEqual(off.totals, { dr_minor: 133456, cr_minor: 133455 });
assert.ok(/does not balance/.test(off.refusal) && /0\.01/.test(off.refusal), off.refusal);
console.log('PASS msc-hand-1216-trial-balance');
console.log('4 checks');
