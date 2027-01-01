'use strict';
/**
 * tests/biz-pay-side.realstack.cjs — FIN-146 business run MNY-PAY-SIDE-*: the four quadrants of a payment, on REAL Postgres (api as cb_app, RLS on), through the doors the app uses.
 * OWNER     cb-finance
 * RISK      money
 * Hand figures: written BEFORE any run, in the PR's comment "Business run expectations (hand-computed 3 Dec)" (api #1641); never read from the code. INR, minor units, cash, allocate none, nothing open.
 * Engine sign (receivables.js header): a usual payment is -amount against its own pay:<id> (an advance); a refund is +amount against pay:<id>. on_account = (refund ? +1 : -1) * row;
 *   balance = (side = supplier ? -1 : 1) * by_party  (+ = they owe you).
 *   Q1  customer pays IN 500.00                      Dr bank / Cr Debtors 50000   row -50000  applied 0  on account +50000  balance -50000
 *   Q2  customer refund OUT 200.00, standalone       Dr Debtors / Cr bank 20000   row +20000  applied 0  on account +20000  balance +20000
 *   Q2b the same refund after a 200.00 advance       Dr Debtors / Cr bank 20000   row +20000  applied 0  on account +20000  balance 0
 *   Q3  supplier paid OUT 300.00 (nothing owed)      Dr Creditors / Cr bank 30000 row -30000  applied 0  on account +30000  balance +30000
 *   Q4  supplier refund IN 100.00 (nothing owed)     Dr bank / Cr Creditors 10000 row +10000  applied 0  on account +10000  balance -10000
 * Doors: POST /api/relationships/customers · /suppliers (a named local party) · POST /api/books/payments · GET /api/books/trial-balance · GET /api/books/accounts. The row is read with SELECT.
 * A mismatch is a finding: it is reported, never adjusted. Run on a SIT box only (tests/lib/run-target.cjs): sh toolset/sit-box-run.sh <box> gorilla --only pay-side
 * CARD 16-finance/README
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const { shopDayAt, asOfAll } = require('./lib/shop-day.cjs');
const RUN = 'ps' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const DAY = shopDayAt(-1);
const ACK = ['same_again', 'just_settled', 'nothing_owed'];
let n = 0;

/** the trial balance as { code: dr - cr } in minor units, zero rows dropped */
async function tb(shop) {
  const r = ok(await j('/api/books/trial-balance?asOf=' + asOfAll(), { token: shop.token }), 'trial balance').b;
  const out = {};
  (r.rows || []).forEach((row) => { const net = (Number(row.dr_minor) || 0) - (Number(row.cr_minor) || 0); if (net) out[row.code] = net; });
  return out;
}
const delta = (a, b) => { const o = {}; new Set([...Object.keys(a), ...Object.keys(b)]).forEach((k) => { const d = (b[k] || 0) - (a[k] || 0); if (d) o[k] = d; }); return o; };

