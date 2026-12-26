'use strict';
/**
 * tests/ord-107-dead-order.realstack.cjs - ORD-107 steps 1 and 2: A CANCELLED ORDER LEAVES THE BILL IT LIST AND TAKES NO NEW PRICE, CHANGE OR AGREEMENT, AND A ROUND IS ANSWERED ONCE (real Postgres, api as cb_app).
 * The bill itself is judged in step 3, with the counter; ORD-107 is open until then.
 *
 * Before (verify-1225, real doors): after the buyer cancels, the order stays on the Bill it list, and Agree on a round of a cancelled quote moves the money 800 -> 720.
 * Agree twice at once answered 200 and 500; Agree and No at once answered 200 and 200 and left a rejected round with the money moved.
 * Hand figures: order 8 kg x 100.00 = 800.00; round at 90.00 = 720.00; 4 kg delivered of 8 = 400.00 (40000 minor) not yet billed.
 * Run: node tests/ord-107-dead-order.realstack.cjs   (API_BASE / TRUTH_DB as tests/lib/truth-harness.cjs says; LOCAL OR A NAMED SIT BOX)
 * CARD 01-rail-core-the-chit/status-the-one-status-writer (ORD-107)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, pause, kase, expect, order, freshShop, finish } = H;
const RUN = 'o107' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const RICE = { name: 'Rice ' + RUN, unit: 'kg', price: 100 };

let pg, buyer, seller, seatToken, serial = 0;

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
/** the buyer answers the round: accept or reject */
const answer = (q, how) => j('/api/chits/' + q.chit + '/proposals/' + q.id + '/' + how, { method: 'POST', token: buyer.token, body: {} });
/** the round's status on every copy */
const rounds = async (chit) => (await pg.query('SELECT status FROM chit_proposal WHERE chit_id = $1', [chit])).rows.map((r) => r.status);
/** how many history lines of one kind each copy holds */
const lines = async (chit, action) => (await pg.query('SELECT count(*)::int AS n FROM state_log WHERE chit_id = $1 AND action = $2 GROUP BY entity_id', [chit, action])).rows.map((r) => r.n);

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
  for (const [id, title, cancel] of [['A1', 'Agree on a round of a cancelled quote (both confirmed)', cancelled], ['A1b', 'Agree on a round of a quote the buyer withdrew, not yet confirmed', withdrawn]]) {
    await kase(id, title + ' is refused and no money moves', async () => {
      const q = await quoted();
      await cancel(q.chit);
      const r = await answer(q, 'accept');
      expect(r.status === 409, 'got ' + said(r));
      const now = await values(q.chit);
      expect(now.length === 2 && now.every((v) => v === 800), 'the copies say ' + now.join(' and '));
      expect((await rounds(q.chit)).every((s) => s !== 'accepted'), 'a copy holds the round accepted');
    });
  }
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
        const said2 = await lines(q.chit, state[0] === 'accepted' ? 'proposal_accepted' : 'proposal_rejected');
        expect(said2.every((n) => n === 1) && !(await lines(q.chit, state[0] === 'accepted' ? 'proposal_rejected' : 'proposal_accepted')).length, 'history, turn ' + turn);
      }
      return seen.join(' · ');
    });
  }
  await kase('C1', 'a cancel closes the open round on both copies with one history line each, and keeps the time on the buyer\'s sent copy', async () => {
    const q = await quoted();
    await withdrawn(q.chit);
    const state = await rounds(q.chit);
    expect(state.length === 2 && state.every((s) => s === 'superseded'), 'the rounds say ' + state.join(' and '));
    const told = await lines(q.chit, 'proposal_closed');
    expect(told.length === 2 && told.every((n) => n === 1), 'history ' + told.join(' and '));
    const sent = (await pg.query("SELECT cancel_requested_at FROM chit_status WHERE chit_id = $1 AND entity_id = $2 AND direction = 'sent'", [q.chit, buyer.entity])).rows[0];
    expect(sent && sent.cancel_requested_at, 'no time on the sent copy');
  });
  await kase('F1', 'a failure on the second copy leaves every copy as it was, and the repeat lands once', async () => {
    const q = await quoted();
    await pg.query("CREATE FUNCTION o107_stop() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF NEW.entity_id = '" + seller.entity + "' AND NEW.status = 'accepted' THEN RAISE EXCEPTION 'o107 stop'; END IF; RETURN NEW; END $f$");
    await pg.query('CREATE TRIGGER o107_stop BEFORE UPDATE ON chit_proposal FOR EACH ROW EXECUTE FUNCTION o107_stop()');
    let failed;
    try {
      failed = await answer(q, 'accept');
    } finally {
      await pg.query('DROP TRIGGER o107_stop ON chit_proposal');
      await pg.query('DROP FUNCTION o107_stop()');
    }
    expect(failed.status >= 500, 'the stopped answer said ' + said(failed));
    expect((await values(q.chit)).every((v) => v === 800), 'one copy moved');
    expect((await rounds(q.chit)).every((s) => s === 'proposed'), 'the round is no longer open');
    ok(await answer(q, 'accept'), 'the repeat');
    expect((await values(q.chit)).every((v) => v === 720), 'the repeat did not land on both');
    const told = await lines(q.chit, 'proposal_accepted');
    expect(told.length === 2 && told.every((n) => n === 1), 'history ' + told.join(' and '));
  });
  await kase('N1','after the other party says no, a new round works as before', async () => {
    const q = await quoted();
    ok(await answer(q, 'reject'), 'no');
    const next = ok(await j('/api/chits/' + q.chit + '/proposals', { method: 'POST', token: seller.token, body: priced(95) }), 'a new round').b;
    ok(await answer({ chit: q.chit, id: next.proposal_id }, 'accept'), 'agree the new round');
    expect((await values(q.chit)).every((v) => v === 760), 'the new round is 8 x 95');
  });
  await kase('M1', 'a quote request to two suppliers takes no priced round, said in plain words', async () => {
    const second = await freshShop(RUN + 'v', 'Other seller', { tax: { registered: false } });
    const no = RUN + '-' + (serial += 1);
    const body = order(no, [[RICE, 8]], { to: { bridge: seller.bridge, name: seller.name } });
    body.business_json.deal_type = 'rfq';
    body.recipients.push({ bridge_id: second.bridge, display_name: second.name, kind: 'to' });
    const chit = idOf(ok(await j('/api/chits/send', { method: 'POST', token: buyer.token, body }), 'order to two'));
    await pause(500);
    const refused = await j('/api/chits/' + chit + '/proposals', { method: 'POST', token: seller.token, body: priced(90) });
    expect(refused.status === 409 && /several suppliers/.test(said(refused)), 'wanted 409 naming several suppliers, got ' + said(refused));
    const terms = await j('/api/chits/' + chit + '/proposals', { method: 'POST', token: seller.token, body: { terms: { date: '2027-01-05' } } });
    expect(terms.status === 409 && terms.b.code === 'PROPOSAL_SEVERAL_SUPPLIERS', 'a terms round: ' + said(terms));
    expect((await rounds(chit)).length === 0, 'a round was written');
  });
  await kase('S1','a seat without the cost right reads no price of a round and agrees none; a quantity alone it may agree', async () => {
    buyer = await freshShop(RUN + 'c', 'Seat buyer', { tax: { registered: false } }); /* a pair of its own: the case is about an order to one supplier */
    seller = await freshShop(RUN + 'u', 'Seat seller', { tax: { registered: false } });
    const tag = 'seat1';
    const person = ok(await j('/api/actors', { method: 'POST', token: buyer.token, body: { display_name: 'Seat', actor_key: tag, email: RUN + tag + '@test.chitbridge', access_level: 'editor', whole_entity: true, can_see_costs: false } }), 'add the seat').b;
    ok(await j('/api/actors/' + person.actor.identity_id, { method: 'PATCH', token: buyer.token, body: { access_level: 'editor', can_see_costs: false } }), 'the owner takes the cost right away');
    const seat = seatToken = ok(await j('/api/actors/login', { method: 'POST', body: { username: person.actor.login_format, otp: H.ENTITY_OTP } }), 'first sign-in').b.token;
    const q = await quoted();
    const read = await j('/api/chits/' + q.chit + '/proposals', { token: seat });
    expect(read.status === 200 && !/"(price|total|net|gross)":\s*\d/.test(JSON.stringify(read.b)) && !/:\s*"?(90|720)(\.0+)?"?\s*[,}\]]/.test( /* a figure as a value: an id may hold the same digits */JSON.stringify(read.b.proposals.map((round) => [round.money, round.edits]))), 'the seat read ' + JSON.stringify(read.b).slice(0, 300));
    const refused = await j('/api/chits/' + q.chit + '/proposals/' + q.id + '/accept', { method: 'POST', token: seat, body: {} });
    expect(refused.status === 403 && refused.b.code === 'COST_BLIND', 'agreeing a price: ' + said(refused));
    expect((await values(q.chit)).every((v) => v === 800), 'money moved');
    ok(await j('/api/chits/' + q.chit + '/proposals/' + q.id + '/reject', { method: 'POST', token: seat, body: {} }), 'the seat says no');
    const fewer = ok(await j('/api/chits/' + q.chit + '/proposals', { method: 'POST', token: seller.token, body: { lines: [{ line_index: 0, price: 100, quantity: 6 }] } }), 'a round of quantity alone').b;
    const agreed = await j('/api/chits/' + q.chit + '/proposals/' + fewer.proposal_id + '/accept', { method: 'POST', token: seat, body: {} });
    expect(agreed.status === 200, 'agreeing a quantity: ' + said(agreed));
  });
  /* the next cases ask the same seat of S1's pair of shops at the other doors */
  const seatIn = async () => seatToken; /* S1 signed the seat in: its first code is used once */
  const kept = async (chit) => (await rounds(chit)).length;
  const ruled = (r) => expect(r.status === 403 && r.b.code === 'COST_BLIND', 'wanted 403 COST_BLIND, got ' + said(r));
  await kase('S2', 'the cost rule holds for a price asked in words, on a new round and on a counter', async () => {
    const seat = await seatIn(), q = await quoted(), before = await kept(q.chit);
    const asking = { lines: [{ line_index: 0, quantity: 8, requested_price: '90' }] };
    ruled(await j('/api/chits/' + q.chit + '/proposals', { method: 'POST', token: seat, body: asking }));
    ruled(await j('/api/chits/' + q.chit + '/proposals/' + q.id + '/counter', { method: 'POST', token: seat, body: asking }));
    expect((await kept(q.chit)) === before, 'a round was written');
    ok(await j('/api/chits/' + q.chit + '/proposals/' + q.id + '/counter', { method: 'POST', token: buyer.token, body: asking }), 'the owner asks the same');
  });
  await kase('S3', 'a quantity and a note alone pass the cost rule', async () => {
    const seat = await seatIn(), q = await quoted();
    ok(await j('/api/chits/' + q.chit + '/proposals/' + q.id + '/counter', { method: 'POST', token: seat, body: { lines: [{ line_index: 0, quantity: 5, note: 'fewer' }], note: 'fewer please' } }), 'the seat asks fewer');
  });
  await kase('S4', 'free words on a round are left out for the seat', async () => {
    const seat = await seatIn(), q = await quoted();
    ok(await j('/api/chits/' + q.chit + '/proposals', { method: 'POST', token: seller.token, body: { lines: [{ line_index: 0, price: 90, quantity: 8, reason: 'ninety: 90' }], note: 'we can do 90' } }), 'a round with words');
    const read = await j('/api/chits/' + q.chit + '/proposals', { token: seat });
    expect(read.status === 200 && !/we can do|ninety/.test(JSON.stringify(read.b)), 'the seat read the words');
    const own = await j('/api/chits/' + q.chit + '/proposals', { token: buyer.token });
    expect(/we can do/.test(JSON.stringify(own.b)), 'the owner no longer reads the words');
  });
  await kase('S5', 'a change sent to the amend door is judged by the same rule before a round is made', async () => {
    const seat = await seatIn(), q = await quoted(), before = await kept(q.chit);
    const line = (await pg.query('SELECT line_id::text AS id FROM chit_line WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [q.chit, buyer.entity])).rows[0];
    ruled(await j('/api/chits/' + q.chit + '/amend', { method: 'POST', token: seat, body: { edits: [{ line_index: 0, line_id: line.id, line: { particulars: RICE.name, quantity: 8, unit: 'kg', price: 70 }, reason_code: 'rate_agreed' }] } }));
    expect((await kept(q.chit)) === before, 'a round was written');
  });
  await kase('S6', 'a round with no edit in another currency is not agreed by the seat; the owner may', async () => {
    const seat = await seatIn(), q = await quoted();
    const other = ok(await j('/api/chits/' + q.chit + '/proposals', { method: 'POST', token: seller.token, body: { lines: [], currency_code: 'USD', note: 'in dollars' } }), 'a round in another currency').b;
    ruled(await j('/api/chits/' + q.chit + '/proposals/' + other.proposal_id + '/accept', { method: 'POST', token: seat, body: {} }));
    expect((await values(q.chit)).every((v) => v === 800), 'money moved');
    ok(await j('/api/chits/' + q.chit + '/proposals/' + other.proposal_id + '/accept', { method: 'POST', token: buyer.token, body: {} }), 'the owner agrees the same');
    const after = (await pg.query("SELECT d.total_value::numeric AS total, d.currency_code, (h.summary_json -> 'money' ->> 'total')::numeric AS money FROM chit_detail d JOIN chit_header h ON h.chit_id = d.chit_id AND h.entity_id = d.entity_id WHERE d.chit_id = $1", [q.chit])).rows;
    expect(after.length > 0 && after.every((row) => row.currency_code === 'USD' && Number(row.total) === 800 && Number(row.money) === Number(row.total)), 'the copies hold ' + JSON.stringify(after));
  });
  await kase('S7', 'for the seat a price sent on a new round, a counter or a change is refused whatever it is, the stored one too', async () => {
    const seat = await seatIn(), q = await quoted(), before = await kept(q.chit);
    const same = { lines: [{ line_index: 0, quantity: 8, requested_price: String(RICE.price) }] };
    ruled(await j('/api/chits/' + q.chit + '/proposals', { method: 'POST', token: seat, body: same }));
    ruled(await j('/api/chits/' + q.chit + '/proposals/' + q.id + '/counter', { method: 'POST', token: seat, body: same }));
    const line = (await pg.query('SELECT line_id::text AS id FROM chit_line WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [q.chit, buyer.entity])).rows[0];
    ruled(await j('/api/chits/' + q.chit + '/amend', { method: 'POST', token: seat, body: { edits: [{ line_index: 0, line_id: line.id, line: { particulars: RICE.name, quantity: 8, unit: 'kg', price: RICE.price }, reason_code: 'rate_agreed' }] } }));
    expect((await kept(q.chit)) === before, 'a round was written');
  });
  await kase('S8', 'a comment typed on a changed line is left out for the seat', async () => {
    const seat = await seatIn(), q = await quoted();
    ok(await j('/api/chits/' + q.chit + '/proposals', { method: 'POST', token: seller.token, body: { lines: [{ line_index: 0, price: 90, quantity: 8, line: { comment: 'ninety agreed' } }] } }), 'a round with a comment');
    const own = await j('/api/chits/' + q.chit + '/proposals', { token: buyer.token });
    expect(/ninety agreed/.test(JSON.stringify(own.b)), 'the owner does not read the comment');
    const read = await j('/api/chits/' + q.chit + '/proposals', { token: seat });
    expect(read.status === 200 && !/ninety/.test(JSON.stringify(read.b)), 'the seat read the comment');
  });
  await kase('S9', 'a business that is no party to the order reads and answers nothing of its round', async () => {
    const third = await freshShop(RUN + 'w', 'Third business', { tax: { registered: false } }), q = await quoted();
    const read = await j('/api/chits/' + q.chit + '/proposals', { token: third.token });
    expect(read.status === 404 || !((read.b && read.b.proposals) || []).length, 'it read ' + JSON.stringify(read.b).slice(0, 200));
    const answer = await j('/api/chits/' + q.chit + '/proposals/' + q.id + '/accept', { method: 'POST', token: third.token, body: {} });
    expect(answer.status >= 400 && (await values(q.chit)).every((v) => v === 800), 'it answered: ' + said(answer));
  });
  await pg.end();
  finish('ORD-107');
})().catch((e) => { console.error(e); process.exit(1); });
