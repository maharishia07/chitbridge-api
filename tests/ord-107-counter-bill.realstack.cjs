'use strict';
/**
 * tests/ord-107-counter-bill.realstack.cjs - ORD-107 step 3b: a counter bill of a cancelled order. FIRST THE TIME, THEN THE QUANTITY (real Postgres, api as cb_app).
 *
 *   made before the cancel, or the time not certain            the buyer gets the copy, no mark, any quantity
 *   made after it, within to_bill                              copy, no mark
 *   made after it, above to_bill                               no copy: the bill stays in the shop's books, marked one_sided { why, code: 'ORDER_WITHDRAWN' }
 * The server's clock wins: made = billed_at + (server time on arrival less the counter's X-Counter-Now). No header, a result in the future or within 2 minutes of the cancel = not certain.
 * Hand figures: 8 ordered at 100.00; 4 delivered gives to_bill 4.
 * Run: node tests/ord-107-counter-bill.realstack.cjs   (API_BASE / TRUTH_DB as tests/lib/truth-harness.cjs says; LOCAL OR A NAMED SIT BOX)
 * CARD 01-rail-core-the-chit/status-the-one-status-writer (ORD-107)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, raw, ok, pause, kase, expect, order, invoice, freshShop, finish } = H;
const RUN = 'o3b' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const RICE = { name: 'Rice ' + RUN, unit: 'kg', price: 100 };
const HOUR = 3600 * 1000, DAY = 24 * HOUR;

let pg, buyer, seller, counterKey, serial = 0;

const idOf = (r) => r.b.chit_id || (r.b.chit && r.b.chit.chit_id);
const ago = (ms) => new Date(Date.now() - ms).toISOString();
async function ordered() {
  const no = RUN + '-' + (serial += 1);
  const chit = idOf(ok(await j('/api/chits/send', { method: 'POST', token: buyer.token, body: order(no, [[RICE, 8]], { to: { bridge: seller.bridge, name: seller.name } }) }), 'order'));
  await pause(500);
  return chit;
}
/** the buyer cancels; the cancel is then made one hour old, so a bill can certainly be before or after it */
async function cancelledAnHourAgo(chit) {
  ok(await j('/api/chits/' + chit + '/void', { method: 'PUT', token: buyer.token, body: { reason: 'not needed' } }), 'cancel');
  await aged(chit);
}
/** the cancel's time is my own history line, else the status row of whoever cancelled: both are made an hour old */
async function aged(chit) {
  await pg.query('BEGIN');
  await pg.query('SET LOCAL session_replication_role = replica'); /* the test database only: history is append-only, so an hour ago is written with the triggers off */
  await pg.query("UPDATE state_log SET created_at = now() - interval '1 hour' WHERE chit_id = $1 AND (action = 'voided' OR new_status IN ('cancelled', 'rejected'))", [chit]);
  await pg.query("UPDATE chit_status SET updated_at = now() - interval '1 hour' WHERE chit_id = $1 AND current_status IN ('cancelled', 'rejected')", [chit]);
  await pg.query('COMMIT');
}
async function deliver(chit, qty) {
  const line = (await pg.query('SELECT line_id::text AS id FROM chit_line WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [chit, seller.entity])).rows[0];
  ok(await j('/api/chits/' + chit + '/deliver-lines', { method: 'POST', token: seller.token, body: { rows: [{ line_id: line.id, quantity: qty }] } }), 'deliver ' + qty);
}
/** a counter bill as the counter sends it: made at `madeAt` on its own clock, which reads `now` while sending (no `now` = an older counter) */
function counterBill(chit, qty, madeAt, now, no) {
  const number = no || 'C1/' + RUN + (serial += 1);
  const body = invoice(number, [[RICE, qty]], { to: { bridge: buyer.bridge, name: buyer.name }, against: chit, billedAt: madeAt });
  body.purpose = 'order'; /* a counter's bill is an order it numbered (lib/chits-till-send), to a listed customer it names */
  body.business_json.till = { id: 'C1', name: 'Counter 1', host: 'browser' };
  body.business_json.customer = { entity_id: buyer.entity, name: buyer.name };
  body.recipients[0].entity_id = buyer.entity;
  return { number, body };
}
/** bills go with the counter's own key; `token` is another sender's */
async function send(bill, now, token = counterKey) {
  const reply = await raw('/api/chits/send', token, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, now && { 'x-counter-now': now }), body: JSON.stringify(bill.body) });
  return { status: reply.status, b: await reply.json().catch(() => ({})) };
}
const buyerHolds = async (number) => (await pg.query("SELECT count(*)::int AS n FROM chit_header WHERE entity_id = $1 AND business_json ->> 'bill_no' = $2", [buyer.entity, number])).rows[0].n === 1;
/** 'copy' or 'marked', and what was answered when it is neither */
async function outcome(chit, qty, madeAt, now, no) {
  const bill = counterBill(chit, qty, madeAt, now, no), r = await send(bill, now);
  expect(r.status === 200, 'refused: ' + r.status + ' ' + JSON.stringify(r.b).slice(0, 200));
  await pause(300);
  const copy = await buyerHolds(bill.number), mark = r.b.one_sided;
  if (copy && !mark) return { is: 'copy', bill, chit_id: idOf(r) };
  expect(!copy && mark && mark.code === 'ORDER_WITHDRAWN' && mark.why, 'neither: copy ' + copy + ', one_sided ' + JSON.stringify(mark));
  return { is: 'marked', bill, chit_id: idOf(r), mark };
}

