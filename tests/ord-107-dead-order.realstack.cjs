'use strict';
/**
 * tests/ord-107-dead-order.realstack.cjs - ORD-107 step 1: A CANCELLED ORDER LEAVES THE BILL IT LIST AND TAKES NO NEW PRICE, CHANGE OR AGREEMENT (real Postgres, api as cb_app).
 * The bill itself is judged in step 3, with the counter; ORD-107 is open until then.
 *
 * Before (verify-1225, real doors): after the buyer cancels, the order stays on the Bill it list, and Agree on a round of a cancelled quote moves the money 800 -> 720.
 * Hand figures: order 8 kg x 100.00 = 800.00; round at 90.00 = 720.00; 4 kg delivered of 8 = 400.00 (40000 minor) not yet billed.
 * Run: node tests/ord-107-dead-order.realstack.cjs   (API_BASE / TRUTH_DB as tests/lib/truth-harness.cjs says; LOCAL OR A NAMED SIT BOX)
 * CARD 01-rail-core-the-chit/status-the-one-status-writer (ORD-107)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, pause, kase, expect, order, freshShop, finish } = H;
const RUN = 'o107' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const RICE = { name: 'Rice ' + RUN, unit: 'kg', price: 100 };

let pg, buyer, seller, serial = 0;

const idOf = (r) => r.b.chit_id || (r.b.chit && r.b.chit.chit_id);
const values = async (chit) => (await pg.query('SELECT total_value::numeric AS v FROM chit_detail WHERE chit_id = $1', [chit])).rows.map((r) => Number(r.v));
const said = (r) => r.status + ' ' + (r.b.code || '') + ' ' + (r.b.message || r.b.detail || '');
const closed = (r) => expect(r.status === 409 && /cancel/i.test(said(r)), 'wanted 409 saying it was cancelled, got ' + said(r));

/** the buyer orders 8 kg at 100.00; a quote request when asked */
async function ordered(quote) {
  const no = RUN + '-' + (serial += 1);
  const body = order(no, [[RICE, 8]], { to: { bridge: seller.bridge, name: seller.name } });
  if (quote) body.business_json.deal_type = 'rfq';
  const chit = idOf(ok(await j('/api/chits/send', { method: 'POST', token: buyer.token, body }), 'order'));
  await pause(500);
  return chit;
}
/** the buyer cancels (the supplier's copy stays as it was until it confirms) */
const withdrawn = async (chit) => ok(await j('/api/chits/' + chit + '/void', { method: 'PUT', token: buyer.token, body: { reason: 'not needed' } }), 'cancel');
/** the buyer cancels, the supplier confirms */
async function cancelled(chit) {
  await withdrawn(chit);
  ok(await j('/api/chits/' + chit + '/status', { method: 'PUT', token: seller.token, body: { status: 'cancelled' } }), 'the supplier confirms');
}
const tasks = async (query) => ok(await j('/api/till/tasks?' + query, { token: seller.token }), 'tasks ' + query).b;
const offered = async (chit) => ((await tasks('kind=despatch')).tasks || []).filter((task) => task.chit_id === chit).length;
const unbilledMinor = async () => {
  const figures = ok(await j('/api/work/facts?unbilled=1', { token: seller.token }), 'work facts').b.figures || {};
  return (figures.unbilled && figures.unbilled.minor) || 0;
};
const deliver = async (chit, qty) => {
  const line = (await pg.query('SELECT line_id::text AS id FROM chit_line WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [chit, seller.entity])).rows[0];
  return j('/api/chits/' + chit + '/deliver-lines', { method: 'POST', token: seller.token, body: { rows: [{ line_id: line.id, quantity: qty }] } });
};
const priced = (price) => ({ lines: [{ line_index: 0, price, quantity: 8 }] });
async function quoted() {
  const chit = await ordered(true);
  const round = ok(await j('/api/chits/' + chit + '/proposals', { method: 'POST', token: seller.token, body: priced(90) }), 'round').b;
  return { chit, id: round.proposal_id || (round.proposal && round.proposal.proposal_id) };
}

(async () => {
  pg = new Client({ connectionString: DB });
  await pg.connect();
  buyer = await freshShop(RUN + 'b', 'Cancel buyer', { tax: { registered: false } });
  seller = await freshShop(RUN + 's', 'Cancel seller', { tax: { registered: false } });

  await kase('L1', 'a cancelled order leaves the Bill it list, nothing delivered and 4 of 8 (8 of 8 is no longer goods to send)', async () => {
    for (const qty of [0, 4]) {
      const chit = await ordered();
      if (qty) ok(await deliver(chit, qty), 'deliver ' + qty);
      expect((await offered(chit)) === 1, 'not offered before the cancel');
      await withdrawn(chit);
      expect((await offered(chit)) === 0, qty + ' of 8 delivered, cancelled, and still offered');
    }
  });
  await kase('L2', 'what was delivered and not billed stays in the unbilled figure, and the one-order answer says who cancelled', async () => {
    const chit = await ordered();
    ok(await deliver(chit, 4), 'deliver 4');
    const before = await unbilledMinor();
    await withdrawn(chit);
    const after = await unbilledMinor();
    expect(before - after === 40000, 'the figure moved from ' + before + ' to ' + after + ', wanted 400.00 less (800.00 ordered, 400.00 delivered)');
    const one = await tasks('id=' + chit);
    expect(one.state === 'closed' && one.closed && one.closed.why === 'cancelled' && one.closed.side === 'buyer' && one.closed.at, JSON.stringify({ state: one.state, closed: one.closed }));
    return JSON.stringify(one.closed);
  });
  await kase('D1', 'on a cancelled order: no new price, no amendment, no catalogue reprice, not even its preview', async () => {
    const chit = await ordered(true);
    await cancelled(chit);
    closed(await j('/api/chits/' + chit + '/proposals', { method: 'POST', token: seller.token, body: priced(90) }));
    closed(await j('/api/chits/' + chit + '/amend', { method: 'POST', token: seller.token, body: { edits: [{ line_index: 0, line: { name: RICE.name, unit: 'kg', quantity: 9, price: 100 }, reason_code: 'other', reason: 'more' }] } }));
    closed(await j('/api/chits/' + chit + '/reprice', { method: 'POST', token: seller.token, body: { preview: true } }));
    expect((await values(chit)).every((v) => v === 800), 'money moved');
  });
  await kase('A1', 'Agree on a round of a cancelled quote is refused and no money moves', async () => {
    const q = await quoted();
    await cancelled(q.chit);
    closed(await j('/api/chits/' + q.chit + '/proposals/' + q.id + '/accept', { method: 'POST', token: buyer.token, body: {} }));
    const now = await values(q.chit);
    expect(now.length === 2 && now.every((v) => v === 800), 'the copies say ' + now.join(' and '));
  });
  await kase('G1', 'goods coming back are recorded on a cancelled order; new deliveries are not', async () => {
    const chit = await ordered();
    ok(await deliver(chit, 4), 'deliver 4');
    await cancelled(chit);
    const back = await deliver(chit, -1); /* the new part: develop refused this too */
    expect(back.status === 200, 'goods coming back: ' + said(back));
    const more = await deliver(chit, 1);
    expect(more.status === 409 && /No delivery is recorded/.test(said(more)), 'another delivery: ' + said(more));
  });
  await kase('D2', 'Change on a cancelled order that is no quote is refused by the record itself', async () => {
    const chit = await ordered();
    await cancelled(chit);
    /* the same quantity and price: no money moves, so only the record's own question stands in the way (a money change on an order's figures is turned away earlier as "already invoiced") */
    closed(await j('/api/chits/' + chit + '/amend', { method: 'POST', token: seller.token, body: { edits: [{ line_index: 0, line: { particulars: RICE.name + ' new bag', unit: 'kg', quantity: 8, price: 100 }, reason_code: 'other', reason: 'renamed' }] } }));
    expect((await values(chit)).every((v) => v === 800), 'money moved');
  });
  await kase('H1', 'two receivers, one turns the order down: the other still delivers and still sees it', async () => {
    const second = await freshShop(RUN + 't', 'Second seller', { tax: { registered: false } });
    const no = RUN + '-' + (serial += 1);
    const body = order(no, [[RICE, 8]], { to: { bridge: seller.bridge, name: seller.name } });
    body.recipients.push({ bridge_id: second.bridge, display_name: second.name, kind: 'to' });
    const chit = idOf(ok(await j('/api/chits/send', { method: 'POST', token: buyer.token, body }), 'order to two'));
    await pause(500);
    ok(await j('/api/chits/' + chit + '/status', { method: 'PUT', token: second.token, body: { status: 'rejected' } }), 'the second turns it down');
    expect((await offered(chit)) === 1, 'the living order left the first one’s list');
    const r = await deliver(chit, 4);
    expect(r.status === 200, 'a living order refused: ' + said(r));
  });
  await pg.end();
  finish('ORD-107');
})().catch((e) => { console.error(e); process.exit(1); });
