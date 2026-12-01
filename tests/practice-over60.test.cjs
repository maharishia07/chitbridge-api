// @guard
/**
 * practice-over60 (O60-G1..G4, bizp1, 30 Nov): the practice "over 60 days late" tile reads the ONE due reader, the way Collections does.
 * It had its own reading: no credit days (every bill aged from its bill date) and the disputed bill dropped.
 * HAND CASE (toolset/sitfull/bizp1-o60.cjs), today 2026-11-30, one customer C, no stored due date on any bill, amounts in cents:
 *   B1 2026-07-31 $100 · B2 2026-08-31 $200 · B3 2026-09-15 $300 · B4 2026-08-15 $400 (DISPUTED). Total owed 100,000.
 *   A) the shop's terms say 30 days: due B1 30 Aug (92 late, 90+), B2 30 Sep (61, 61-90), B3 15 Oct (46, not over), B4 14 Sep (77, 61-90, disputed).
 *      over 60 = 10,000 + 20,000 + 40,000 = 70,000 (disputed 40,000 of it); share 70.0 %.  The as-built tile said 60,000 (by bill date, undisputed only).
 *   B) no terms anywhere: dueOf's own rule, the bill date (no_terms): B1 122, B2 91, B3 76, B4 107 days late: all four over 60 = 100,000, disputed 40,000, share 100.0 %.
 *   C) customer C own 60 days beats the shop's 30: due B1 29 Sep (62 late, over), B2 30 Oct (31), B3 14 Nov (16), B4 14 Oct (47): over 60 = 10,000, disputed 0, share 10.0 %.
 *   D) B1 carries its own stored due date 2026-11-20 (10 late) with the shop's 30 days: only B2 + B4 are over: 20,000 + 40,000 = 60,000, disputed 40,000, share 60.0 %.
 *   E) the figure is read by the SAME resolver Collections reads (finance-terms.daysReaderOf over a { shop, parties } row = creditDaysResolver over { shop, by_party }).
 * Unit test, no database.
 */
'use strict';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x:x@127.0.0.1:1/x';
const H = require('./support/books-harness.cjs');
const P = require('../lib/books-practice');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const TODAY = '2026-11-30', CUSTOMER = 'c0000000-0000-4000-8000-0000000000c1';
const setting = { functional_currency: 'AUD', country: 'AU' };
const BILLS = [['B1', '2026-07-31', 10000, false], ['B2', '2026-08-31', 20000, false], ['B3', '2026-09-15', 30000, false], ['B4', '2026-08-15', 40000, true]];
const rows = (ownDue) => {
  const out = [];
  BILLS.forEach(([ref, date, amount, disputed], index) => {
    out.push({ item_id: 'i' + index, entry_id: 'e' + index, party_id: CUSTOMER, side: 'receivable', ref_kind: 'bill', ref, against_ref: ref, kind: 'sale', amount_minor: amount, currency: 'AUD', doc_date: date, due_date: ref === 'B1' ? ownDue || null : null, status: 'open', created_at: date + 'T01:00:00Z' });
    if (disputed) out.push({ item_id: 's' + index, entry_id: null, party_id: CUSTOMER, side: 'receivable', ref_kind: 'status', ref, against_ref: ref, kind: 'sale', amount_minor: 0, currency: 'AUD', doc_date: date, due_date: null, status: 'disputed', created_at: date + 'T02:00:00Z' });
  });
  return out;
};
const read = (terms, ownDue) => P.figuresOf({ currencies: 1, cash_minor: 0, items: rows(ownDue), terms }, TODAY, true, setting);
const key = (f) => JSON.stringify([f.receivables_over60_minor, f.receivables_over60_disputed_minor, f.receivables_over60_share_pct]);
(async () => {
  H.load({ auth: Object.assign((req, res, next) => next(), { entityOf: () => 'x', requireScope: () => (req, res, next) => next() }) });
  if (!H.enginesSrc().dir) { console.log('   SKIP: ' + H.enginesSrc().why); return; }
  const shop30 = { shop: { credit_days: 30 }, parties: [] };
  ok('A) shop terms 30 days: over 60 is 70,000 with the disputed 40,000 IN and named, share 70.0', key(read(shop30)) === '[70000,40000,70]', key(read(shop30)));
  ok('B) no terms anywhere: the bill date (dueOf no_terms), all four over 60 = 100,000, share 100.0', key(read(null)) === '[100000,40000,100]', key(read(null)));
  const own60 = { shop: { credit_days: 30 }, parties: [{ id: CUSTOMER, credit_days: 60, terms: null }] };
  ok('C) the customer own 60 days beats the shop 30: over 60 is 10,000, none disputed, share 10.0', key(read(own60)) === '[10000,0,10]', key(read(own60)));
  ok('D) a bill with its own stored due date keeps it: 20,000 + 40,000 = 60,000, share 60.0', key(read(shop30, '2026-11-20')) === '[60000,40000,60]', key(read(shop30, '2026-11-20')));
  const FT = require('../lib/finance-terms');
  const viaMap = FT.daysReaderOf({ shop: { credit_days: 30 }, by_party: new Map([[CUSTOMER, { credit_days: 60 }]]) }), viaRow = FT.daysReaderOf(own60);
  ok('E) the practice row and Collections (by_party Map) give the same days for the same customer, a stranger gets the shop days, no terms gives none', viaMap(CUSTOMER) === 60 && viaRow(CUSTOMER) === 60 && viaRow('someone-else') === 30 && FT.daysReaderOf(null)(CUSTOMER) === null);
  const sql = P.statement(['cash'], false);
  ok('F) the statement carries the customer terms (shop default and each customer own days)', /AS terms/.test(sql) && /customer_list c/.test(sql) && /books_setting s/.test(sql));
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
