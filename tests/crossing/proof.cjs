'use strict';
/**
 * tests/crossing/proof.cjs — the crossing proof's driver. It RUNS ON A TEST BOX (in a node container) and talks to the installations over their public https addresses only:
 * no ssh key, no database. The database side is one read-only SELECT per installation (phase `sql` writes it; the operator runs it on each box and brings the JSON back)
 * and phase `verify` compares. The expected answer of every row is written in the call that makes it, before the run.
 * USE  echo '{"sit-in":["<TESTER_CODE>","<TZ>"],...}' | node proof.cjs <phase> [args]      (codes are read on each box at run time and only ever piped)
 * PHASES  setup · lapsed <box>:<user_id> <box>:<user_id> · there <buyer> <seller> <tag> · trade · hold · privacy · trust-job · two-down · sql · verify
 * State (ids and markers only, never a token or code) is in ./out/state.json; each phase writes ./out/<phase>.json.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const topology = require('./lib/topology.cjs');
const client = require('./lib/client.cjs');
const provision = require('./lib/provision.cjs');
const secretLib = require('./lib/secret.cjs');
const flow = require('./lib/flow.cjs');
const { sleep, waitFor, sha256 } = require('./lib/compare.cjs');

const OUT = path.join(__dirname, 'out');
const STATE = path.join(OUT, 'state.json');
const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { run: 'p' + Date.now().toString(36), chits: {}, markers: {}, shops: {} };
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 1));
const rows = [];
let phase = 'none';

const short = (x, n) => String(typeof x === 'string' ? x : JSON.stringify(x === undefined ? null : x)).slice(0, n || 260);
/** one matrix row: what was expected (written first), what came */
function check(id, expected, ok, got) {
  rows.push({ id, expected, verdict: ok ? 'PASS' : 'FAIL', got: short(got, 600), at: new Date().toISOString() });
  console.log((ok ? 'PASS ' : 'FAIL ') + id.padEnd(8) + ' ' + expected + (ok ? '' : '  -> ' + short(got)));
  fs.writeFileSync(path.join(OUT, phase + '.json'), JSON.stringify(rows, null, 1));
  return ok;
}
const record = check;
const jot = (...a) => note(...a);
/** a fact recorded with no verdict (what a person was told) */
function note(id, what, got) {
  rows.push({ id, expected: what, verdict: 'NOTE', got: short(got, 900), at: new Date().toISOString() });
  console.log('NOTE ' + id.padEnd(8) + ' ' + what + ' :: ' + short(got, 400));
  fs.writeFileSync(path.join(OUT, phase + '.json'), JSON.stringify(rows, null, 1));
}
const answer = (r) => ({ http: r.status, body: r.body && Object.keys(r.body).length ? r.body : r.type });

const topo = topology.load();
let codes = {};
const secretFor = (box) => {
  if (!codes[box]) throw new Error('no tester code was piped for ' + box);
  return new secretLib.Secret(secretLib.expand(codes[box][0], codes[box][1] || secretLib.DEFAULT_ZONE));
};
const sessions = new Map();
/** a topology shop (registered on first use) */
async function shop(key) {
  if (!sessions.has(key)) {
    const row = Object.assign({ key }, topo.shops[key]);
    const who = await provision.ensure(topo, row, secretFor(row.installation));
    state.shops[key] = { box: row.installation, user_id: row.user_id, bridge_id: who.bridge_id, entity_id: who.entity_id };
    save();
    sessions.set(key, who);
  }
  topo.shops[key].bridge_id = sessions.get(key).bridge_id;
  return sessions.get(key);
}
/** any shop that already exists: <box>:<user_id> */
async function existing(spec) {
  const [box, user_id] = spec.split(':');
  return client.signIn(topo, { key: user_id, user_id, installation: box }, secretFor(box));
}

