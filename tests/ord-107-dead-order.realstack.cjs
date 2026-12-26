'use strict';
/**
 * tests/ord-107-dead-order.realstack.cjs - ORD-107 / RAIL-269: AN ORDER THAT WAS CANCELLED TAKES NO BILL AND NO AGREEMENT, AND ONE ROUND IS ANSWERED ONCE (real Postgres, api as cb_app).
 *
 * Before (verify-1225, real doors): the buyer cancels an order, the supplier's bill naming it goes through (200) and stands at the buyer as pending; Agree on a round of a cancelled quote moves the money 800 -> 720; Agree twice at once answers 200 and 500; Agree and No at once both answer 200.
 * Hand figures: order 8 kg x 100.00 = 800.00; round at 90.00 = 720.00.
 *   B1 cancel, nothing delivered, then the bill -> 409 in words with the day of the cancel; the buyer holds no bill.
 *   B2 4 of 8 delivered, cancel, bill for 8 -> 409; bill for 4 -> 200; a second bill for 4 -> 409 (nothing delivered is left).
 *   A1 cancel, then Agree on the open round -> 409; both copies stay 800.00.
 *   A2 Agree twice at once -> one 200, one 409; 720.00 on both copies.
 *   A3 Agree and No at once -> one 200, one 409; both copies hold what the winner said.
 * Run: node tests/ord-107-dead-order.realstack.cjs   (API_BASE / TRUTH_DB as tests/lib/truth-harness.cjs says; LOCAL OR A NAMED SIT BOX)
 * CARD 01-rail-core-the-chit/status-the-one-status-writer (ORD-107)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, pause, kase, expect, order, invoice, freshShop, finish } = H;
const RUN = 'o107' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const RICE = { name: 'Rice ' + RUN, unit: 'kg', price: 100 };
const today = () => new Date().toLocaleDateString('en-GB', { day: '2-digit', timeZone: 'Asia/Kolkata' }); /* the day of the cancel, on the IN shop's clock */

let pg, buyer, seller, serial = 0;

const idOf = (r) => r.b.chit_id || (r.b.chit && r.b.chit.chit_id);
const send = (shop, body) => j('/api/chits/send', { method: 'POST', token: shop.token, body });
const values = async (chit) => (await pg.query('SELECT total_value::numeric AS v FROM chit_detail WHERE chit_id = $1', [chit])).rows.map((r) => Number(r.v));
const bills = async (chit) => (await pg.query("SELECT count(*)::int AS n FROM chit_header WHERE entity_id = $1 AND business_json -> 'order' ->> 'from' = $2", [buyer.entity, chit])).rows[0].n;
const rounds = async (chit) => (await pg.query('SELECT status FROM chit_proposal WHERE chit_id = $1 ORDER BY entity_id', [chit])).rows.map((r) => r.status);

