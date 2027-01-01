'use strict';
/**
 * tests/biz-pay-side-cheque.realstack.cjs — FIN-146b business run MNY-PAY-SIDE-CHQ: a cheque REFUND out to a customer clears on Debtors, on REAL Postgres (api as cb_app, RLS on), through the doors the app uses.
 * OWNER     cb-finance
 * RISK      money
 * Hand figures, written BEFORE any run (api #1648 body: "invoice 1000.00, received 1200.00, refund 200.00 cheque held/deposited then cleared"); here the 200.00 the customer is owed is a 200.00 advance
 * (cash IN, no bill), the same state: the customer holds a 200.00 credit on Debtors. INR, minor units.
 *   advance   cash IN 200.00                 Debtors -20000 (we owe them 200.00)
 *   held      cheque OUT 200.00 recorded     nothing moves yet: Debtors 0, Creditors 0, money 0 (a held cheque posts nothing until it clears)
 *   deposited the same cheque deposited      nothing moves: Debtors 0, Creditors 0
 *   cleared   the same cheque cleared        Dr Debtors 20000 / Cr bank 20000: Debtors +20000 (the advance is paid back, net 0), Creditors 0, bank -20000, row pay:<id> +20000
 * Doors: POST /api/relationships/customers · POST /api/books/payments · POST /api/books/cheques/:id/status · GET /api/books/trial-balance · GET /api/books/accounts. A mismatch is a finding: reported, never adjusted.
 * CARD 16-finance/README
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const { shopDayAt, asOfAll } = require('./lib/shop-day.cjs');
const RUN = 'pc' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const DAY = shopDayAt(-1);
const ACK = ['same_again', 'just_settled', 'nothing_owed'];
let n = 0;

async function tb(shop) {
  const r = ok(await j('/api/books/trial-balance?asOf=' + asOfAll(), { token: shop.token }), 'trial balance').b;
  const out = {};
  (r.rows || []).forEach((row) => { const net = (Number(row.dr_minor) || 0) - (Number(row.cr_minor) || 0); if (net) out[row.code] = net; });
  return out;
}
const delta = (a, b) => { const o = {}; new Set([...Object.keys(a), ...Object.keys(b)]).forEach((k) => { const d = (b[k] || 0) - (a[k] || 0); if (d) o[k] = d; }); return o; };

(async () => {
  console.log('\n== MNY-PAY-SIDE-CHQ cheque refund · run ' + RUN + ' ==');
  ok(await j('/health'), 'health');
  const pg = new Client({ connectionString: DB }); await pg.connect();
  try {
    const S = await freshShop(RUN, 'Paycheque', { tax: { registered: false } });
    ok(await j('/api/books/enable', { method: 'POST', token: S.token }), 'books on');
    await require('./lib/shop-day.cjs').beganLongAgo(S);
    const accounts = ok(await j('/api/books/accounts', { token: S.token }), 'accounts').b.accounts;
    const codeOf = (role) => (accounts.find((a) => a.role === role) || {}).code;
    const DEBTORS = codeOf('debtors'), CREDITORS = codeOf('creditors');
    expect(DEBTORS && CREDITORS, 'the chart has no debtors/creditors role');
    const party = ok(await j('/api/relationships/customers', { method: 'POST', token: S.token, body: { name: 'Mala cheque ' + RUN } }), 'customer').b.customer.customer_identity_id;
    const pay = (direction, amount_minor, extra) => j('/api/books/payments', { method: 'POST', token: S.token, body: Object.assign({ party_id: party, direction, amount_minor, currency: 'INR', mode: 'cash', allocate: 'none', received_at: DAY, client_ref: RUN + '-' + (++n), acknowledge: ACK }, extra || {}) });
    const rowOf = async (payment) => Number((await pg.query('SELECT COALESCE(SUM(amount_minor), 0) AS minor FROM party_item WHERE entity_id = $1 AND party_id = $2 AND ref = $3', [S.entity, party, 'pay:' + payment])).rows[0].minor);
    const moved = async (before) => { const d = delta(before, await tb(S)); return { debtors: d[DEBTORS] || 0, creditors: d[CREDITORS] || 0, sum: Object.values(d).reduce((a, b) => a + b, 0) }; };
    const same = (id, seen, want) => { console.log('       ' + id + ' seen ' + JSON.stringify(seen) + ' · hand ' + JSON.stringify(want)); for (const k of Object.keys(want)) expect(seen[k] === want[k], id + ': ' + k + ' is ' + seen[k] + ', the hand figure is ' + want[k] + ' (seen ' + JSON.stringify(seen) + ')'); return JSON.stringify(seen); };

    let id;
    const start = await tb(S);
    await kase('CHQ-0', 'the 200.00 advance (cash IN): Debtors -20000', async () => {
      ok(await pay('in', 20000), 'advance');
      return same('CHQ-0', await moved(start), { debtors: -20000, creditors: 0, sum: 0 });
    });
    const base = await tb(S);
    await kase('CHQ-1', 'a cheque OUT 200.00 held: nothing moves', async () => {
      const r = ok(await pay('out', 20000, { mode: 'cheque', cheque_no: '000201', cheque_bank: 'Test Bank', cheque_date: DAY }), 'cheque out');
      id = r.b.payment && r.b.payment.payment_id;
      expect(id, 'no payment id');
      return same('CHQ-1', await moved(base), { debtors: 0, creditors: 0, sum: 0 });
    });
    await kase('CHQ-2', 'deposited: nothing moves', async () => {
      ok(await j('/api/books/cheques/' + id + '/status', { method: 'POST', token: S.token, body: { status: 'deposited', date: DAY } }), 'deposited');
      return same('CHQ-2', await moved(base), { debtors: 0, creditors: 0, sum: 0 });
    });
    await kase('CHQ-3', 'cleared: Dr Debtors 20000 (the advance paid back), Creditors untouched, the row pay:<id> +20000', async () => {
      ok(await j('/api/books/cheques/' + id + '/status', { method: 'POST', token: S.token, body: { status: 'cleared', date: DAY } }), 'cleared');
      const seen = Object.assign(await moved(base), { row: await rowOf(id) });
      return same('CHQ-3', seen, { debtors: 20000, creditors: 0, sum: 0, row: 20000 });
    });
  } finally { await pg.end(); }
  finish('MNY-PAY-SIDE-CHQ', process.env.GORILLA_JSON || null);
})().catch((e) => { console.error(e); process.exitCode = 1; });
