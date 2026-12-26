'use strict';
/**
 * tests/ord-110-reprice-total.realstack.cjs - ORD-110: "PRICE FROM CATALOGUE" ON AN ORDER MOVES THE ORDER'S OWN MONEY WITH ITS LINES (real Postgres, api as cb_app).
 *
 * Hand figures (AU shops registered for GST, prices with the tax inside; the order arrives with two lines priced, the rest unpriced):
 *   order A  Milk 20.00 + Rice + Bread 20.00 + Tea   sent at 40.00 -> priced: 20 + 45 + 20 + 16 = 101.00, GST inside 101 / 11 = 9.18
 *   order B  Milk 20.00 + Rice + Tea                 sent at 20.00 -> 20 + 45 + 16 = 81.00, GST 7.36
 *   order C  Milk 20.00 + Rice + one line not in the catalogue -> 65.00, that line stays without a price
 * Only the copy that was priced moves: an amendment is written on no other.
 * Run: node tests/ord-110-reprice-total.realstack.cjs   (API_BASE / TRUTH_DB as tests/lib/truth-harness.cjs says; LOCAL OR A NAMED SIT BOX)
 * CARD 01-rail-core-the-chit/amend-reprice-costs (ORD-110)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, pause, kase, expect, order, freshShop, finish } = H;
const RUN = 'o110' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'accrual', period: 'monthly' } };
const goods = (name, price) => ({ name: name + ' ' + RUN, unit: 'piece', price });
const MILK = goods('Milk', 20), RICE = goods('Rice', 45), BREAD = goods('Bread', 20), TEA = goods('Tea', 16), NONE = goods('Saffron', 0);
const unpriced = (item) => Object.assign({}, item, { price: 0 });

let pg, buyer, seller, serial = 0;

const idOf = (r) => r.b.chit_id || (r.b.chit && r.b.chit.chit_id);
const said = (r) => r.status + ' ' + (r.b.code || '') + ' ' + (r.b.message || r.b.detail || '');
/** what one copy holds: the stored total, the header's money and the GST summary of its invoice */
const held = async (shop, chit) => {
  const row = (await pg.query(
    `SELECT d.total_value::numeric AS stored, h.summary_json -> 'money' ->> 'total' AS header, h.business_json -> 'invoice' -> 'ValDtls' ->> 'TotInvVal' AS invoice_total, h.business_json -> 'invoice' -> 'ValDtls' ->> 'AssVal' AS before_tax
       FROM chit_header h JOIN chit_detail d ON d.chit_id = h.chit_id AND d.entity_id = h.entity_id WHERE h.chit_id = $1 AND h.entity_id = $2`,
    [chit, shop.entity]
  )).rows[0];
  const total = Number(row.invoice_total);
  return { stored: Number(row.stored), header: Number(row.header), invoice: total, gst: Math.round((total - Number(row.before_tax)) * 100) / 100 };
};
const all = (money, total) => money.stored === total && money.header === total && money.invoice === total;
/** the buyer orders the rows, the supplier receives them */
async function ordered(rows) {
  const no = RUN + '-' + (serial += 1);
  const body = order(no, rows.map((item) => [item, 1]), { to: { bridge: seller.bridge, name: seller.name } });
  const chit = idOf(ok(await j('/api/chits/send', { method: 'POST', token: buyer.token, body }), 'order'));
  await pause(500);
  return chit;
}
const reprice = (chit, body) => j('/api/chits/' + chit + '/reprice', { method: 'POST', token: seller.token, body: body || {} });
/** preview, then press: the preview says the total the press then writes */
async function priced(chit, total) {
  const before = await held(seller, chit);
  const preview = ok(await reprice(chit, { preview: true }), 'preview').b;
  expect(preview.money && preview.money.total === total, 'the preview says ' + JSON.stringify(preview.money) + ', wanted ' + total);
  expect((await held(seller, chit)).stored === before.stored, 'the preview wrote something');
  const done = ok(await reprice(chit), 'reprice').b;
  expect(done.money && done.money.total === total && done.money.only_this_copy === true, 'the answer says ' + JSON.stringify(done.money));
  return done;
}

(async () => {
  pg = new Client({ connectionString: DB });
  await pg.connect();
  buyer = await freshShop(RUN + 'b', 'Price buyer', AU);
  seller = await freshShop(RUN + 's', 'Price seller', AU);
  for (const item of [MILK, RICE, BREAD, TEA]) ok(await j('/api/products', { method: 'POST', token: seller.token, body: { item_data: item } }), 'product ' + item.name);

  await kase('A', 'four lines, two priced by the press: 101.00 in header, GST summary and stored total; GST 9.18; the buyer’s copy stays 40.00', async () => {
    const chit = await ordered([MILK, unpriced(RICE), BREAD, unpriced(TEA)]);
    const sent = await held(seller, chit);
    expect(all(sent, 40), 'sent: ' + JSON.stringify(sent));
    const done = await priced(chit, 101);
    expect(done.applied === 2, 'applied ' + done.applied);
    const now = await held(seller, chit);
    expect(all(now, 101) && now.gst === 9.18, 'the priced copy: ' + JSON.stringify(now));
    expect(all(await held(buyer, chit), 40), 'the buyer’s copy moved');
    const listed = ((ok(await j('/api/chits/inbox', { token: seller.token }), 'inbox').b.chits) || []).find((row) => row.chit_id === chit);
    const inList = listed && (listed.total_value !== undefined ? listed.total_value : listed.summary_json && listed.summary_json.money && listed.summary_json.money.total);
    expect(Number(inList) === 101, 'the list says ' + JSON.stringify(listed ? { keys: Object.keys(listed), summary: listed.summary_json } : 'no row'));
    const again = ok(await reprice(chit), 'pressed again').b;
    expect(again.applied === 0 && all(await held(seller, chit), 101), 'pressed again moved: ' + JSON.stringify(await held(seller, chit)));
  });
  await kase('B', 'the second order: 81.00, not 20.00', async () => {
    const chit = await ordered([MILK, unpriced(RICE), unpriced(TEA)]);
    await priced(chit, 81);
    const now = await held(seller, chit);
    expect(all(now, 81) && now.gst === 7.36, JSON.stringify(now));
  });
  await kase('C', 'one line the catalogue cannot price stays without a price; the total is the sum of the others', async () => {
    const chit = await ordered([MILK, unpriced(RICE), NONE]);
    const done = await priced(chit, 65);
    expect(done.applied === 1 && done.needs_price.length === 1, said({ status: 200, b: { message: JSON.stringify(done.needs_price) } }));
    expect(all(await held(seller, chit), 65), JSON.stringify(await held(seller, chit)));
  });
  await pg.end();
  finish('ORD-110');
})().catch((e) => { console.error(e); process.exit(1); });