(async () => {
  console.log('\n== MNY-PAY-SIDE quadrants · run ' + RUN + ' ==');
  ok(await j('/health'), 'health');
  const pg = new Client({ connectionString: DB }); await pg.connect();
  try {
    const S = await freshShop(RUN, 'Payside', { tax: { registered: false } });
    ok(await j('/api/books/enable', { method: 'POST', token: S.token }), 'books on');
    await require('./lib/shop-day.cjs').beganLongAgo(S);
    const accounts = ok(await j('/api/books/accounts', { token: S.token }), 'accounts').b.accounts;
    const codeOf = (role) => (accounts.find((a) => a.role === role) || {}).code;
    const DEBTORS = codeOf('debtors'), CREDITORS = codeOf('creditors');
    expect(DEBTORS && CREDITORS, 'the chart has no debtors/creditors role: ' + JSON.stringify([DEBTORS, CREDITORS]));
    const customer = async (name) => ok(await j('/api/relationships/customers', { method: 'POST', token: S.token, body: { name: name + ' ' + RUN } }), 'customer').b.customer.customer_identity_id;
    const supplier = async (name) => ok(await j('/api/relationships/suppliers', { method: 'POST', token: S.token, body: { name: name + ' ' + RUN, supply_kind: 'resale' } }), 'supplier').b.supplier.supplier_entity_id;
    const pay = (party, direction, amount_minor) => j('/api/books/payments', { method: 'POST', token: S.token, body: { party_id: party, direction, amount_minor, currency: 'INR', mode: 'cash', allocate: 'none', received_at: DAY, client_ref: RUN + '-' + (++n), acknowledge: ACK } });
    const rowOf = async (party, payment) => Number((await pg.query("SELECT COALESCE(SUM(amount_minor), 0) AS minor FROM party_item WHERE entity_id = $1 AND party_id = $2 AND ref = $3", [S.entity, party, 'pay:' + payment])).rows[0].minor);

    /** one payment, graded against the hand figures: the row, applied + on account, the balance, and the entry's control account delta (the other side is the bank) */
    async function quadrant(id, title, party, direction, amount, want) {
      await kase(id, title, async () => {
        const before = await tb(S);
        const r = ok(await pay(party, direction, amount), id + ' payment');
        const out = r.b.outcome || {}, payment = r.b.payment && r.b.payment.payment_id;
        expect(payment, 'no payment id: ' + JSON.stringify(r.b).slice(0, 200));
        const row = await rowOf(party, payment), moved = delta(before, await tb(S));
        const seen = { row, applied: out.applied_minor, on_account: out.on_account_minor, balance: out.balance_minor, debtors: moved[DEBTORS] || 0, creditors: moved[CREDITORS] || 0, sum: Object.values(moved).reduce((a, b) => a + b, 0) };
        console.log('       ' + id + ' seen ' + JSON.stringify(seen) + ' · hand ' + JSON.stringify(want));
        for (const k of Object.keys(want)) expect(seen[k] === want[k], id + ': ' + k + ' is ' + seen[k] + ', the hand figure is ' + want[k] + ' (seen ' + JSON.stringify(seen) + ')');
        expect(seen.applied + seen.on_account === amount, id + ': GB-5 applied ' + seen.applied + ' + on account ' + seen.on_account + ' is not the payment ' + amount);
        return JSON.stringify(seen);
      });
    }

    const c1 = await customer('Mala Q1');
    await quadrant('PS-Q1', 'customer pays IN 500.00: Cr Debtors, row -50000, on account +50000, balance -50000', c1, 'in', 50000, { row: -50000, applied: 0, on_account: 50000, balance: -50000, debtors: -50000, creditors: 0, sum: 0 });
    const c2 = await customer('Mala Q2');
    await quadrant('PS-Q2', 'customer refund OUT 200.00, standalone: Dr Debtors, row +20000, on account +20000, balance +20000', c2, 'out', 20000, { row: 20000, applied: 0, on_account: 20000, balance: 20000, debtors: 20000, creditors: 0, sum: 0 });
    const c3 = await customer('Mala Q2b');
    await kase('PS-Q2b-0', 'the 200.00 advance first (customer IN): row -20000, balance -20000', async () => {
      const r = ok(await pay(c3, 'in', 20000), 'advance');
      const row = await rowOf(c3, r.b.payment.payment_id);
      expect(row === -20000 && r.b.outcome.balance_minor === -20000, 'advance row ' + row + ', balance ' + r.b.outcome.balance_minor + ' (hand: -20000, -20000)');
    });
    await quadrant('PS-Q2b', 'the same refund OUT 200.00 after the advance: row +20000, on account +20000, balance 0', c3, 'out', 20000, { row: 20000, applied: 0, on_account: 20000, balance: 0, debtors: 20000, creditors: 0, sum: 0 });
    const s3 = await supplier('Tej Q3');
    await quadrant('PS-Q3', 'supplier paid OUT 300.00, nothing owed: Dr Creditors, row -30000, on account +30000, balance +30000', s3, 'out', 30000, { row: -30000, applied: 0, on_account: 30000, balance: 30000, debtors: 0, creditors: 30000, sum: 0 });
    const s4 = await supplier('Tej Q4');
    await quadrant('PS-Q4', 'supplier refund IN 100.00, nothing owed: Cr Creditors, row +10000, on account +10000, balance -10000', s4, 'in', 10000, { row: 10000, applied: 0, on_account: 10000, balance: -10000, debtors: 0, creditors: -10000, sum: 0 });
  } finally { await pg.end(); }
  finish('MNY-PAY-SIDE', process.env.GORILLA_JSON || null);
})().catch((e) => { console.error(e); process.exitCode = 1; });