/** the buyer orders 8 kg at 100.00; a quote request when asked */
async function ordered(quote) {
  const no = RUN + '-' + (serial += 1);
  const body = order(no, [[RICE, 8]], { to: { bridge: seller.bridge, name: seller.name } });
  if (quote) body.business_json.deal_type = 'rfq';
  const chit = idOf(ok(await send(buyer, body), 'order'));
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
const billFor = (chit, qty, no) => send(seller, invoice(no || RUN + '-B' + (serial += 1), [[RICE, qty]], { to: { bridge: buyer.bridge, name: buyer.name }, against: chit }));
/** the seller's receivable (1300) in minor units, after the books settle */
async function owedToSeller() {
  await pause(3500);
  const r = ok(await j('/api/books/trial-balance?asOf=2099-12-31', { token: seller.token }), 'trial balance').b;
  return (r.rows || []).filter((row) => String(row.code) === '1300').reduce((sum, row) => sum + (row.dr_minor || 0) - (row.cr_minor || 0), 0);
}
/** what the Bill it list offers of this order: the quantities still to bill */
const offered = async (chit) => (ok(await j('/api/till/tasks?kind=despatch', { token: seller.token }), 'Bill it list').b.tasks || []).filter((task) => task.chit_id === chit).flatMap((task) => task.lines.map((line) => line.remaining));
async function delivered(chit, qty) {
  const line = (await pg.query('SELECT line_id::text AS id FROM chit_line WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [chit, seller.entity])).rows[0];
  ok(await j('/api/chits/' + chit + '/deliver-lines', { method: 'POST', token: seller.token, body: { rows: [{ line_id: line.id, quantity: qty }] } }), 'deliver ' + qty);
}
async function quoted() {
  const chit = await ordered(true);
  const round = ok(await j('/api/chits/' + chit + '/proposals', { method: 'POST', token: seller.token, body: { lines: [{ line_index: 0, price: 90, quantity: 8 }] } }), 'round').b;
  return { chit, id: round.proposal_id || (round.proposal && round.proposal.proposal_id) };
}
const answer = (q, how) => j('/api/chits/' + q.chit + '/proposals/' + q.id + '/' + how, { method: 'POST', token: buyer.token, body: {} });
const said = (r) => r.status + ' ' + (r.b.code || '') + ' ' + (r.b.message || r.b.detail || '');
const refusedForCancel = (r) => expect(r.status === 409 && /cancel|withdr/i.test(said(r)) && said(r).includes(today()), 'wanted 409 with the day of the cancel, got ' + said(r));

(async () => {
  pg = new Client({ connectionString: DB });
  await pg.connect();
  buyer = await freshShop(RUN + 'b', 'Cancel buyer', { tax: { registered: false } });
  seller = await freshShop(RUN + 's', 'Cancel seller', { tax: { registered: false } });
  ok(await j('/api/books/enable', { method: 'POST', token: seller.token, body: { walkin_grain: 'bill' } }), 'books on');

  await kase('B1', 'a bill naming a cancelled order, nothing delivered, is refused', async () => {
    const chit = await ordered();
    await cancelled(chit);
    const r = await billFor(chit, 8);
    refusedForCancel(r);
    expect((await bills(chit)) === 0, 'the buyer holds a bill');
    expect((await owedToSeller()) === 0, 'the refused bill was posted: owed ' + (await owedToSeller()));
    expect((await offered(chit)).length === 0, 'the Bill it list still offers ' + (await offered(chit)).join());
    return said(r);
  });
  await kase('B2', 'after a part delivery, only what was delivered before the cancel is billed', async () => {
    const chit = await ordered();
    await delivered(chit, 4);
    await withdrawn(chit);
    expect((await offered(chit)).join() === '4', 'the Bill it list offers ' + (await offered(chit)).join() + ', wanted the 4 delivered');
    const before = await owedToSeller(), no = RUN + '-part';
    refusedForCancel(await billFor(chit, 8, no));
    const four = await billFor(chit, 4, no); /* the refused bill used no number */
    expect(four.status === 200, 'the delivered 4 kg were refused: ' + said(four));
    const posted = (await owedToSeller()) - before;
    expect(posted === 40000, 'the bill for 4 posted ' + posted + ', wanted 40000 (400.00)');
    refusedForCancel(await billFor(chit, 4));
    expect((await offered(chit)).length === 0, 'billed in full and still offered');
    return 'billed 4, posted 400.00';
  });
  await kase('B3', 'the Bill it list after a cancel offers what was delivered and not billed: 8 of 8 gives 8, 4 of 8 gives 4', async () => {
    const seen = [];
    for (const qty of [8, 4]) {
      const chit = await ordered();
      await delivered(chit, qty);
      await withdrawn(chit);
      seen.push((await offered(chit)).join() || 'nothing');
    }
    expect(seen.join('/') === '8/4', 'offered ' + seen.join('/'));
    return seen.join('/');
  });
  await kase('B4', 'a counter bill passes as before (its own rule comes with the counter)', async () => {
    const chit = await ordered();
    await cancelled(chit);
    const body = invoice('C1/' + (Date.now() % 1e6), [[RICE, 8]], { to: { bridge: buyer.bridge, name: buyer.name }, against: chit });
    body.business_json.till = { id: 'C1', name: 'Counter 1', host: 'browser' };
    const r = await send(seller, body);
    expect(r.status === 200, 'refused: ' + said(r));
  });
  await kase('B5', 'an app bill without a number counts as billed: the delivered 4 are taken once', async () => {
    const chit = await ordered();
    await delivered(chit, 4);
    await withdrawn(chit);
    const unnumbered = () => {
      const body = invoice(RUN + '-n' + (serial += 1), [[RICE, 4]], { to: { bridge: buyer.bridge, name: buyer.name }, against: chit });
      delete body.business_json.bill_no;
      return send(seller, body);
    };
    const first = await unnumbered();
    expect(first.status === 200, 'the first was refused: ' + said(first));
    refusedForCancel(await unnumbered());
  });
  await kase('A1','Agree on a round of a cancelled quote is refused and no money moves', async () => {
    const q = await quoted();
    await cancelled(q.chit);
    const r = await answer(q, 'accept');
    expect(r.status === 409, 'wanted 409, got ' + said(r));
    const now = await values(q.chit);
    expect(now.length === 2 && now.every((v) => v === 800), 'the copies say ' + now.join(' and '));
    return said(r);
  });
  for (const [id, title, second] of [['A2', 'Agree twice at once', 'accept'], ['A3', 'Agree and No at once', 'reject']]) {
    await kase(id, title + ': answered once', async () => {
      const seen = [];
      for (let turn = 0; turn < 4; turn++) {
        const q = await quoted();
        const both = turn % 2 ? [answer(q, second), answer(q, 'accept')] : [answer(q, 'accept'), answer(q, second)];
        const codes = (await Promise.all(both)).map((r) => r.status).sort();
        const state = await rounds(q.chit), now = await values(q.chit);
        seen.push(codes.join('+') + ' ' + state.join('/') + ' ' + now.join('/'));
        expect(codes.join() === '200,409', 'turn ' + turn + ': ' + seen[turn]);
        expect(new Set(state).size === 1 && now.every((v) => v === (state[0] === 'accepted' ? 720 : 800)), 'the copies disagree, turn ' + turn + ': ' + seen[turn]);
      }
      return seen.join(' · ');
    });
  }
  await pg.end();
  finish('ORD-107');
})().catch((e) => { console.error(e); process.exit(1); });
