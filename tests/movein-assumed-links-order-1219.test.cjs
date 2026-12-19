// @guard
'use strict';
/**
 * tests/movein-assumed-links-order-1219.test.cjs — SAME-DAY ORDER OF MOVED-IN EVENTS BY THE SOURCE'S JOURNAL NUMBER, read through worldOf. Made-up contacts, refs and money, minor units.
 * An export may list same-day journals in any order, so the import order (item_id) is not the order the books were written. The rows below are handed to worldOf in the WRONG order, as the database would return them.
 *   A: one invoice of 2,000.00 (journal 3). Same day two receipts: 2,000.00 (journal 7) and 100.00 (journal 8), listed 8 first.
 *      HAND: in journal order 7 pays the invoice exactly (rule a, 200000) and 8 finds nothing open (on account 10000). In import order 8 would part-pay it (rule c, 10000) and 7 (2,000.00 > 1,900.00 open) would stay on account.
 *   B: an invoice (journal 11) voided by a credit note (12), entered again (13), voided (14), entered again (15): 330.00 each, one day, listed 15 14 13 12 11; then a receipt of 330.00 (journal 16) on a later day.
 *      HAND: the credit notes take 11 then 13, so the receipt pays 15 (rule a). In import order it paid 11, the voided invoice.
 *   C: a ref that is not a wholly-digit number of the Xero source (a QuickBooks ref, a hash ref, 'MJ-12') keeps import order, after the numbered ones: a total order.
 * It goes red when worldOf does not order by journal number (A and B read the wrong way round) or when a non-numeric ref is sorted by its trailing digits.
 */
process.env.NODE_ENV = 'test';
const assert = require('assert');
const Assumed = require('../lib/move-in-assumed-links');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };

/** a database that answers worldOf's two reads: the items of the control account (for what is still open) and the moved-in rows; `rows` are in the order the database returned them */
function fakeDb(rows) {
  const items = rows.map((r, i) => ({ item_id: i + 1, against_ref: r.ref, ref: r.ref, ref_kind: r.ref_kind, amount_minor: r.amount_minor, reverses: null }));
  const found = rows.map((r, i) => Object.assign({ item_id: i + 1, party_id: 'P1', kind: null, dr_asset: false, cr_asset: false, has_other: false }, r));
  return { query: async (sql) => (/FROM party_item p JOIN journal_entry/.test(sql) ? { rows: found } : { rows: items }) };
}
const chart = [{ role: 'debtors', account_id: 'AR' }];
const ref = (n2) => 'movein-gl:xero:' + n2;
const inv = (n2, day, minor) => ({ ref: ref(n2), day, ref_kind: 'bill', amount_minor: minor });
const cn = (n2, day, minor) => ({ ref: ref(n2), day, ref_kind: 'on_account', amount_minor: -minor });
const pay = (n2, day, minor) => ({ ref: ref(n2), day, ref_kind: 'advance', amount_minor: -minor });
const plan = async (rows) => { const events = await Assumed.worldOf(fakeDb(rows), 'E1', chart, 'AUD'); const p = Assumed.planAssumed(events, 'AUD'); return [p.links.map((l) => [l.credit_ref, l.against_ref, l.amount_minor, l.rule]), p.onAccount.map((o) => [o.ref, o.minor])]; };

(async () => {
  const A = [inv(3, '2026-01-02', 200000), pay(8, '2026-01-10', 10000), pay(7, '2026-01-10', 200000)];
  eq(await plan(A), [[[ref(7), ref(3), 200000, 'a']], [[ref(8), 10000]]], 'A: the exact receipt (7) pays the invoice, the small one (8) stays on account');

  const B = [inv(15, '2026-02-01', 33000), cn(14, '2026-02-01', 33000), inv(13, '2026-02-01', 33000), cn(12, '2026-02-01', 33000), inv(11, '2026-02-01', 33000), pay(16, '2026-03-01', 33000)];
  eq(await plan(B), [[[ref(16), ref(15), 33000, 'a']], []], 'B: the receipt pays the last entry (15), not the voided first one');

  const C = [{ ref: 'movein-gl:qb:9' }, { ref: ref('h3f9a') }, { ref: ref('MJ-12') }, { ref: ref(7) }, { ref: ref('100000000000000000000000001') }, { ref: ref(20) }].map((r) => Object.assign({ day: '2026-01-01' }, r)).concat([{ ref: ref(5), day: '2026-01-02' }]);
  eq(Assumed.inJournalOrder(C).map((r) => r.ref.slice(10)), ['xero:7', 'xero:20', 'xero:100000000000000000000000001', 'qb:9', 'xero:h3f9a', 'xero:MJ-12', 'xero:5'], 'C: numbered first (by value), the rest in import order, then the next day');
  eq([Assumed.xeroNumberOf(ref(12)) === 12n, Assumed.xeroNumberOf(ref('MJ-12')), Assumed.xeroNumberOf('movein-gl:qb:12')], [true, null, null], 'only a wholly-digit Xero number counts');
  console.log('movein-assumed-links-order-1219: ' + n + ' checks passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