(async () => {
  pg = new Client({ connectionString: DB });
  await pg.connect();
  buyer = await freshShop(RUN + 'b', 'Counter buyer', { tax: { registered: false } });
  seller = await freshShop(RUN + 's', 'Counter seller', { tax: { registered: false } });
  ok(await j('/api/relationships/customers', { method: 'POST', token: seller.token, body: { handle: buyer.bridge } }), 'the buyer is a listed customer');
  counterKey = ok(await j('/api/keys', { method: 'POST', token: seller.token, body: { name: 'Counter ' + RUN, scopes: ['till'], days: 1 } }), 'counter key').b.key;

  await kase('C1', 'made before the cancel, 8 of 8 with nothing delivered: the buyer gets the copy', async () => {
    const chit = await ordered();
    await cancelledAnHourAgo(chit);
    expect((await outcome(chit, 8, ago(2 * HOUR), ago(0))).is === 'copy', 'marked');
  });
  await kase('C2', 'time not certain (no counter clock, within 2 minutes, a result in the future): copy', async () => {
    for (const [made, now] of [[ago(0), null], [ago(HOUR + 60 * 1000), ago(0)], [ago(-HOUR), ago(0)]]) {
      const chit = await ordered();
      await cancelledAnHourAgo(chit);
      expect((await outcome(chit, 8, made, now)).is === 'copy', 'marked: made ' + made + ', now ' + now);
    }
  });
  await kase('C3', 'made after the cancel, within to_bill: an ordinary bill', async () => {
    const chit = await ordered();
    await deliver(chit, 4);
    await cancelledAnHourAgo(chit);
    expect((await outcome(chit, 4, ago(0), ago(0))).is === 'copy', 'marked');
  });
  await kase('C4', 'after it and above to_bill: no copy, marked, and a repeat gives the same mark', async () => {
    const chit = await ordered();
    await deliver(chit, 4);
    await cancelledAnHourAgo(chit);
    const first = await outcome(chit, 8, ago(0), ago(0));
    expect(first.is === 'marked', 'the buyer got a copy');
    const again = await send(first.bill, ago(0));
    expect(again.status === 200 && again.b.one_sided && again.b.one_sided.why === first.mark.why && !(await buyerHolds(first.bill.number)), 'the repeat: ' + JSON.stringify(again.b).slice(0, 200));
  });
  await kase('C5', 'a counter clock a day wrong does not change the verdict', async () => {
    const chit = await ordered();
    await cancelledAnHourAgo(chit);
    expect((await outcome(chit, 8, ago(DAY), ago(DAY))).is === 'marked', 'taken as made before the cancel');
    expect((await outcome(chit, 8, ago(DAY + 2 * HOUR), ago(DAY))).is === 'copy', 'taken as made after it');
  });
  await kase('C6', 'a marked bill credited in full counts nothing: the right bill for 4 then goes through', async () => {
    const chit = await ordered();
    await deliver(chit, 4);
    await cancelledAnHourAgo(chit);
    const wrong = await outcome(chit, 8, ago(0), ago(0));
    expect(wrong.is === 'marked', 'the buyer got a copy');
    const note = invoice('CN/' + RUN, [[RICE, 8]], { to: {}, billedAt: ago(0) });
    note.purpose = 'credit_note';
    note.recipients = [{ self: true, name: 'self' }]; /* the buyer holds no bill to credit */
    note.business_json = { doc: 'credit_note', bill_no: 'CN/' + RUN, billed_at: ago(0), till: { id: 'C1' }, against: { bill_no: wrong.bill.number, chit_id: wrong.chit_id } };
    ok(await j('/api/chits/send', { method: 'POST', token: seller.token, body: note }), 'the return');
    expect((await outcome(chit, 4, ago(0), ago(0))).is === 'copy', 'the right bill was marked');
  });
  await kase('C7', 'an order I turned down at the status door is judged the same way', async () => {
    const chit = await ordered();
    ok(await j('/api/chits/' + chit + '/status', { method: 'PUT', token: seller.token, body: { status: 'rejected' } }), 'turned down');
    await aged(chit);
    expect((await outcome(chit, 8, ago(0), ago(0))).is === 'marked', 'the buyer got a copy');
  });
  await kase('C8', 'delivery rows of a counter bill go by the bill: before the cancel what is missing, marked nothing', async () => {
    const before = await ordered();
    await cancelledAnHourAgo(before);
    const early = await outcome(before, 8, ago(2 * HOUR), ago(0));
    const r = await j('/api/chits/' + before + '/deliver-lines', { method: 'POST', token: seller.token, body: { billed: early.bill.number } });
    expect(r.status === 200 && r.b.delivered.length === 1 && Number(r.b.delivered[0].quantity) === 8, 'before the cancel: ' + r.status + ' ' + JSON.stringify(r.b).slice(0, 200));
    const after = await ordered();
    await cancelledAnHourAgo(after);
    const late = await outcome(after, 8, ago(0), ago(0));
    const none = await j('/api/chits/' + after + '/deliver-lines', { method: 'POST', token: seller.token, body: { billed: late.bill.number } });
    expect(none.status === 200 && none.b.delivered.length === 0, 'marked: ' + none.status + ' ' + JSON.stringify(none.b).slice(0, 200));
  });
  await kase('C9', 'a despatch note\'s rows go by the note: not there yet waits, made before the cancel is written, made after moves nothing', async () => {
    const note = async (chit, no, madeAt) => {
      const body = { recipients: [{ self: true, name: 'self' }], purpose: 'delivery_note', subject: 'Despatched ' + no, manual_subject: 'Despatched ' + no, client_ref: no,
        business_json: { doc: 'despatch', doc_no: no, doc_at: madeAt, till: { id: 'C1' }, against: { chit_id: chit } }, line_items: [{ particulars: RICE.name, quantity: 4, unit: 'kg' }] };
      ok(await send({ body }, ago(0)), 'the note ' + no);
    };
    const rows = async (chit, no) => {
      const line = (await pg.query('SELECT line_id::text AS id FROM chit_line WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [chit, seller.entity])).rows[0];
      return j('/api/chits/' + chit + '/deliver-lines', { method: 'POST', token: seller.token, body: { rows: [{ line_id: line.id, quantity: 4, client_ref: no + '/moved:0', reference: no }] } });
    };
    const chit = await ordered();
    await cancelledAnHourAgo(chit);
    const early = 'DN/' + RUN + '-1', late = 'DN/' + RUN + '-2';
    const waiting = await rows(chit, early);
    expect(waiting.status === 409 && waiting.b.code === 'BILL_NOT_RECORDED', 'before the note: ' + waiting.status + ' ' + JSON.stringify(waiting.b).slice(0, 160));
    await note(chit, early, ago(2 * HOUR));
    const taken = await rows(chit, early);
    expect(taken.status === 200 && taken.b.delivered.length === 1 && Number(taken.b.delivered[0].quantity) === 4, 'made before: ' + taken.status + ' ' + JSON.stringify(taken.b).slice(0, 160));
    await note(chit, late, ago(0));
    const none = await rows(chit, late);
    expect(none.status === 200 && none.b.delivered.length === 0 && none.b.warnings[0].code === 'DELIVERY_ORDER_CANCELLED', 'made after: ' + none.status + ' ' + JSON.stringify(none.b).slice(0, 160));
  });
  /** an app bill: no counter on it, sent through the same door */
  const appBill = (chit, qty, more) => {
    const bill = counterBill(chit, qty, ago(0));
    bill.body.purpose = 'invoice';
    delete bill.body.business_json.till;
    delete bill.body.business_json.customer;
    if (more) more(bill.body);
    return send(bill, null, seller.token);
  };
  const billsNaming = async (chit) => (await pg.query("SELECT count(*)::int AS n FROM chit_header WHERE entity_id = $1 AND sender_entity_id = $1 AND business_json -> 'order' ->> 'from' = $2", [seller.entity, chit])).rows[0].n;
  const closedWith4 = async () => {
    const chit = await ordered();
    await deliver(chit, 4);
    await cancelledAnHourAgo(chit);
    return chit;
  };
  const said = (r) => r.status + ' ' + JSON.stringify(r.b).slice(0, 200);
  await kase('C10', 'an app bill above what was delivered: 409 ORDER_WITHDRAWN through the send door, nothing written', async () => {
    const chit = await closedWith4();
    const r = await appBill(chit, 8);
    expect(r.status === 409 && r.b.code === 'ORDER_WITHDRAWN' && (await billsNaming(chit)) === 0, said(r));
  });
  await kase('C11', 'two app bills for the same 4 at once: one is taken, one is refused', async () => {
    const chit = await closedWith4();
    const both = await Promise.all([appBill(chit, 4), appBill(chit, 4)]);
    expect(both.map((r) => r.status).sort().join() === '200,409' && (await billsNaming(chit)) === 1, both.map(said).join(' | '));
  });
  await kase('C12', 'a bill with no number cannot bill the same 4 again and again', async () => {
    const chit = await closedWith4();
    const unnumbered = (body) => { delete body.business_json.bill_no; };
    await appBill(chit, 4, unnumbered);
    const again = await appBill(chit, 4, unnumbered);
    expect(again.status === 409 && again.b.code === 'ORDER_WITHDRAWN', said(again));
  });
  await kase('C13', 'the mark is read on THIS order’s bill: an older order’s marked counter bill with the same number as my app bill drops nothing', async () => {
    const older = await ordered();
    await cancelledAnHourAgo(older);
    const marked = await outcome(older, 8, ago(0), ago(0));
    const chit = await ordered(), no = 'INV/' + RUN + '-7';
    const sent = await send({ body: invoice(no, [[RICE, 8]], { to: { bridge: buyer.bridge, name: buyer.name }, against: chit }) }, null, seller.token);
    expect(sent.status === 200, 'the app bill: ' + said(sent));
    await cancelledAnHourAgo(chit);
    /* b907 keeps a counter number single among counter bills; an app bill has no counter, so the two may share one (another year's, or typed by hand) */
    await pg.query("UPDATE chit_header SET business_json = jsonb_set(business_json, '{bill_no}', to_jsonb($3::text)) WHERE entity_id = $1 AND chit_id = $2", [seller.entity, marked.chit_id, no]);
    const r = await j('/api/chits/' + chit + '/deliver-lines', { method: 'POST', token: seller.token, body: { billed: no } });
    expect(r.status === 200 && r.b.delivered.length === 1 && Number(r.b.delivered[0].quantity) === 8, said(r));
  });
  await kase('C15', 'an app caller who writes a till into the body is no counter: refused', async () => {
    const chit = await closedWith4();
    const bill = counterBill(chit, 8, ago(2 * HOUR));
    bill.body.purpose = 'invoice';
    delete bill.body.business_json.customer;
    const r = await send(bill, ago(0), seller.token);
    expect(r.status === 409 && r.b.code === 'ORDER_WITHDRAWN' && (await billsNaming(chit)) === 0, said(r));
  });
  await kase('C14', 'a note is this order’s note: an older order’s note with the same number does not answer for it', async () => {
    const older = await ordered(), chit = await ordered(), no = 'DN/' + RUN + '-9';
    await cancelledAnHourAgo(older);
    const body = { recipients: [{ self: true, name: 'self' }], purpose: 'delivery_note', subject: 'Despatched ' + no, manual_subject: 'Despatched ' + no, client_ref: no,
      business_json: { doc: 'despatch', doc_no: no, doc_at: ago(0), till: { id: 'C1' }, against: { chit_id: older } }, line_items: [{ particulars: RICE.name, quantity: 4, unit: 'kg' }] };
    ok(await send({ body }, ago(0)), 'the older note');
    await cancelledAnHourAgo(chit);
    const line = (await pg.query('SELECT line_id::text AS id FROM chit_line WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [chit, seller.entity])).rows[0];
    const r = await j('/api/chits/' + chit + '/deliver-lines', { method: 'POST', token: seller.token, body: { rows: [{ line_id: line.id, quantity: 4, client_ref: no + '/moved:0', reference: no }] } });
    expect(r.status === 409 && r.b.code === 'BILL_NOT_RECORDED', said(r));
  });
  await kase('C16', 'an app despatch note sent after the cancel is marked whatever time it says: its rows move nothing', async () => {
    const chit = await ordered(), no = 'DN/' + RUN + '-16';
    await cancelledAnHourAgo(chit);
    const body = { recipients: [{ self: true, name: 'self' }], purpose: 'delivery_note', subject: 'Despatched ' + no, manual_subject: 'Despatched ' + no, client_ref: no,
      business_json: { doc: 'despatch', doc_no: no, doc_at: ago(2 * HOUR), against: { chit_id: chit } }, line_items: [{ particulars: RICE.name, quantity: 4, unit: 'kg' }] };
    ok(await send({ body }, null, seller.token), 'the app note');
    const line = (await pg.query('SELECT line_id::text AS id FROM chit_line WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [chit, seller.entity])).rows[0];
    const r = await j('/api/chits/' + chit + '/deliver-lines', { method: 'POST', token: seller.token, body: { rows: [{ line_id: line.id, quantity: 4, client_ref: no + '/moved:0', reference: no }] } });
    expect(r.status === 200 && r.b.delivered.length === 0 && r.b.warnings[0].code === 'DELIVERY_ORDER_CANCELLED', said(r));
  });
  await kase('C18', 'the same paper sent again, with the clock and without it (the answer was lost): one chit, one stock movement', async () => {
    const made = ok(await j('/api/products', { method: 'POST', token: seller.token, body: { item_data: { name: 'Sold ' + RUN, unit: 'kg', price: 100 } } }), 'product').b;
    const item = made.item_id || (made.item && made.item.item_id) || (made.product && made.product.item_id);
    expect(item, 'no product id: ' + JSON.stringify(made).slice(0, 200));
    const counted = async () => (await pg.query('SELECT (SELECT count(*) FROM chit_header WHERE entity_id = ANY($1::uuid[]))::int AS chits, (SELECT count(*) FROM stock_movement WHERE entity_id = $2)::int AS moves', [[seller.entity, buyer.entity], seller.entity])).rows[0];
    const sale = counterBill(await ordered(), 2, ago(0), ago(0));
    sale.body.line_items[0].item_id = item;
    const note = { body: { recipients: [{ self: true, name: 'self' }], purpose: 'delivery_note', subject: 'Despatched ' + RUN + '-18', manual_subject: 'Despatched ' + RUN + '-18', client_ref: 'DN/' + RUN + '-18',
      business_json: { doc: 'despatch', doc_no: 'DN/' + RUN + '-18', doc_at: ago(0), till: { id: 'C1' } }, line_items: [{ particulars: RICE.name, quantity: 1, unit: 'kg' }] } };
    const shift = { body: { recipients: [{ self: true, name: 'self' }], purpose: 'general', subject: 'Shift ' + RUN, manual_subject: 'Shift ' + RUN, client_ref: 'SHIFT/C1/' + RUN,
      business_json: { shift: { till: 'C1', from: ago(HOUR), to: ago(0), by: { name: 'Counter' } }, till: { id: 'C1' } }, line_items: [] } };
    for (const [what, paper] of [['the bill', sale], ['the despatch note', note], ['the hand-over', shift]]) {
      const before = await counted();
      const first = await send(paper, ago(0));
      await pause(700);
      const once = await counted();
      const plain = await send(paper, null), timed = await send(paper, ago(0));
      await pause(700);
      const after = await counted();
      expect(first.status === 200 && plain.status === 200 && timed.status === 200 && idOf(plain) === idOf(first) && idOf(timed) === idOf(first), what + ': ' + [first, plain, timed].map(said).join(' | '));
      expect(once.chits > before.chits && after.chits === once.chits && after.moves === once.moves, what + ': ' + JSON.stringify([before, once, after]));
      if (what === 'the bill') expect(once.moves === before.moves + 1, 'the sale moved no stock, so nothing is proved: ' + JSON.stringify([before, once]));
    }
  });
  /* LAST: from here this browser is a counter, and every case above sends its app papers from a browser that is none */
  await kase('C17', 'an enrolled browser is a real counter: its bill above what may be billed is kept, not refused, and marked', async () => {
    const chit = await closedWith4();
    const taken = ok(await j('/api/till/snapshot', { token: seller.token }), 'this browser takes its counter number, as the page does when it opens').b;
    expect(taken.till && taken.till.assigned_id, 'no counter number: ' + JSON.stringify(taken.till));
    const bill = counterBill(chit, 8, ago(0), ago(0));
    const r = await send(bill, ago(0), seller.token);
    await pause(300);
    expect(r.status === 200 && r.b.one_sided && r.b.one_sided.code === 'ORDER_WITHDRAWN' && !(await buyerHolds(bill.number)), said(r));
  });
  const SENT = { why: 'written by the caller', code: 'ORDER_WITHDRAWN' };
  const keptAny = async (number) => (await pg.query("SELECT count(*)::int AS n FROM chit_header WHERE business_json ->> 'bill_no' = $1 AND business_json ? 'order_closed'", [number])).rows[0].n;
  await kase('C19', 'a bill sent with the close mark already in it: stored without it, its repeat answers without it, a later cancel counts it as any other bill', async () => {
    const chit = await ordered();
    const bill = counterBill(chit, 4, ago(2 * HOUR));
    bill.body.business_json.order_closed = SENT;
    const first = await send(bill, ago(0));
    await pause(300);
    expect(first.status === 200 && !first.b.one_sided && (await keptAny(bill.number)) === 0 && (await buyerHolds(bill.number)), 'sent with a mark: ' + said(first) + ' kept ' + (await keptAny(bill.number)));
    const again = await send(bill, ago(0));
    expect(again.status === 200 && again.b.duplicate && !again.b.one_sided, 'the repeat: ' + said(again));
    const open = counterBill(chit, 4, ago(0), 'C1/' + RUN + '-open');
    delete open.body.business_json.order;
    open.body.business_json.order_closed = SENT;
    ok(await send(open, ago(0)), 'a bill of no order');
    expect((await keptAny(open.number)) === 0, 'a bill of no order kept the sent mark');
    await cancelledAnHourAgo(chit);
    const r = await j('/api/chits/' + chit + '/deliver-lines', { method: 'POST', token: seller.token, body: { billed: bill.number } });
    expect(r.status === 200 && r.b.delivered.length === 1 && Number(r.b.delivered[0].quantity) === 4, 'after the cancel: ' + said(r));
  });
  await kase('C20', 'a despatch note sent with the close mark already in it: stored without it, its rows are written after a later cancel', async () => {
    const chit = await ordered(), no = 'DN/' + RUN + '-20';
    const body = { recipients: [{ self: true, name: 'self' }], purpose: 'delivery_note', subject: 'Despatched ' + no, manual_subject: 'Despatched ' + no, client_ref: no,
      business_json: { doc: 'despatch', doc_no: no, doc_at: ago(2 * HOUR), against: { chit_id: chit }, order_closed: SENT }, line_items: [{ particulars: RICE.name, quantity: 4, unit: 'kg' }] };
    ok(await send({ body }, null, seller.token), 'the note');
    expect((await pg.query("SELECT count(*)::int AS n FROM chit_header WHERE entity_id = $1 AND business_json ->> 'doc_no' = $2 AND business_json ? 'order_closed'", [seller.entity, no])).rows[0].n === 0, 'the note kept the sent mark');
    await cancelledAnHourAgo(chit);
    const line = (await pg.query('SELECT line_id::text AS id FROM chit_line WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [chit, seller.entity])).rows[0];
    const r = await j('/api/chits/' + chit + '/deliver-lines', { method: 'POST', token: seller.token, body: { rows: [{ line_id: line.id, quantity: 4, client_ref: no + '/moved:0', reference: no }] } });
    expect(r.status === 200 && r.b.delivered.length === 1, 'after the cancel: ' + said(r));
  });
  await pg.end();
  finish('ORD-107 3b');
})().catch((e) => { console.error(e); process.exit(1); });
