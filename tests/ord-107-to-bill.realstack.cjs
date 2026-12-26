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
  const values = async (chit) => (await pg.query('SELECT total_value::numeric AS v FROM chit_detail WHERE chit_id = $1', [chit])).rows.map((r) => Number(r.v));
  const sellerSays = async (chit, status) => ok(await j('/api/chits/' + chit + '/status', { method: 'PUT', token: seller.token, body: { status } }), 'the supplier says ' + status);
  const price = (chit) => j('/api/chits/' + chit + '/proposals', { method: 'POST', token: seller.token, body: { lines: [{ line_index: 0, price: 90, quantity: 8 }] } });
  const refusedAs = (r, word) => expect(r.status === 409 && new RegExp(word, 'i').test(r.b.message || r.b.detail || ''), 'wanted 409 "' + word + '", got ' + said(r));
  const toReceive = async (chit) => {
    const answer = ok(await j('/api/till/tasks?kind=receive', { token: buyer.token }), 'to receive').b;
    return { listed: answer.tasks.some((task) => task.chit_id === chit), count: answer.count };
  };

  await kase('T6', 'Agree on a quote the buyer cancelled and the supplier has not yet confirmed: refused, no money moves', async () => {
    const no = RUN + '-' + (serial += 1);
    const body = order(no, [[RICE, 8]], { to: { bridge: seller.bridge, name: seller.name } });
    body.business_json.deal_type = 'rfq';
    const chit = idOf(ok(await j('/api/chits/send', { method: 'POST', token: buyer.token, body }), 'quote request'));
    await pause(500);
    const round = ok(await price(chit), 'round').b;
    await cancel(chit);
    refusedAs(await j('/api/chits/' + chit + '/proposals/' + (round.proposal_id || round.proposal.proposal_id) + '/accept', { method: 'POST', token: buyer.token, body: {} }), 'cancelled');
    const now = await values(chit);
    expect(now.length === 2 && now.every((v) => v === 800), 'the copies say ' + now.join(' and '));
  });
  await kase('T7', 'the supplier cancels: the order leaves both lists and takes no new price', async () => {
    const chit = await ordered([[RICE, 8]]);
    expect((await toReceive(chit)).listed, 'not on the buyer’s list before');
    await sellerSays(chit, 'cancelled');
    expect(!(await toReceive(chit)).listed, 'still on the buyer’s list');
    expect(!(await tasks('kind=despatch')).tasks.some((task) => task.chit_id === chit), 'still on the supplier’s list');
    refusedAs(await price(chit), 'cancelled');
  });
  await kase('T8', 'a turned-down order is called turned down, in its message and its title', async () => {
    const chit = await ordered([[RICE, 8]]);
    await sellerSays(chit, 'rejected');
    const r = await price(chit);
    refusedAs(r, 'turned down');
    expect(!/cancel/i.test((r.b.title || '') + ' ' + (r.b.message || r.b.detail || '')), 'it says cancelled: ' + JSON.stringify({ title: r.b.title, message: r.b.message || r.b.detail }));
  });
  await kase('T9', 'the receive list and its count drop the order the supplier turned down', async () => {
    const chit = await ordered([[RICE, 8]]);
    const before = await toReceive(chit);
    await sellerSays(chit, 'rejected');
    const after = await toReceive(chit);
    expect(before.listed && !after.listed && before.count - after.count === 1, JSON.stringify({ before, after }));
  });
  await kase('T10', 'the catalogue price is not applied to a cancelled order, not only not previewed', async () => {
    const chit = await ordered([[RICE, 8]]);
    await cancel(chit);
    await sellerSays(chit, 'cancelled');
    refusedAs(await j('/api/chits/' + chit + '/reprice', { method: 'POST', token: seller.token, body: { preview: false } }), 'cancelled');
    expect((await values(chit)).every((v) => v === 800), 'money moved');
  });
  await kase('T11', 'a supplier’s bill with my bill’s number stands in my shop and mine has not arrived: the delivery waits; then it is written', async () => {
    const chit = await ordered([[RICE, 8]]), no = nextNo();
    const supplier = await freshShop(RUN + 'v', 'Own supplier', { tax: { registered: false } });
    ok(await j('/api/chits/send', { method: 'POST', token: supplier.token, body: invoice(no, [[RICE, 1]], { to: { bridge: seller.bridge, name: seller.name } }) }), 'the supplier’s bill');
    await pause(500);
    const early = await post(chit, { billed: no });
    expect(early.status === 409 && early.b.code === 'BILL_NOT_RECORDED', 'the supplier’s bill was taken for mine: ' + said(early));
    await billFor(chit, [[RICE, 2]], no);
    const r = await post(chit, { billed: no });
    expect(r.status === 200 && r.b.delivered.length === 1 && (await moved(chit)) === 2, said(r));
  });
  await kase('T12', 'the list says all that are owed, not the number after the cut', async () => {
    const owed = (await tasks('kind=to_bill&limit=100')).total;
    const cut = await tasks('kind=to_bill&limit=1');
    expect(owed > 1 && cut.count === 1 && cut.total === owed, JSON.stringify({ owed, count: cut.count, total: cut.total }));
  });
  await kase('T13', 'an older counter’s rows for a bill already counted as billed: nothing more, and it is said', async () => {
    const chit = await ordered([[RICE, 10]]), no = nextNo();
    await billFor(chit, [[RICE, 4]], no);
    ok(await post(chit, { billed: no }), 'billed');
    const r = await deliver(chit, 4, 0, no + '/order:1');
    expect(r.status === 200 && r.b.delivered.length === 0 && r.b.replayed === true && (await moved(chit)) === 4, said(r) + ' ' + JSON.stringify(r.b));
  });
  await kase('T14', 'only some of an older counter’s rows already stand as billed: the others are written, and the rest is said', async () => {
    const chit = await ordered([[RICE, 10]]), no = nextNo(), other = nextNo();
    await billFor(chit, [[RICE, 4]], no);
    ok(await post(chit, { billed: no }), 'billed');
    const lineId = (await lineIds(chit))[0];
    const row = (qty, bill) => ({ line_id: lineId, quantity: qty, client_ref: bill + '/order:1', reference: bill + '/order:1' });
    const r = await post(chit, { rows: [row(4, no), row(2, other)] });
    expect(r.status === 200 && r.b.delivered.length === 1 && warned(r) === 'DELIVERY_ALREADY_BILLED' && (await moved(chit)) === 6, said(r) + ' ' + JSON.stringify(r.b.delivered));
  });
  await kase('T15', 'the delivery of a turned-down order says "turned down"', async () => {
    const chit = await ordered([[RICE, 5]]), no = nextNo();
    const bill = await billFor(chit, [[RICE, 5]], no);
    await withdrawBill(bill);
    await sellerSays(chit, 'rejected');
    const r = await post(chit, { billed: no });
    expect(r.status === 200 && warned(r) === 'DELIVERY_ORDER_CANCELLED' && /turned down/.test(r.b.warnings[0].detail), said(r) + ' ' + JSON.stringify(r.b));
  });
  await kase('T16', 'a cancel the supplier has not confirmed: the bill made before it still marks its goods delivered', async () => {
    const chit = await ordered([[RICE, 5]]), no = nextNo();
    await billFor(chit, [[RICE, 3]], no);
    await cancel(chit);
    const r = await post(chit, { billed: no });
    expect(r.status === 200 && r.b.delivered.length === 1 && (await moved(chit)) === 3, said(r) + ' ' + JSON.stringify(r.b));
  });
  await kase('T17', '{ billed } beside a line or a quantity is refused, nothing written', async () => {
    const chit = await ordered([[RICE, 5]]), no = nextNo();
    await billFor(chit, [[RICE, 2]], no);
    const lineId = (await lineIds(chit))[0];
    for (const extra of [{ line_id: lineId }, { quantity: 2 }, { rows: [{ line_id: lineId, quantity: 2 }] }]) {
      const r = await post(chit, Object.assign({ billed: no }, extra));
      expect(r.status === 400, JSON.stringify(Object.keys(extra)) + ' ' + said(r));
    }
    expect((await moved(chit)) === 0, 'something was written: ' + (await moved(chit)));
  });
  await pg.end();
  finish('ORD-107 3a');
})().catch((e) => { console.error(e); process.exit(1); });