const text = async (who, p) => JSON.stringify((await who.get(p)).body);
const chitPath = (id, tail) => '/api/chits/' + id + (tail || '');
/** wait until the OTHER shop's own screen data (its api) holds the words */
const arrives = async (who, p, words, ms) => (await waitFor(async () => ((await text(who, p)).includes(words) ? true : null), { timeoutMs: ms || 150000, everyMs: 5000 })).ok;
const lineIdOf = (body) => (JSON.stringify(body).match(/"line_id":"([0-9a-f-]{36})"/) || [])[1];
const tag = (w) => '[CTPX ' + state.run + '] ' + w;

/** add the far shop as a supplier by its address, → the stub row */
async function connect(buyerKey, sellerKey) {
  await shop(buyerKey);
  await shop(sellerKey);
  const ctx = { topo, shop };
  return flow.addSupplier(ctx, buyerKey, sellerKey);
}

/** buyer orders one catalogue item from the far seller */
async function order(buyerKey, sellerKey, qty, label) {
  const buyer = await shop(buyerKey);
  const { add, stub } = await connect(buyerKey, sellerKey);
  if (!stub) throw new Error('connect ' + buyerKey + ' -> ' + sellerKey + ': ' + short(answer(add)));
  const cat = await flow.catalogue(buyer, stub.supplier_entity_id);
  const item = flow.pickItem(cat.items, topo.shops[sellerKey].fixture && topo.shops[sellerKey].fixture.item_match) || cat.items[0];
  if (!item) throw new Error('empty catalogue: ' + short(cat.body));
  const body = flow.orderBody({ runId: state.run, subject: tag }, stub, topo.shops[sellerKey], item, qty, { currency: cat.currency, subject: label, ref: label + '-' + Date.now().toString(36) });
  const sent = await buyer.send(body);
  return { sent, stub, item, cat, body };
}

