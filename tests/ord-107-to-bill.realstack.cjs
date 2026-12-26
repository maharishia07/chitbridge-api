'use strict';
/**
 * tests/ord-107-to-bill.realstack.cjs - ORD-107 step 3a, ORD-108, ORD-109: what may be billed now (`to_bill`), the list of cancelled orders with something to bill, and one delivery per bill (real Postgres, api as cb_app).
 *
 * Hand figures, 8 ordered at 100.00 (unbilled / remaining / to_bill):
 *   open, 3 delivered                          8 / 5 / 8
 *   cancelled, 3 delivered                     8 / 5 / 3
 *   cancelled, 4 delivered, 4 billed           4 / 4 / 0
 *   cancelled, 4 delivered, that bill withdrawn 8 / 4 / 4
 *   cancelled, nothing delivered               8 / 8 / 0
 * Run: node tests/ord-107-to-bill.realstack.cjs   (API_BASE / TRUTH_DB as tests/lib/truth-harness.cjs says; LOCAL OR A NAMED SIT BOX)
 * CARD 01-rail-core-the-chit/status-the-one-status-writer (ORD-107)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, pause, kase, expect, order, invoice, freshShop, finish } = H;
const RUN = 'o3a' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const RICE = { name: 'Rice ' + RUN, unit: 'kg', price: 100 };
const SOAP = { name: 'Soap ' + RUN, unit: 'piece', price: 10 };
const CHEAP_SOAP = { name: SOAP.name, unit: 'piece', price: 8 };

let pg, buyer, seller, serial = 0;

const idOf = (r) => r.b.chit_id || (r.b.chit && r.b.chit.chit_id);
const said = (r) => r.status + ' ' + (r.b.code || '') + ' ' + (r.b.message || r.b.detail || JSON.stringify(r.b.warnings || ''));
const warned = (r) => r.b.warnings && r.b.warnings[0] && r.b.warnings[0].code;
async function ordered(rows) {
  const no = RUN + '-' + (serial += 1);
  const chit = idOf(ok(await j('/api/chits/send', { method: 'POST', token: buyer.token, body: order(no, rows, { to: { bridge: seller.bridge, name: seller.name } }) }), 'order'));
  await pause(500);
  return chit;
}
const nextNo = () => RUN + '-B' + (serial += 1);
const billFor = async (chit, rows, no) => idOf(ok(await j('/api/chits/send', { method: 'POST', token: seller.token, body: invoice(no || nextNo(), rows, { to: { bridge: buyer.bridge, name: buyer.name }, against: chit }) }), 'bill'));
const cancel = async (chit) => ok(await j('/api/chits/' + chit + '/void', { method: 'PUT', token: buyer.token, body: { reason: 'not needed' } }), 'cancel');
const withdrawBill = async (bill) => ok(await j('/api/chits/' + bill + '/void', { method: 'PUT', token: seller.token, body: { reason: 'wrong' } }), 'withdraw the bill');
const lineIds = async (chit) => (await pg.query('SELECT line_id::text AS id FROM chit_line WHERE chit_id = $1 AND entity_id = $2 ORDER BY seq, line_id', [chit, seller.entity])).rows.map((r) => r.id);
const post = (chit, body) => j('/api/chits/' + chit + '/deliver-lines', { method: 'POST', token: seller.token, body });
const deliver = async (chit, qty, at = 0, ref) => post(chit, { rows: [Object.assign({ line_id: (await lineIds(chit))[at], quantity: qty }, ref && { client_ref: ref, reference: ref })] });
const tasks = async (query) => ok(await j('/api/till/tasks?' + query, { token: seller.token }), 'tasks ' + query).b;
const one = async (chit) => tasks('id=' + chit);
const figures = async (chit) => (await one(chit)).tasks[0].lines.map((line) => [line.unbilled, line.remaining, line.to_bill].join('/')).join(' ');
const listed = async (chit) => (await tasks('kind=to_bill')).tasks.filter((task) => task.chit_id === chit);
const moved = async (chit) => (await one(chit)).tasks[0].lines[0].moved;

(async () => {
  pg = new Client({ connectionString: DB });
  await pg.connect();
  buyer = await freshShop(RUN + 'b', 'Bill buyer', { tax: { registered: false } });
  seller = await freshShop(RUN + 's', 'Bill seller', { tax: { registered: false } });

  await kase('T1', 'the hand figures: open, cancelled, billed, the bill withdrawn, nothing delivered', async () => {
    const chit = await ordered([[RICE, 8]]);
    ok(await deliver(chit, 3), 'deliver 3');
    expect((await figures(chit)) === '8/5/8' && !(await listed(chit)).length, 'open, 3 delivered: ' + (await figures(chit)));
    await cancel(chit);
    const list = await tasks('kind=to_bill');
    const task = list.tasks.find((item) => item.chit_id === chit);
    expect(list.kind === 'to_bill' && task && task.lines[0].to_bill === 3 && task.closed && task.closed.why === 'cancelled' && task.closed.side === 'buyer', JSON.stringify({ kind: list.kind, task }));
    expect((await figures(chit)) === '8/5/3', 'cancelled, 3 delivered: ' + (await figures(chit)));
    const four = await ordered([[RICE, 8]]);
    ok(await deliver(four, 4), 'deliver 4');
    const bill = await billFor(four, [[RICE, 4]]);
    await cancel(four);
    expect((await figures(four)) === '4/4/0' && !(await listed(four)).length, '4 delivered, 4 billed: ' + (await figures(four)));
    await withdrawBill(bill);
    expect((await figures(four)) === '8/4/4' && (await listed(four)).length === 1, 'the bill withdrawn: ' + (await figures(four)));
    const none = await ordered([[RICE, 8]]);
    await cancel(none);
    expect((await figures(none)) === '8/8/0' && !(await listed(none)).length, 'nothing delivered: ' + (await figures(none)));
  });
  await kase('T2', 'one product on two lines: a bill that names no line lands on what was delivered', async () => {
    for (const [rows, delivered, billed] of [[[[SOAP, 2], [CHEAP_SOAP, 1]], 1, [[{ name: SOAP.name, unit: 'piece', price: 9 }, 1]]], [[[SOAP, 5], [SOAP, 5]], 5, [[SOAP, 5]]]]) {
      const chit = await ordered(rows);
      ok(await deliver(chit, delivered, 1), 'deliver the second line');
      await cancel(chit);
      await billFor(chit, billed);
      const lines = (await one(chit)).tasks[0].lines.map((line) => line.to_bill).join('/');
      expect(lines === '0/0' && !(await listed(chit)).length, 'to_bill ' + lines);
    }
  });
  await kase('T3', 'ORD-108: one bill sent the new way and the old way is one delivery, either order', async () => {
    const seen = [];
    for (const newFirst of [true, false]) {
      const chit = await ordered([[RICE, 10]]), no = nextNo();
      await billFor(chit, [[RICE, 10]], no);
      const asNew = () => post(chit, { billed: no }), asOld = () => deliver(chit, 10, 0, no + '/order:1');
      for (const send of newFirst ? [asNew, asOld] : [asOld, asNew]) ok(await send(), 'deliver');
      seen.push(await moved(chit));
    }
    const chit = await ordered([[RICE, 10]]);
    for (const qty of [4, 6]) {
      const no = nextNo();
      await billFor(chit, [[RICE, qty]], no);
      ok(await post(chit, { billed: no }), 'billed ' + qty);
    }
    seen.push(await moved(chit));
    expect(seen.join() === '10,10,10', 'delivered ' + seen.join());
  });
  await kase('T4', 'ORD-109: a bill not there yet waits; a withdrawn one or another order\'s gets a last answer and nothing is delivered', async () => {
    const chit = await ordered([[RICE, 8]]), no = nextNo();
    const early = await post(chit, { billed: no });
    expect(early.status === 409 && early.b.code === 'BILL_NOT_RECORDED', 'not there yet: ' + said(early));
    const bill = await billFor(chit, [[RICE, 2]], no);
    await withdrawBill(bill);
    const gone = await post(chit, { billed: no });
    expect(gone.status === 200 && gone.b.delivered.length === 0 && warned(gone) === 'DELIVERY_BILL_WITHDRAWN', 'withdrawn: ' + said(gone));
    const other = await ordered([[RICE, 8]]), theirs = nextNo();
    await billFor(other, [[RICE, 2]], theirs);
    const wrong = await post(chit, { billed: theirs });
    expect(wrong.status === 200 && wrong.b.delivered.length === 0 && warned(wrong) === 'DELIVERY_BILL_OTHER_ORDER', 'another order\'s number: ' + said(wrong));
    expect((await moved(chit)) === 0, 'something was delivered');
  });
  await kase('T5', 'a bill against a closed order: the answer comes before the closed-copy refusal, so the row is not tried for ever', async () => {
    const chit = await ordered([[RICE, 8]]), no = nextNo();
    ok(await deliver(chit, 4), 'deliver 4');
    await cancel(chit);
    ok(await j('/api/chits/' + chit + '/status', { method: 'PUT', token: seller.token, body: { status: 'cancelled' } }), 'the supplier confirms');
    await billFor(chit, [[RICE, 4]], no);
    const r = await post(chit, { billed: no });
    expect(r.status === 200 && r.b.ok === true && r.b.delivered.length === 0 && warned(r) === 'DELIVERY_ORDER_CANCELLED' && r.b.warnings[0].field === 'billed', JSON.stringify(r.b));
  });
  await pg.end();
  finish('ORD-107 3a');
})().catch((e) => { console.error(e); process.exit(1); });
