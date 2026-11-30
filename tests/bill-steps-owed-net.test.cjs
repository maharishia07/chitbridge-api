/**
 * tests/bill-steps-owed-net.test.cjs — ONE-FIGURE drift 8 (old #1463): the Bills folder's `owed` flag and `money.settled` read the books' ONE per-bill owed (lib/bill-owed, merged #1572), never a second reader.
 * HAND: a bill of 300.00 (30000) and a receipt of 300.00 left ON ACCOUNT (not allocated to the chit). The books' per-bill owed nets it: 0. The per-chit SUM of party_item rows against the chit still says 30000 open.
 * RED on develop: the folder said "owed" (gross) while Remind and the party bills page said paid. GREEN: the folder reads the books' owed: settled, not owed. A bill the books do not hold falls back to the SUM, as before.
 * No database: the store is a stub, lib/bill-owed.readOwn is the stubbed reader. Run: node tests/bill-steps-owed-net.test.cjs
 */
'use strict';
// @guard
process.env.DATABASE_URL = ''; process.env.NODE_ENV = 'test';
const path = require('path');
const lib = (n) => require(path.join(__dirname, '..', 'lib', n));
const CHIT = '00000000-0000-4000-8000-0000000000c1', OTHER = '00000000-0000-4000-8000-0000000000c2', ME = '00000000-0000-4000-8000-0000000000e1';
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const db = lib('../db/index.js');
db.withEntity = async (entity, fn) => fn({ query: async (sql) => ({ rows: /SUM\(i\.amount_minor\) AS open_minor/.test(sql) ? [{ chit_id: CHIT, open_minor: '30000', bill_minor: '30000', at: null }, { chit_id: OTHER, open_minor: '30000', bill_minor: '30000', at: null }] : [] }) });
const BillOwed = lib('bill-owed.js');
let booksOn = true;
BillOwed.readOwn = async () => (booksOn ? { on: true, byChit: new Map([[CHIT, { owed_minor: 0, amount_minor: 30000, date: '2026-11-01', party_id: 'p', party_uncovered_minor: 0 }]]) } : null);
const steps = lib('bill-steps.js');
(async () => {
  const rows = [CHIT, OTHER].map((id) => ({ chit_id: id, doc_kind: 'bill_issued', all_recipients: [], created_at: '2026-11-01T00:00:00Z' }));
  const out = await steps.facts(ME, rows);
  const paid = out.get(CHIT), held = out.get(OTHER);
  ok('the receipt on account settles the bill the books say is owed 0: money.settled, not owed', !!paid && !!paid.money && paid.money.settled === true && paid.owed === false, JSON.stringify(paid && { money: paid.money, owed: paid.owed }));
  ok('a bill the books do not hold keeps the old SUM answer (30000 open: owed)', !!held && held.owed === true && !held.money, JSON.stringify(held && { money: held.money, owed: held.owed }));
  console.log('  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