const PHASES = {
  async setup() {
    for (const key of ['chennai', 'sydney', 'in-cafe', 'in-workshop', 'au-workshop', 'au-service', 'customer', 'twinA', 'twinB']) {
      try {
        const who = await shop(key);
        check('S.' + key, 'the shop exists on ' + topo.shops[key].installation + ' with a bridge id', !!who.bridge_id, who.bridge_id);
      } catch (e) {
        check('S.' + key, 'the shop can be made through the app', false, e.message);
      }
    }
  },

  /** BEFORE renewal: two shops that already trade across installations (from before 19 Dec), each action once, and what the person is told */
  async lapsed([aSpec, bSpec]) {
    const a = await existing(aSpec);
    const me = (await a.get('/api/entities/me')).body.entity || {};
    const b = await existing(bSpec);
    const them = (await b.get('/api/entities/me')).body.entity || {};
    const sup = (await a.get('/api/relationships/suppliers?limit=100')).body;
    const stub = (sup.suppliers || sup.rows || sup.items || []).find((r) => r.bridge_id === them.bridge_id);
    note('L.pair', 'the pair used', { a: aSpec, a_bridge: me.bridge_id, b: bSpec, b_bridge: them.bridge_id, stub: !!stub });

    note('L.search', 'search on the other installation', answer(await a.get('/api/entities/search?q=' + encodeURIComponent(them.display_name || them.user_id) + '&where=' + bSpec.split(':')[0])));
    /* the address typed is the other shop's own, so a lapsed run needs no third box */
    const addr = them.bridge_id + '@' + topo.installations[bSpec.split(':')[0]].domain;
    note('L.connect', 'add a supplier by address on the other installation', answer(await a.post('/api/relationships/suppliers', { supplier_bridge_id: addr })));
    if (stub) {
      const body = flow.generalBody({ runId: state.run, subject: tag }, stub, them, 'lapsed send');
      const sent = await a.send(body);
      note('L.send', 'send a new chit', answer(sent));
      check('L.send.0', 'a refused send leaves nothing at the sender', !(await text(a, '/api/chits/sent?limit=10')).includes('lapsed send') || sent.ok, 'listed in sent');
    }
    const sentList = (await a.get('/api/chits/sent?limit=50')).body;
    const inbox = (await a.get('/api/chits/inbox?limit=50')).body;
    const all = [].concat(sentList.chits || sentList.rows || sentList.items || [], inbox.chits || inbox.rows || inbox.items || []);
    let chit = null;
    for (const c of all.slice(0, 40)) {
      if ((await text(b, chitPath(c.chit_id))).includes(c.chit_id)) {
        chit = c.chit_id;
        break;
      }
    }
    if (!chit) return note('L.chit', 'no chit both shops hold', all.length);
    state.chits.lapsed = { chit, a: aSpec, b: bSpec };
    state.markers.lapsedMsg = 'LAPSEDMSG-' + state.run;
    save();
    note('L.msg', 'a message while lapsed (queued BEFORE renewal)', answer(await a.post(chitPath(chit, '/messages'), { message_text: state.markers.lapsedMsg, thread_type: 'external' })));
    await sleep(3000);
    note('L.status', 'a status move while lapsed', answer(await a.put(chitPath(chit, '/status'), { status: 'in_progress', note: tag('lapsed status') })));
    const d = await a.post(chitPath(chit, '/disputes'), { category: 'docs', reason: tag('lapsed dispute'), target_entity_id: stub && stub.supplier_entity_id });
    note('L.dispute', 'raise a dispute while lapsed', answer(d));
    await sleep(90000);
    const read = (await a.get(chitPath(chit))).body;
    note('L.screen', 'what the sender\'s chit read says 90 s later', read.ctp_unconfirmed || (read.chit || {}).ctp_unconfirmed || 'no ctp_unconfirmed field');
    const theirs = await text(b, chitPath(chit, '/messages'));
    check('L.msg.0', 'while lapsed the message is NOT on the other side', !theirs.includes(state.markers.lapsedMsg), 'arrived');
  },

  /** AFTER renewal: did the queued message arrive by itself? */
  async renewed() {
    const l = state.chits.lapsed;
    const a = await existing(l.a);
    const b = await existing(l.b);
    const t0 = Date.now();
    const got = await arrives(b, chitPath(l.chit, '/messages'), state.markers.lapsedMsg, 20 * 60 * 1000);
    check('L.after', 'the message queued while lapsed arrives after renewal with nobody doing anything', got, 'not there after ' + Math.round((Date.now() - t0) / 1000) + ' s');
    note('L.after.s', 'seconds waited', Math.round((Date.now() - t0) / 1000));
    const read = (await a.get(chitPath(l.chit))).body;
    note('L.after.mark', 'the sender\'s waiting mark now', read.ctp_unconfirmed || (read.chit || {}).ctp_unconfirmed || 'gone');
  },

  /** every event kind from one shop to the other, each step read on the OTHER side's own api. Run once each way: `there chennai sydney A`, `there sydney chennai B` */
  async there([buyerKey = 'chennai', sellerKey = 'sydney', way = 'A']) {
    const seller = await shop(sellerKey);
    const buyer = await shop(buyerKey);
    const check = (id, ...rest) => record(way + '.' + id, ...rest);
    const note = (id, ...rest) => jot(way + '.' + id, ...rest);
    const order_ = (qty, label) => order(buyerKey, sellerKey, qty, label);
    const o = await order_(10, 'T1 order');
    if (!check('T.send', 'an order ' + buyerKey + ' -> ' + sellerKey + ' is accepted', o.sent.ok && o.sent.body.chit_id, answer(o.sent))) return;
    const id = o.sent.body.chit_id;
    state.chits['order' + way] = { chit: id, qty: 10, price: flow.priceOf(o.item), currency: o.cat.currency, buyer: buyerKey, seller: sellerKey };
    save();
    check('T.arrive', 'it is on the seller\'s installation', await arrives(seller, chitPath(id), 'T1 order'), 'not there');
    const mine = (await buyer.get(chitPath(id))).body;
    note('T.money', 'money on the buyer copy of a cross-border order (RAIL-106: no tax by the buyer)', (mine.summary_json || (mine.chit || {}).summary_json || mine.header || {}));

    const say = 'T2 buyer says ₹ é ' + state.run;
    await buyer.post(chitPath(id, '/messages'), { message_text: say, thread_type: 'external' });
    check('T.msg.ab', 'a message with non-ASCII text arrives exactly, buyer -> seller', await arrives(seller, chitPath(id, '/messages'), say), 'not there');
    const back = 'T3 seller replies ' + state.run;
    await seller.post(chitPath(id, '/messages'), { message_text: back, thread_type: 'external' });
    check('T.msg.ba', 'a reply arrives, seller -> buyer', await arrives(buyer, chitPath(id, '/messages'), back), 'not there');
    const hidden = 'INTERNAL-' + way + '-' + state.run; /* one marker per direction: a shared one reads the other run's note as a leak */
    state.markers[way === 'A' ? 'internal' : 'internal' + way] = hidden;
    await buyer.post(chitPath(id, '/messages'), { message_text: hidden, thread_type: 'internal' });
    await buyer.post(chitPath(id, '/messages'), { message_text: 'T4 after note ' + state.run, thread_type: 'external' });
    await arrives(seller, chitPath(id, '/messages'), 'T4 after note ' + state.run);
    check('T.internal', 'an internal note never reaches the other side', !(await text(seller, chitPath(id, '/messages'))).includes(hidden), 'seller reads it');

    const bytes = Buffer.from('terms ' + state.run + ' ₹\n', 'utf8');
    const up = await buyer.post('/api/attachments', { chit_id: id, name: 'terms-' + state.run + '.txt', mime: 'text/plain', data_base64: bytes.toString('base64') });
    check('T.file', 'a file crosses (by reference) and is listed on the other side', up.ok && (await arrives(seller, chitPath(id), 'terms-' + state.run)), answer(up));
    const held = (await seller.get(chitPath(id))).body;
    const theirs = [].concat(held.attachments || (held.chit || {}).attachments || []).find((x) => String(x.name).includes(state.run));
    const fetched = theirs ? await seller.get('/api/attachments/' + (theirs.id || theirs.attachment_id)) : null;
    check('T.file.bytes', 'the file on the other side is byte-identical (sha256)', !!fetched && sha256(fetched.raw) === sha256(bytes), theirs ? { http: fetched.status } : 'not listed');
    state.chits['order' + way].fileSha = sha256(bytes);

    const d = await buyer.post(chitPath(id, '/disputes'), { category: 'docs', reason: tag('T5 dispute'), target_entity_id: o.stub.supplier_entity_id });
    if (check('T.disp.raise', 'a dispute raised by the buyer is on the seller side with the same id', d.ok && (await arrives(seller, chitPath(id, '/disputes'), d.body.dispute_id)), answer(d))) {
      const dm = 'T6 dispute message ' + state.run;
      await seller.post(chitPath(id, '/messages'), { message_text: dm, thread_type: 'external', is_dispute: true, dispute_id: d.body.dispute_id });
      check('T.disp.msg', 'the seller\'s dispute message reaches the raiser', await arrives(buyer, chitPath(id, '/messages'), dm), 'not there');
      const done = await buyer.put(chitPath(id, '/disputes/' + d.body.dispute_id + '/resolve'), { resolution_note: tag('T7 settled') });
      check('T.disp.res', 'the resolution and its note reach the seller', done.ok && (await arrives(seller, chitPath(id, '/disputes'), 'T7 settled')), answer(done));
    }

    const quote = await seller.post(chitPath(id, '/proposals'), { lines: [{ line_index: 0, price: 12, quantity: 10 }], note: tag('T8 quote') });
    if (check('T.quote', 'the seller prices 10 x 12: net 120 (hand figure) and it reaches the buyer', quote.ok && Number((quote.body.money || {}).net) === 120 && (await arrives(buyer, chitPath(id, '/proposals'), quote.body.proposal_id)), answer(quote))) {
      const counter = await buyer.post(chitPath(id, '/proposals/' + quote.body.proposal_id + '/counter'), { lines: [{ line_index: 0, quantity: 12, requested_price: o.cat.currency + ' 11.50' }], note: tag('T9 counter') });
      check('T.counter', 'the counter is a request with no money, and reaches the seller', counter.ok && !counter.body.money && (await arrives(seller, chitPath(id, '/proposals'), counter.body.proposal_id)), answer(counter));
      const late = await buyer.post(chitPath(id, '/proposals/' + quote.body.proposal_id + '/accept'), { note: tag('late') });
      check('T.closed', 'accepting a replaced round is refused PROPOSAL_CLOSED', late.body.code === 'PROPOSAL_CLOSED', answer(late));
      const again = await seller.post(chitPath(id, '/proposals'), { lines: [{ line_index: 0, price: 11.5, quantity: 12 }], note: tag('T10 requote') });
      check('T.requote', '12 x 11.50 = 138 (hand figure), reaches the buyer', again.ok && Number((again.body.money || {}).net) === 138 && (await arrives(buyer, chitPath(id, '/proposals'), again.body.proposal_id)), answer(again));
      await sleep(3000);
      const yes = await buyer.post(chitPath(id, '/proposals/' + again.body.proposal_id + '/accept'), { note: tag('T11 accept') });
      check('T.accept', 'the buyer accepts the round', yes.ok, answer(yes));
      state.chits['order' + way].proposal = again.body.proposal_id;
      state.chits['order' + way].total = 138;
    }

    const acc = await seller.put(chitPath(id, '/status'), { status: 'accepted', note: tag('T12 accept status') });
    check('T.status', 'the seller\'s status crosses to the buyer', acc.ok && (await arrives(buyer, chitPath(id), 'T12 accept status')), answer(acc));
    const line = { line_id: lineIdOf((await seller.get(chitPath(id))).body) };
    const part = await seller.post(chitPath(id, '/deliver-lines'), { rows: [{ line_id: line.line_id, quantity: 4 }] });
    check('F3.rec', 'the seller records 4 delivered', part.ok, answer(part));
    state.chits['order' + way].delivered = 4;
    save();

    const o2 = await order_(2, 'T13 withdraw');
    const w = o2.sent.body.chit_id;
    await arrives(seller, chitPath(w), 'T13 withdraw');
    const v = await buyer.put(chitPath(w, '/void'), { reason: tag('T13 withdrawn') });
    check('T.withdraw', 'a withdraw asks the seller to cancel; its reason reaches them', v.ok && (await arrives(seller, chitPath(w), 'T13 withdrawn')), answer(v));
    await sleep(15000); /* the cancel flag is its own event, behind the message (RAIL-251) */
    const c = await seller.put(chitPath(w, '/status'), { status: 'cancelled', note: tag('T14 agreed') });
    check('T.cancel', 'the seller\'s agreement to cancel reaches the buyer', c.ok && (await arrives(buyer, chitPath(w), 'T14 agreed')), answer(c));
    state.chits['withdrawn' + way] = { chit: w };

    const r = await order_(1, 'T15 reject');
    const rid = r.sent.body.chit_id;
    await arrives(seller, chitPath(rid), 'T15 reject');
    const no = await seller.put(chitPath(rid, '/status'), { status: 'rejected', note: tag('T15 rejected') });
    check('T.reject', 'a rejection reaches the buyer', no.ok && (await arrives(buyer, chitPath(rid), 'T15 rejected')), answer(no));
    state.chits['rejected' + way] = { chit: rid };

    save();
    if (way !== 'A') return;
    const chain = await order('customer', 'sydney', 2, 'T17 chain');
    check('C.chain', 'the third installation buys from the trader', chain.sent.ok && (await arrives(seller, chitPath(chain.sent.body.chit_id), 'T17 chain')), answer(chain.sent));
    state.chits.chain = { chit: chain.sent.body.chit_id };

    const b = flow.generalBody({ runId: state.run, subject: tag }, (await connect(buyerKey, sellerKey)).stub, topo.shops[sellerKey], 'D1 double press');
    const key = { 'Idempotency-Key': crypto.randomUUID() };
    const both = await Promise.all([buyer.call('POST', '/api/chits/send', b, key), buyer.call('POST', '/api/chits/send', b, key)]);
    note('D.double', 'the same send twice at once', both.map((x) => ({ http: x.status, id: x.body.chit_id, code: x.body.code })));
    state.chits.double = { subject: b.subject };
    save();
  },

  /** different kinds of business, two countries, hand figures (quantity x the seller's list price, in the seller's currency) */
  async trade([set = 'in']) {
    const cases = set === 'grund' ? [
      ['G1', 'customer', 'sydney', 3, 55.5, 'AUD'],
      ['G2', 'au-workshop', 'grund-trader', 4, 84, 'AED'],
      ['G3', 'grund-trader', 'au-service', 2.5, 400, 'AUD'],
      ['G4', 'au-service', 'grund-trader', 12, 252, 'AED'],
      ['G5', 'customer', 'au-workshop', 7, 665, 'AUD']
    ] : [
      ['K1', 'in-cafe', 'sydney', 3, 55.5, 'AUD'],
      ['K2', 'au-workshop', 'in-workshop', 4, 3381, 'INR'],
      ['K3', 'in-workshop', 'au-service', 2.5, 400, 'AUD'],
      ['K4', 'au-service', 'in-cafe', 12, 3750, 'INR'],
      ['K5', 'au-workshop', 'chennai', 7, 15050, 'INR']
    ];
    for (const [id, buyerKey, sellerKey, qty, net, currency] of cases) {
      try {
        const o = await order(buyerKey, sellerKey, qty, id + ' trade');
        if (!check(id, buyerKey + ' orders ' + qty + ' from ' + sellerKey + ': net ' + currency + ' ' + net + ', accepted', o.sent.ok && o.sent.body.chit_id, answer(o.sent))) continue;
        const chit = o.sent.body.chit_id;
        state.chits[id] = { chit, net, currency, buyer: buyerKey, seller: sellerKey };
        save();
        check(id + '.arrive', 'it is on the seller\'s installation', await arrives(await shop(sellerKey), chitPath(chit), id + ' trade'), 'not there');
      } catch (e) {
        check(id, 'the trade can be made through the app', false, e.message);
      }
    }
  },

  /** F1: a file whose name is two spaces is refused at the sender's own door, so it never queues; an ordinary message after it arrives. The badly shaped event itself is a trust case (badly-shaped) */
  async hold([buyerKey = 'customer', sellerKey = 'sydney']) {
    const seller = await shop(sellerKey);
    const buyer = await shop(buyerKey);
    const o = await order(buyerKey, sellerKey, 1, 'F1 blank name');
    const id = o.sent.body.chit_id;
    await arrives(seller, chitPath(id), 'F1 blank name');
    const up = await buyer.post('/api/attachments', { chit_id: id, name: '  ', mime: 'text/plain', data_base64: Buffer.from('F1 ' + state.run).toString('base64') });
    check('F1.door', 'the sender\'s own door refuses a name of blanks', up.status === 400, { http: up.status, code: up.body.code });
    await sleep(5000);
    const after = 'F1AFTER-' + Date.now().toString(36);
    const said = await buyer.post(chitPath(id, '/messages'), { message_text: after, thread_type: 'external' });
    note('F1.said', 'what the sender\'s door answers on the later message', { http: said.status, ctp: said.body.ctp });
    check('F1.after', 'an ordinary message sent after it arrives', await arrives(seller, chitPath(id, '/messages'), after, 200000), 'not there after 200 s');
    const read = (await buyer.get(chitPath(id))).body;
    note('F1.mark', 'what the sender is told', read.ctp_unconfirmed || 'nothing');
    state.chits.hold = { chit: id, buyer: buyerKey, seller: sellerKey };
    state.markers.f1after = after;
    save();
  },

  async privacy([buyerKey = 'chennai', sellerKey = 'sydney']) {
    const seller = await shop(sellerKey);
    const buyer = await shop(buyerKey);
    const n2 = Date.now().toString(36).slice(-5);
    const note_ = 'PRIVNOTE-' + n2;
    const cost = '7' + (crypto.randomBytes(3).readUIntBE(0, 3) % 90000 + 10000) + '.77';
    const name = 'Cost check item ' + n2;
    const added = await seller.call('POST', '/api/products', { item_data: { name, unit: 'piece', price: 99, currency: 'AUD', gst_rate: 0, unit_cost: Number(cost), supplier_note: note_, shelf_remark: 'REMARK-' + n2 } }, { 'Idempotency-Key': crypto.randomUUID() });
    if (!check('P.seed', 'the seller keeps an item with a cost and a private note', added.ok, answer(added))) return;
    state.markers.cost = cost;
    state.markers.note = note_;
    check('P.control', 'the seller\'s own product list shows the cost (the marker is really stored)', (await text(seller, '/api/products?limit=100')).includes(cost), 'cost not stored: the privacy test would prove nothing');
    const { stub } = await connect(buyerKey, sellerKey);
    const cat = await flow.catalogue(buyer, stub.supplier_entity_id);
    const item = flow.pickItem(cat.items, name);
    check('P.wire.1', 'the buyer can read the item over CTP', !!item, short(cat.body));
    const wire = JSON.stringify(cat.body);
    check('P.wire.cost', 'the catalogue answer carries no cost', !wire.includes(cost), 'cost present');
    check('P.wire.note', 'the catalogue answer carries no private note', !wire.includes(note_), 'note present');
    note('P.wire.other', 'a key on no private list travels in the public catalogue (the strip is a list of names)', wire.includes('REMARK-' + n2));
    if (!item) return save();
    const sent = await buyer.send(flow.orderBody({ runId: state.run, subject: tag }, stub, topo.shops[sellerKey], item, 2, { currency: cat.currency, subject: 'P2 order', ref: 'P2-' + n2 }));
    check('P.order', 'the order for it is sent', sent.ok, answer(sent));
    const id = sent.body.chit_id;
    await arrives(seller, chitPath(id), 'P2 order');
    state.markers.sellerInternal = 'SELLERINTERNAL-' + state.run;
    state.markers.sellerMark = 'SELLERMARK-' + state.run;
    await seller.post(chitPath(id, '/messages'), { message_text: state.markers.sellerInternal, thread_type: 'internal' });
    await seller.post(chitPath(id, '/messages'), { message_text: state.markers.sellerMark, thread_type: 'external' });
    check('P.seen', 'positive control: the external message does reach the buyer', await arrives(buyer, chitPath(id, '/messages'), state.markers.sellerMark), 'not there');
    const screen = (await text(buyer, chitPath(id))) + (await text(buyer, chitPath(id, '/messages')));
    for (const [k, m] of [['cost', cost], ['note', note_], ['internal', state.markers.sellerInternal]]) check('P.api.' + k, 'the buyer\'s screen data carries no seller ' + k, !screen.includes(m), 'present');
    state.chits['privacy'] = { chit: id, buyer: buyerKey, seller: sellerKey };
    save();
  },

  /** the same send twice at once with one Idempotency-Key */
  async double([buyerKey = 'chennai', sellerKey = 'sydney']) {
    const seller = await shop(sellerKey);
    const buyer = await shop(buyerKey);
    const b = flow.generalBody({ runId: state.run, subject: tag }, (await connect(buyerKey, sellerKey)).stub, topo.shops[sellerKey], 'D1 double press');
    const key = { 'Idempotency-Key': crypto.randomUUID() };
    const both = await Promise.all([buyer.call('POST', '/api/chits/send', b, key), buyer.call('POST', '/api/chits/send', b, key)]);
    note('D.double.said', 'what each press was answered', both.map((x) => ({ http: x.status, id: x.body.chit_id, code: x.body.code })));
    await sleep(10000);
    const count = async (who) => ((await text(who, '/api/chits/' + (who === buyer ? 'sent' : 'inbox') + '?limit=50')).split('D1 double press').length - 1);
    const n = { buyer: new Set(both.map((x) => x.body.chit_id).filter(Boolean)).size, seller_mentions: await count(seller) };
    check('D.double', 'the same send pressed twice makes one chit', n.buyer === 1, n);
    state.chits['double'] = { chit: both.map((x) => x.body.chit_id).find(Boolean), subject: b.subject };
    save();
  },

  /** one message from a shop on a chit an earlier phase made: `say <shop> <chitKey> <marker>` */
  async say([who, key, marker]) {
    const a = await shop(who);
    const r = await a.post(chitPath(state.chits[key].chit, '/messages'), { message_text: marker, thread_type: 'external' });
    note('SAY', who + ' writes on ' + key, { http: r.status, ctp: r.body.ctp || null });
  },

  /** is it on this shop's installation now: `seen <shop> <chitKey> <marker>` */
  async seen([who, key, marker]) {
    const a = await shop(who);
    const there = (await text(a, chitPath(state.chits[key].chit, '/messages'))).includes(marker);
    note('SEEN', marker + ' on ' + who + '\'s installation', there);
  },

  /** part delivery, a second part that completes it, and a full delivery in one go: what each side holds */
  async deliveries([buyerKey = 'sydney', sellerKey = 'grund-trader']) {
    const seller = await shop(sellerKey);
    const buyer = await shop(buyerKey);
    const look = async (who, id) => {
      const b = (await who.get(chitPath(id))).body;
      return { delivery: b.delivery_summary || null, lines: b.line_delivery ? Object.values(b.line_delivery) : null, status: b.detail && b.detail.current_status, mark: b.ctp_unconfirmed || null, order_billed: b.order_billed, books_wait: b.books_wait || null };
    };
    for (const [name, label, parts] of [['part', 'F3 two parts', [4, 6]], ['full', 'F3 full', [10]]]) {
      const o = await order(buyerKey, sellerKey, 10, label);
      const id = o.sent.body.chit_id;
      await arrives(seller, chitPath(id), label);
      await seller.put(chitPath(id, '/status'), { status: 'accepted', note: tag(label) });
      await sleep(3000);
      const line_id = lineIdOf((await seller.get(chitPath(id))).body);
      let done = 0;
      for (const qty of parts) {
        const r = await seller.post(chitPath(id, '/deliver-lines'), { rows: [{ line_id, quantity: qty }] });
        done += qty;
        await sleep(100000);
        const theirs = await look(buyer, id);
        const ours = await look(seller, id);
        note('F3.' + name + '.' + done + '.seller', 'the seller\'s read after recording ' + done + ' of 10', { http: r.status, ...ours });
        check('F3.' + name + '.' + done, 'the buyer\'s installation shows ' + done + ' of 10 delivered', !!theirs.lines && JSON.stringify(theirs.lines) === JSON.stringify(ours.lines), theirs);
      }
      state.chits['deliv_' + name] = { chit: id, buyer: buyerKey, seller: sellerKey, delivered: done };
      save();
    }
  },

};

const CTX = { fs, path, crypto, OUT, state, save, check, record, jot, note, answer, short, topo, shop, existing, secretFor, text, chitPath, arrives, lineIdOf, tag, connect, order, sleep, waitFor, sha256, topology, client, provision, secretLib, flow };
for (const part of ['trust', 'doors', 'two', 'database']) Object.assign(PHASES, require('./lib/phases-' + part + '.cjs')(CTX));

async function main() {
  const [name, ...args] = process.argv.slice(2);
  if (!PHASES[name]) throw new Error('phases: ' + Object.keys(PHASES).join(' '));
  phase = name;
  fs.mkdirSync(OUT, { recursive: true });
  if (!['sql', 'verify'].includes(name)) codes = JSON.parse(fs.readFileSync(0, 'utf8'));
  await PHASES[name](args);
  save();
  const fails = rows.filter((r) => r.verdict === 'FAIL').length;
  console.log(phase + ': ' + rows.filter((r) => r.verdict === 'PASS').length + ' pass, ' + fails + ' fail, ' + rows.filter((r) => r.verdict === 'NOTE').length + ' notes');
}

main().catch((e) => {
  console.error(phase + ' stopped: ' + e.message);
  process.exit(2);
});
