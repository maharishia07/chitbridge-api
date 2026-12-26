'use strict';
/**
 * tests/bill-order-1226-truth.realstack.cjs — "Bill it" for one sale order, through the doors on a REAL Postgres (api running as cb_app, RLS on).
 *
 * OWNS     the proof of GET /api/till/tasks?id= (what is billed, left to bill and delivered) and POST /api/chits/:chit_id/deliver-lines { billed } (a saved bill adds to "delivered"
 *          only what has not yet left, once per bill number)
 * FLOW     fresh AU shops S and R → S sends R an order of 10 soap bars at 11.00 → R delivers and bills at its counter → the delivery rows are read back as the owner (SELECT)
 * CARD     02-tasks-orders-and-workflow/open-orders-queue
 *
 *   hand figures, 10 ordered:
 *   B-1  4 delivered, a bill not yet saved is named: 409 BILL_NOT_RECORDED, 4 stay delivered
 *   B-2  4 delivered, a bill of 10 saved and named: 6 more leave (10, never 14); named again: still 10; the order reads nothing_left, billed 10, unbilled 0
 *   B-3  `billed` beside `rows`, and an empty `billed`: 400, nothing written
 *   B-4  a bill of 4: 4 delivered, 4 billed, 6 left to bill; credited in full it counts nothing: 10 left to bill, the bill says credited
 *   B-5  an order number that is not one: 200 with state not_found and no task
 * CI: picked up by the loop over tests/*-truth.realstack.cjs (seeded api on :3000, TRUTH_DB).
 */
const H = require('./lib/truth-harness.cjs');
const { Client } = require('pg');
const { j, ok, kase, expect, freshShop, finish, bill, creditNote, order, DB } = H;
const RUN = 'b1226' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const SOAP = { name: 'Soap bar', unit: 'piece', price: 11 };

const asOwner = async (sql, args) => {
  const c = new Client({ connectionString: DB });
  await c.connect();
  try {
    return (await c.query(sql, args)).rows;
  } finally {
    await c.end();
  }
};
/** what the seller's own copy holds as delivered on the order */
const delivered = async (shop, chit) =>
  (await asOwner('SELECT COALESCE(sum(quantity), 0)::float AS net FROM chit_line_delivery WHERE entity_id = $1 AND chit_id = $2 AND recorded_by_entity_id = $1', [shop.entity, chit]))[0].net;

let S, R, seq = 0;
const next = (tag) => tag + RUN + ++seq;
const send = async (shop, body) => {
  const sent = ok(await j('/api/chits/send', { method: 'POST', token: shop.token, body }), 'send ' + body.subject).b;
  return sent.chit_id || (sent.chit && sent.chit.chit_id);
};
const newOrder = async () => send(S, order(next('PO'), [[SOAP, 10]], { to: R }));
/** a counter bill of R naming the order, as the counter saves it */
const billFor = async (chit, quantity) => {
  const no = next('B');
  const body = bill(no, [[SOAP, quantity]]);
  body.business_json.order = { from: chit };
  return { no, chit_id: await send(R, body) };
};
const deliver = (chit, body) => j('/api/chits/' + chit + '/deliver-lines', { method: 'POST', token: R.token, body });
const lineOf = async (chit) => (await asOwner('SELECT line_id::text AS id FROM chit_line WHERE entity_id = $1 AND chit_id = $2', [R.entity, chit]))[0].id;
const handOver = async (chit, quantity) => ok(await deliver(chit, { rows: [{ line_id: await lineOf(chit), quantity, unit: 'piece' }] }), 'deliver ' + quantity);
const read = async (chit) => ok(await j('/api/till/tasks?id=' + chit, { token: R.token }), 'the one order').b;
/** [state, billed, unbilled, delivered] as the counter reads it */
const figures = (answer) => {
  const line = answer.tasks[0].lines[0];
  return JSON.stringify([answer.state, line.billed, line.unbilled, line.delivered]);
};
const reads = async (chit, state, billed, unbilled, gone) => {
  const got = figures(await read(chit));
  expect(got === JSON.stringify([state, billed, unbilled, gone]), 'expected ' + [state, billed, unbilled, gone] + ', read ' + got);
};

(async () => {
  console.log('\n── Bill it on ' + H.API + ' · run ' + RUN + ' ──');
  const au = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } };
  S = await freshShop(RUN + 's', 'Buyer', au);
  R = await freshShop(RUN + 'r', 'Seller', au);

  await kase('B-1', 'a bill the server does not hold yet is refused and waits; nothing more leaves', async () => {
    const chit = await newOrder();
    await handOver(chit, 4);
    const early = await deliver(chit, { billed: 'NOT-SAVED-' + RUN });
    expect(early.status === 409 && early.b.code === 'BILL_NOT_RECORDED', 'got HTTP ' + early.status + ' ' + JSON.stringify(early.b).slice(0, 240));
    expect((await delivered(R, chit)) === 4, 'delivered ' + (await delivered(R, chit)));
  });

  await kase('B-2', '4 delivered, a bill of 10: 6 more leave, once; the order reads nothing left to bill', async () => {
    const chit = await newOrder();
    await handOver(chit, 4);
    await reads(chit, 'open', 0, 10, 4);
    const saved = await billFor(chit, 10);
    ok(await deliver(chit, { billed: saved.no }), 'billed');
    expect((await delivered(R, chit)) === 10, 'delivered ' + (await delivered(R, chit)) + ' (14 would be the bill on top of what had left)');
    ok(await deliver(chit, { billed: saved.no }), 'billed again');
    expect((await delivered(R, chit)) === 10, 'after the same bill twice: ' + (await delivered(R, chit)));
    await reads(chit, 'nothing_left', 10, 0, 10);
  });

  await kase('B-3', 'billed beside rows, and an empty billed, are refused 400 with nothing written', async () => {
    const chit = await newOrder();
    const rows = [{ line_id: await lineOf(chit), quantity: 2, unit: 'piece' }];
    for (const body of [{ billed: 'B-X', rows }, { billed: '  ' }]) {
      const r = await deliver(chit, body);
      expect(r.status === 400, 'got HTTP ' + r.status + ' ' + JSON.stringify(r.b).slice(0, 240));
    }
    expect((await delivered(R, chit)) === 0, 'delivered ' + (await delivered(R, chit)));
  });

  await kase('B-4', 'a bill of 4 leaves 6 to bill; credited in full it counts nothing', async () => {
    const chit = await newOrder();
    const saved = await billFor(chit, 4);
    ok(await deliver(chit, { billed: saved.no }), 'billed');
    await reads(chit, 'open', 4, 6, 4);
    await send(R, creditNote(next('CN'), saved.no, [[SOAP, 4]], { againstId: saved.chit_id }));
    await reads(chit, 'open', 0, 10, 4);
    const bills = (await read(chit)).bills;
    expect(bills.length === 1 && bills[0].credited === true && bills[0].no === saved.no, JSON.stringify(bills));
  });

  await kase('B-5', 'an id that is no order of this shop: 200, not_found, no task', async () => {
    const r = await read(crypto.randomUUID());
    expect(r.state === 'not_found' && r.tasks.length === 0 && r.bills.length === 0, JSON.stringify(r).slice(0, 240));
  });

  finish('bill-order-1226');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
