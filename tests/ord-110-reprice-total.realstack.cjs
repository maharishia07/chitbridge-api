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
    /* why the finding was a P1: "Mark paid" with no amount takes the order's total */
    ok(await j('/api/books/enable', { method: 'POST', token: seller.token }), 'books on'); /* without books a press records nothing but the mark */
    const pressed = ok(await j('/api/chits/' + chit + '/payment', { method: 'POST', token: seller.token, body: { method: 'cash' } }), 'mark paid').b;
    /* the chit's stamp keeps the amount as sent (none); what is RECORDED is the books' payment, in minor units, under this press's key */
    const paid = (await pg.query(`SELECT amount_minor, currency FROM books_payment WHERE entity_id = $1 AND client_ref = $2`, [seller.entity, 'chitpay:' + chit])).rows[0] || {};
    expect(Number(paid.amount_minor) === 10100 && paid.currency === 'AUD', 'Mark paid recorded ' + paid.amount_minor + ' ' + paid.currency + ' · ' + JSON.stringify(pressed).slice(0, 300));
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
  await kase('D', 'an order to two suppliers: one presses: its lines are priced, no money in the answer, its stored total as before', async () => {
    const other = await freshShop(RUN + 't', 'Price other seller', AU);
    const no = RUN + '-two';
    const body = order(no, [[MILK, 1], [unpriced(RICE), 1]], { to: { bridge: seller.bridge, name: seller.name } });
    body.recipients = body.recipients.concat([{ bridge_id: other.bridge, display_name: other.name, kind: 'to' }]);
    const chit = idOf(ok(await j('/api/chits/send', { method: 'POST', token: buyer.token, body }), 'order to two'));
    await pause(500);
    const sent = await held(seller, chit);
    const preview = ok(await reprice(chit, { preview: true }), 'preview').b;
    expect(!preview.money, 'the preview says ' + JSON.stringify(preview.money));
    const done = ok(await reprice(chit), 'reprice').b;
    expect(done.applied === 1 && !done.money, 'applied ' + done.applied + ', money ' + JSON.stringify(done.money));
    const now = await held(seller, chit);
    expect(now.stored === sent.stored && now.header === sent.header, 'the stored total moved: ' + JSON.stringify([sent, now]));
  });

  /* the next two need the moment between the money and the write, or an engine that does not answer: the reprice is run here, in this process, against the same database */
  const inside = require('../lib/reprice'), rounds = require('../lib/chit-proposal'), engine = require('../lib/send-money'), amend = require('../lib/amend');
  const linesOf = async (chit) => (await amend.readLines(seller.entity, chit)).filter((row) => !row.removed);
  const riceOf = (rows) => rows.find((row) => String(row.particulars).startsWith('Rice'));

  await kase('E', 'a correction made while the total was being worked out refuses the press: the correction stands, no price and no total written', async () => {
    const chit = await ordered([MILK, unpriced(RICE)]);
    const made = rounds.priceMoney;
    rounds.priceMoney = async (...asked) => {
      const money = await made(...asked);
      const milk = (await linesOf(chit)).find((row) => String(row.particulars).startsWith('Milk'));
      await amend.record(seller.entity, chit, [{ line_index: 0, line_id: milk.line_id, line: { particulars: milk.particulars, quantity: 3, unit: milk.unit, price: 20 }, reason_code: 'other', reason: 'three, not one' }], {});
      return money;
    };
    const refused = await inside.apply(seller.entity, chit, {}, {}).then(() => null, (error) => error).finally(() => { rounds.priceMoney = made; });
    expect(refused && refused.status === 409, 'answered ' + JSON.stringify(refused && { status: refused.status, message: refused.message }));
    const rows = await linesOf(chit);
    expect(!Number(riceOf(rows).price), 'Rice was priced');
    expect(rows.some((row) => Number(row.quantity) === 3), 'the correction is gone');
    expect((await held(seller, chit)).stored === 20, JSON.stringify(await held(seller, chit)));
  });
  /* the press reads the order twice after its plan (the copy the money is made from, and the lines it resends): the correction lands after whichever of the two comes first */
  await kase('H', 'Milk 1 at 20.00, corrected to 3 between the two reads: 409, and 3 stands', async () => {
    const chit = await ordered([unpriced(MILK), BREAD]);
    const sent = await held(seller, chit);
    const readLines = amend.readLines, readCopy = rounds.readCopy;
    const milkOf = (rows) => rows.find((row) => String(row.particulars).startsWith('Milk'));
    let lineReads = 0, corrected = false;
    const correct = async () => {
      if (corrected) return;
      corrected = true;
      const milk = milkOf(await readLines(seller.entity, chit));
      await amend.record(seller.entity, chit, [{ line_index: 0, line_id: milk.line_id, line: { particulars: milk.particulars, quantity: 3, unit: milk.unit }, reason_code: 'other', reason: 'three, not one' }], {});
    };
    amend.readLines = async (...asked) => { const rows = await readLines(...asked); if ((lineReads += 1) === 2) await correct(); return rows; }; /* the first is the plan's */
    rounds.readCopy = async (...asked) => { const copy = await readCopy(...asked); await correct(); return copy; };
    const refused = await inside.apply(seller.entity, chit, {}, {}).then(() => null, (error) => error).finally(() => { amend.readLines = readLines; rounds.readCopy = readCopy; });
    expect(corrected, 'the correction never landed: the two reads were not met');
    expect(refused && refused.status === 409, 'answered ' + JSON.stringify(refused && { status: refused.status, message: refused.message }));
    const milk = milkOf(await linesOf(chit));
    expect(Number(milk.quantity) === 3 && !Number(milk.price), 'Milk is ' + milk.quantity + ' at ' + milk.price);
    expect((await held(seller, chit)).stored === sent.stored, 'the stored total moved: ' + JSON.stringify([sent, await held(seller, chit)]));
  });
  await kase('F', 'the engine cannot answer: neither price nor total is written', async () => {
    const chit = await ordered([MILK, unpriced(RICE)]);
    const real = engine.invoiceOfLines;
    engine.invoiceOfLines = async () => { throw new Error('the engine did not answer'); };
    const refused = await inside.apply(seller.entity, chit, {}, {}).then(() => null, (error) => error).finally(() => { engine.invoiceOfLines = real; });
    expect(refused && refused.status === 503, 'answered ' + JSON.stringify(refused && { status: refused.status, message: refused.message }));
    expect(!Number(riceOf(await linesOf(chit)).price) && (await held(seller, chit)).stored === 20, JSON.stringify(await held(seller, chit)));
  });
  await kase('G', 'an order in USD, a catalogue in AUD: nothing moves', async () => {
    const chit = await ordered([MILK, unpriced(RICE)]);
    await pg.query(`UPDATE chit_detail SET currency_code = 'USD' WHERE chit_id = $1`, [chit]);
    const sent = await held(seller, chit);
    const done = ok(await reprice(chit), 'reprice').b;
    expect(done.applied === 0 && !done.money, 'applied ' + done.applied + ', money ' + JSON.stringify(done.money));
    const now = await held(seller, chit);
    expect(now.stored === sent.stored && now.header === sent.header, JSON.stringify([sent, now]));
  });
  await require('../db').pool.end(); /* cases E, F and H opened the api's own pool in this process; its idle connection held the process 30 s */
  await pg.end();
  finish('ORD-110');
})().catch((e) => { console.error(e); process.exit(1); });
