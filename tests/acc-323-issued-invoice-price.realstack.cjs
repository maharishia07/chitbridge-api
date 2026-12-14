'use strict';
/**
 * tests/acc-323-issued-invoice-price.realstack.cjs — ACC-323: AN ISSUED INVOICE CANNOT BE REPRICED (real Postgres, api as cb_app, over http).
 *
 * OWNS     the proof that POST /api/chits/:id/reprice (apply AND preview) and POST /api/chits/:id/amend answer 409 INVOICE_MONEY_LOCKED on an issued invoice, on BOTH
 *          copies, and write nothing; and that an order (no invoice) still reprices to the catalogue price
 * FLOW     fresh IN shops S (seller) and R (buyer), books on both; item "Steel box" 1 x 10.00 in S's catalogue; S sends R an invoice (S's books post at send);
 *          R accepts (R's books post the bill); S's catalogue then moves to 18.00 (R's too) -> reprice / preview / amend on each copy
 * CARD     01-rail-core-the-chit/amend-reprice-costs
 *
 * Hand figures (no tax: both shops unregistered): invoice 1 x 10.00 = 1000 minor. Catalogue now 18.00 = 1800 minor.
 *   issued at 10.00 -> reprice, preview and amend all refused 409; chit_line_amendment rows for the chit = 0 on both copies; S's receivable (1300) stays 1000 minor.
 *   control: an ORDER 2 x 10.00 sent S -> R is no invoice: S's reprice answers 200 applied 1, one amendment at price 18, S's catalogue price.
 *   RP-1 reprice S's copy   RP-2 preview S's copy   RP-3 amend S's copy to 15.00   RP-4 reprice R's received copy   RP-5 the order still reprices to 18.00
 * Arm checks fail loudly if the setup did not make the bill issued (books did not post): then the run proves nothing.
 * Run: node tests/acc-323-issued-invoice-price.realstack.cjs   (the shape toolset/sit-realstack.sh runs; DATABASE_URL = cb_app, CB_OWNER_DB_URL = owner)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { j, ok, pause, kase, expect, freshShop, finish } = H;
const { asOfAll } = require('./lib/shop-day.cjs');
const RUN = 'a323' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const OWNER_DB = process.env.CB_OWNER_DB_URL || H.DB;
const IN = { tax: { registered: false } };
const CODE = 'INVOICE_MONEY_LOCKED';
const SENTENCE = 'This bill is already invoiced. A change in price needs a credit or debit note. Propose the change; the note is issued when the other side accepts.';

const asOwner = async (sql, args) => { const c = new Client({ connectionString: OWNER_DB }); await c.connect(); try { return (await c.query(sql, args)).rows; } finally { await c.end(); } };
const amendments = async (shop, chit) => (await asOwner('SELECT count(*)::int AS n, max((line->>\'price\')::numeric) AS top FROM chit_line_amendment WHERE entity_id = $1 AND chit_id = $2', [shop.entity, chit]))[0];
const receivable = async (shop) => {
  await pause(3500);
  const rows = ok(await j('/api/books/trial-balance?asOf=' + asOfAll(), { token: shop.token }), 'trial balance').b.rows || [];
  return rows.filter((r) => String(r.code) === '1300').reduce((sum, r) => sum + (r.dr_minor || 0) - (r.cr_minor || 0), 0);
};
const idOf = (r) => r.b.chit_id || (r.b.chit && r.b.chit.chit_id);
const refused = (r, why) => expect(r.status === 409 && r.b.code === CODE && String(r.b.detail || r.b.message) === SENTENCE, why + ': expected 409 ' + CODE + ' in words, got ' + r.status + ' ' + JSON.stringify(r.b).slice(0, 300));
const reprice = (shop, chit, body) => j('/api/chits/' + chit + '/reprice', { method: 'POST', token: shop.token, body: body || {} });
const product = async (shop, name, price) => ok(await j('/api/products', { method: 'POST', token: shop.token, body: { item_data: { name, unit: 'piece', price } } }), 'product').b.item.item_id;
const setPrice = async (shop, id, price) => ok(await j('/api/products/' + id, { method: 'PATCH', token: shop.token, body: { merge: true, item_data: { price } } }), 'catalogue price');

(async () => {
  console.log('\n── ACC-323 an issued invoice cannot be repriced · run ' + RUN + ' ──');
  ok(await j('/health'), 'health');
  const S = await freshShop(RUN + 's', 'Seller', IN), R = await freshShop(RUN + 'r', 'Buyer', IN);
  ok(await j('/api/books/enable', { method: 'POST', token: S.token, body: { walkin_grain: 'bill' } }), 'books on (seller)');
  ok(await j('/api/books/enable', { method: 'POST', token: R.token }), 'books on (buyer)');
  ok(await j('/api/relationships/suppliers', { method: 'POST', token: R.token, body: { supplier_bridge_id: S.bridge, supply_kind: 'resale' } }), 'S on the buyer supplier list');
  const name = 'Steel box ' + RUN;
  const sItem = await product(S, name, 10), rItem = await product(R, name, 10);
  const piece = { id: sItem, name, unit: 'piece', price: 10 };
  const to = { bridge: R.bridge, name: R.name };

  const inv = ok(await j('/api/chits/send', { method: 'POST', token: S.token, body: H.invoice('I1' + RUN, [[piece, 1]], { to }) }), 'invoice sent'), invoiceId = idOf(inv);
  ok(await j('/api/chits/' + invoiceId + '/status', { method: 'PUT', token: R.token, body: { status: 'accepted' } }), 'buyer accepts');
  const before = await receivable(S);
  await kase('ARM', 'the invoice is issued on the seller copy: the books hold 1000 minor receivable (10.00)', async () => {
    expect(before === 1000, 'seller receivable ' + before + ' minor, expected 1000: the bill did not post, the run proves nothing');
  });
  await setPrice(S, sItem, 18); await setPrice(R, rItem, 18);

  await kase('RP-1', 'reprice the seller copy: 409 INVOICE_MONEY_LOCKED in words, no amendment, receivable still 1000', async () => {
    refused(await reprice(S, invoiceId), 'reprice');
    expect((await amendments(S, invoiceId)).n === 0, 'an amendment was written on the seller copy');
    expect(await receivable(S) === 1000, 'receivable moved');
  });
  await kase('RP-2', 'the preview answers the same 409 (and writes nothing)', async () => {
    refused(await reprice(S, invoiceId, { preview: true }), 'preview');
  });
  await kase('RP-3', 'amend the price to 15.00: the same 409 and code (the door was already shut; the answer is the same)', async () => {
    const r = await j('/api/chits/' + invoiceId + '/amend', { method: 'POST', token: S.token, body: { edits: [{ line_index: 0, line: { particulars: name, quantity: 1, unit: 'piece', price: 15 }, reason_code: 'rate_agreed' }] } });
    refused(r, 'amend');
    expect((await amendments(S, invoiceId)).n === 0, 'an amendment was written by amend');
  });
  await kase('RP-4', 'the buyer received copy cannot be repriced either: 409, no amendment on the buyer copy', async () => {
    refused(await reprice(R, invoiceId), 'reprice on the received copy');
    refused(await reprice(R, invoiceId, { preview: true }), 'preview on the received copy');
    expect((await amendments(R, invoiceId)).n === 0, 'an amendment was written on the buyer copy');
  });
  await kase('RP-5', 'an ORDER (no invoice) still reprices: 200, applied 1, one amendment at 18', async () => {
    const o = ok(await j('/api/chits/send', { method: 'POST', token: S.token, body: H.order('O1' + RUN, [[piece, 2, 10]], { to }) }), 'order sent'), orderId = idOf(o);
    const pre = ok(await reprice(S, orderId, { preview: true }), 'preview').b;
    expect(pre.totals && pre.totals.to_price === 1, 'the preview should price 1 line: ' + JSON.stringify(pre.totals));
    const done = ok(await reprice(S, orderId), 'reprice the order').b;
    expect(done.applied === 1, 'applied ' + done.applied);
    const a = await amendments(S, orderId);
    expect(a.n === 1 && Number(a.top) === 18, 'amendments ' + JSON.stringify(a));
  });
  await kase('RP-6', 'the chit answer says it: actions.reprice ok false + code on the issued invoice (both copies), ok true on the sent order and on a draft', async () => {
    const read = async (shop, id) => ok(await j('/api/chits/' + id, { token: shop.token }), 'chit read').b.actions.reprice;
    for (const [shop, who] of [[S, 'seller'], [R, 'buyer']]) {
      const may = await read(shop, invoiceId);
      expect(may && may.ok === false && may.code === CODE && may.say === SENTENCE, who + ' copy: ' + JSON.stringify(may));
    }
    const o = ok(await j('/api/chits/send', { method: 'POST', token: S.token, body: H.order('O2' + RUN, [[piece, 1, 10]], { to }) }), 'order sent');
    expect((await read(S, idOf(o))).ok === true, 'a sent order must read ok true');
    const d = ok(await j('/api/chits/send', { method: 'POST', token: S.token, body: Object.assign(H.invoice('D1' + RUN, [[piece, 1]], { to }), { is_draft: true }) }), 'draft saved');
    expect((await read(S, idOf(d))).ok === true, 'a draft must read ok true');
  });
  finish('acc-323');
})().catch((e) => { console.error('FATAL ' + e.message); process.exit(1); });
