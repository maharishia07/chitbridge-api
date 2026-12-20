'use strict';
/**
 * tests/overdue-sums.realstack.cjs - SPEC-FIGURES 7d (api merge-13 part 2, item e) ON REAL POSTGRES, the api running as cb_app, RLS on, for an AU shop and an IN shop.
 * The follow-up page total, the needs header line and the per-party overdue money moved onto ONE fold (lib/books-keyed-sum) and ONE rule (books-needs overdueByParty). Here the carried totals of a real
 * GET /api/books/dues answer are compared with the OLD bodies (kept in this file only) run over the SAME answer's party rows: two carried totals, no number moves.
 *
 * Fixture (per country, one fresh shop made here): a supplier we owe 1,000.00 (bill 1 Sep 2026) and 400.00 (bill 15 Oct 2026), no terms, so both are overdue (ACC-412: a payable with no terms is due on its bill date);
 * a customer who owes us 2,000.00 (sale 1 Aug 2026) and 300.00 (sale 20 Oct 2026), nothing paid. Cash-free credit entries, no tax.
 *   OS-1 hand case: needs.supplier.overdue_minor = 140000 (1,400.00, both payable bills overdue and in the party's row) and needs.supplier.bills = 2 for one party
 *   OS-2 identity: aged_totals.<side> (the follow-up total) and needs.<side> of the real answer equal the old followTotal / sumNeeds bodies run over the same answer's rows
 * Run (CI integration job): API_BASE=http://127.0.0.1:3000 TRUTH_DB=postgres://postgres:postgres@127.0.0.1:55432/cb_s41 DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/overdue-sums.realstack.cjs
 * CARD 16-finance/receivables-and-payables
 */
const path = require('path');
const H = require('./lib/truth-harness.cjs');
const { ok, j, kase, expect, freshShop, finish } = H;
const Books = require(path.join(__dirname, '..', 'lib', 'books'));
const Needs = require(path.join(__dirname, '..', 'lib', 'books-needs'));
const { RUN } = require('./lib/books-realdb.cjs');

let seq = 0;
const chitId = () => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + String(++seq).padStart(4, '0');
const idOf = (r, key) => { const x = (r.b || {})[key] || {}; const id = x[key + '_identity_id'] || x[key + '_entity_id'] || x.party_id || x.id; if (!id) throw new Error('no ' + key + ' id in ' + JSON.stringify(r.b).slice(0, 300)); return id; };
const KEYS = ['not_due', 'd0_30', 'd31_60', 'd61_90', 'd90_plus'];
/* the OLD bodies (origin/develop before the fold) */
function oldFollowTotal(rows) {
  const total = {}; KEYS.forEach((key) => { total[key] = 0; }); let noTerms = 0;
  (rows || []).forEach((row) => { if (!row.follow_up) return; KEYS.forEach((key) => { total[key] += row.follow_up[key] || 0; }); noTerms += row.follow_up.no_terms_minor || 0; });
  const worst = KEYS.slice(1).reverse().find((key) => total[key] > 0) || null;
  return Object.assign(total, { worst, no_terms_minor: noTerms, terms: noTerms > 0 ? 'not_set' : 'ok' });
}
function oldSumNeeds(rows) {
  const out = Needs.empty();
  (rows || []).forEach((row) => { const needs = row && row.needs; if (!needs || !needs.bills) return; out.parties += 1; out.bills += needs.bills; Needs.KINDS.forEach((kind) => (out[kind] += needs[kind] || 0)); out.overdue_minor += needs.overdue_minor || 0; });
  return out;
}
const onList = (row, want) => (row.side === 'both' && row.sides ? row.sides[want] : row.side === want ? row : null);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const COUNTRIES = [
  { code: 'IN', setup: { tax: { registered: false } } },
  { code: 'AU', setup: { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } } }
];

(async () => {
  console.log('\n-- overdue sums (SPEC-FIGURES 7d) on real Postgres, cb_app, RLS on - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  for (const country of COUNTRIES) {
    const cur = country.code === 'AU' ? 'AUD' : 'INR';
    const shop = await freshShop(RUN + 'o' + country.code.toLowerCase(), 'Overdue sums ' + country.code, country.setup);
    ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
    const supplier = idOf(ok(await j('/api/relationships/suppliers', { method: 'POST', token: shop.token, body: { name: 'Overdue supplier ' + RUN } }), 'supplier'), 'supplier');
    const customer = idOf(ok(await j('/api/relationships/customers', { method: 'POST', token: shop.token, body: { name: 'Overdue customer ' + RUN } }), 'customer'), 'customer');
    const bill = async (type, party, date, amount) => { const id = chitId(), r = await Books.postEntry(null, shop.entity, { type, date, currency: cur, party, source_chit_id: id, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round_off: 0, source_ref: 'chit:' + id }); expect(r && !r.refused && !r.error, type + ' not posted: ' + JSON.stringify(r).slice(0, 200)); };
    await bill('purchase_bill', supplier, '2026-09-01', 1000);
    await bill('purchase_bill', supplier, '2026-10-15', 400);
    await bill('sale_bill', customer, '2026-08-01', 2000);
    await bill('sale_bill', customer, '2026-10-20', 300);
    let answer = null;
    await kase('OS-1-' + country.code, country.code + ' hand case: the supplier\'s two no-terms bills are both overdue: needs.supplier.overdue_minor 140000, bills 2, one party', async () => {
      answer = (await j('/api/books/dues?finance=1', { token: shop.token })).b;
      expect(answer && answer.needs && answer.needs.supplier, 'no needs.supplier: ' + JSON.stringify(answer).slice(0, 300));
      expect(answer.needs.supplier.overdue_minor === 140000 && answer.needs.supplier.bills === 2 && answer.needs.supplier.parties === 1, 'needs.supplier ' + JSON.stringify(answer.needs.supplier));
    });
    await kase('OS-2-' + country.code, country.code + ' identity: aged_totals and needs of the real answer equal the old followTotal / sumNeeds over the same rows', async () => {
      const rows = answer.parties;
      expect(rows.length >= 2, 'expected the supplier and the customer rows, got ' + rows.length);
      for (const [want, side] of [['customer', 'debtors'], ['supplier', 'creditors']]) {
        const mine = rows.map((row) => onList(row, want)).filter(Boolean), old = oldFollowTotal(mine), got = answer.aged_totals && answer.aged_totals[want];
        expect(got, 'no aged_totals.' + want + ' (side ' + side + '): ' + JSON.stringify(Object.keys(answer)));
        const withoutBalance = Object.assign({}, got); delete withoutBalance.balance_minor; delete withoutBalance.not_itemised_minor; delete withoutBalance.books_minor; /* the follow-up buckets only: the money keys beside them are A0-5's (a0-payables-ageing-1220) */
        expect(same(withoutBalance, old), want + ' follow-up total: api ' + JSON.stringify(withoutBalance) + ' vs old ' + JSON.stringify(old));
      }
      const oldCustomer = oldSumNeeds(rows.filter((row) => row.side !== 'supplier')), oldSupplier = oldSumNeeds(rows.filter((row) => row.side === 'supplier'));
      expect(same(answer.needs.customer, oldCustomer), 'needs.customer api ' + JSON.stringify(answer.needs.customer) + ' vs old ' + JSON.stringify(oldCustomer));
      expect(same(answer.needs.supplier, oldSupplier), 'needs.supplier api ' + JSON.stringify(answer.needs.supplier) + ' vs old ' + JSON.stringify(oldSupplier));
    });
  }
  finish('overdue-sums', process.env.OS_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
