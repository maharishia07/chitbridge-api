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

  /** F1: a file the sender's own door takes (its name is two spaces) and the far door refuses as badly shaped, then an ordinary message behind it */
  async hold([buyerKey = 'customer', sellerKey = 'sydney']) {
    const seller = await shop(sellerKey);
    const buyer = await shop(buyerKey);
    const o = await order(buyerKey, sellerKey, 1, 'F1 blank name');
    const id = o.sent.body.chit_id;
    await arrives(seller, chitPath(id), 'F1 blank name');
    const up = await buyer.post('/api/attachments', { chit_id: id, name: '  ', mime: 'text/plain', data_base64: Buffer.from('F1 ' + state.run).toString('base64') });
    if (!check('F1.upload', 'the sender\'s own door takes the file', up.ok, { http: up.status, code: up.body.code, ctp: up.body.ctp })) return;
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

  /** prints the job for lib/trust-inside.cjs, run inside sit-in's api container (the sender) against sit-au's door */
  async 'trust-job'([buyerKey = 'chennai', sellerKey = 'sydney', other = 'customer']) {
    await shop(buyerKey);
    const c = await shop(other);
    const s = state.shops;
    const made = await order(buyerKey, sellerKey, 1, 'D2 trust');
    const id = made.sent.body.chit_id;
    await arrives(await shop(sellerKey), chitPath(id), 'D2 trust');
    const cases = [
      { name: 'honest', stored: 1, status: 200 },
      { name: 'sent-twice', twice: 'again', stored: 1, status: 200 },
      { name: 'two-at-once', twice: 'at-once', stored: 1, status: 200 },
      { name: 'older-after-newer', seq: 'older', stored: 1, status: 200 },
      { name: 'unsigned', alter: 'unsigned', stored: 0, refused: true },
      { name: 'body-altered', alter: 'body', stored: 0, refused: true, code: 'CTP_ENVELOPE_REFUSED' },
      { name: 'seal-altered', alter: 'seal', stored: 0, refused: true, code: 'CTP_ENVELOPE_REFUSED' },
      { name: 'wrong-key', signer: 'stranger', stored: 0, refused: true },
      { name: 'unknown-installation', from: { installation_key: 'sit-nobody' }, stored: 0, refused: true },
      { name: 'claims-another-installation', from: { installation_key: s[other].box }, stored: 0, refused: true },
      { name: 'claims-another-shop', from: { bridge_id: c.bridge_id }, stored: 0, refused: true },
      { name: 'wrong-recipient', to: c.bridge_id, stored: 0, refused: true },
      { name: 'other-major-version', version: '2', stored: 0, refused: true, code: 'CTP_VERSION_UNSUPPORTED' },
      { name: 'dated-2020', alter: 'old', stored: 1, status: 200 },
      { name: 'body-changed-then-resealed', alter: 'resealed', stored: 1, status: 200 },
      { name: 'stale-status', move: 'rejected', stale_seq: 1, stored: 0, stale: true }
    ];
    const job = { tag: tag('D2'), chit_id: id, from_entity_id: s[buyerKey].entity_id, to_bridge: s[sellerKey].bridge_id, door: topo.base(s[sellerKey].box) + '/api/ctp/deliver', seq_from: 100, cases };
    state.chits.trust = { chit: id, cases, seller: sellerKey };
    save();
    fs.writeFileSync(path.join(OUT, 'trust-job.b64'), Buffer.from(JSON.stringify(job)).toString('base64'));
  },

  /** judge the trust answers (./out/trust-answers.txt, the TRUST line) against the expectations and the receiver's own messages */
  async 'trust-check'() {
    const line = fs.readFileSync(path.join(OUT, 'trust-answers.txt'), 'utf8').split('\n').find((x) => x.startsWith('TRUST '));
    const answers = JSON.parse((line || 'TRUST []').slice(6));
    const seller = await shop(state.chits.trust.seller);
    await sleep(3000);
    const body = (await seller.get(chitPath(state.chits.trust.chit, '/messages'))).body;
    /* every object of the answer that carries a message_text, wherever the answer keeps its list */
    const msgs = [];
    const walk = (x) => {
      if (x && typeof x === 'object') {
        if (x.message_text) msgs.push(x);
        else Object.values(x).forEach(walk);
      }
    };
    walk(body);
    for (const c of state.chits.trust.cases) {
      const got = answers.find((x) => x.name === c.name);
      if (!got) {
        check('D2.' + c.name, 'the case ran', false, 'no answer');
        continue;
      }
      const said = got.posts.map((p) => p.status + (p.code ? ' ' + p.code : '') + (p.duplicate ? ' repeat' : '') + ' ' + p.why).join(' / ');
      if (c.stale) {
        check('F4.stale', 'a change the far side ignores is not answered as accepted', got.posts.every((p) => !p.accepted), said + ' applied=' + got.posts.map((p) => p.applied).join(','));
        continue;
      }
      const right = c.refused ? got.posts.every((p) => !p.accepted && p.status >= 400 && p.status < 500 && (!c.code || p.code === c.code)) : got.posts.every((p) => p.status === c.status && p.accepted);
      check('D2.' + c.name, c.refused ? 'refused' + (c.code ? ' ' + c.code : '') : 'accepted', right, said);
      const stored = msgs.filter((m) => String(m.message_text).startsWith(got.text)).length;
      check('D2.' + c.name + '.rows', c.stored + ' message(s) on the receiver', stored === c.stored, 'found ' + stored + ' of ' + msgs.length);
    }
  },

  /** F5, with everything up: one sender adds two receivers on two other installations */
  async 'two-ready'([senderKey = 'sydney', firstKey = 'root-shop', secondKey = 'grund-trader']) {
    for (const [n, key] of [['first', firstKey], ['second', secondKey]]) {
      try {
        const got = await connect(senderKey, key);
        check('F5.ready.' + n, senderKey + ' adds ' + key, !!got.stub, answer(got.add));
      } catch (e) {
        check('F5.ready.' + n, senderKey + ' adds ' + key, false, e.message);
      }
    }
  },

  /** finding 5: the caller has STOPPED the second receiver's api; one chit to both */
  async 'two-down'([senderKey = 'sydney', firstKey = 'root-shop', secondKey = 'grund-trader']) {
    const buyer = await shop(senderKey);
    const list = (await buyer.get('/api/relationships/suppliers?limit=100')).body;
    const find = (key) => (list.suppliers || list.rows || list.items || []).find((r) => r.bridge_id === (state.shops[key] || {}).bridge_id);
    const one = find(firstKey);
    const two = find(secondKey);
    if (!check('F5.setup', 'both receivers are in the supplier list (added while both were up)', one && two, { one: !!one, two: !!two })) return;
    const to = (stub, key) => ({ name: stub.display_name, display_name: stub.display_name, entity_id: stub.supplier_entity_id, bridge_id: state.shops[key].bridge_id, kind: 'to', role: 'to', self: false });
    const mark = 'F5X' + Date.now().toString(36);
    const subject = tag('two receivers ' + mark);
    const body = { recipients: [to(one, firstKey), to(two, secondKey)], purpose: 'general', subject, manual_subject: subject, client_ref: 'f5-' + mark, business_json: { note: mark } };
    const press = { 'Idempotency-Key': crypto.randomUUID() };
    const sent = await buyer.call('POST', '/api/chits/send', body, press);
    check('F5.refused', 'the send is refused while the second is down', !sent.ok, answer(sent));
    note('F5.said', 'what the sender is told', sent.body);
    check('F5.sender', 'the sender holds no such chit', !(await text(buyer, '/api/chits/sent?limit=20')).includes(mark), 'listed at the sender');
    const first = await shop(firstKey);
    await sleep(8000);
    check('F5.first', '"Nothing was written": the first receiver holds no copy either', !(await text(first, '/api/chits/inbox?limit=20')).includes(mark), 'the first receiver HAS the chit its sender does not have');
    /* the ids the first receiver holds under this subject, from its own inbox answer */
    const held = async () => {
      const ids = new Set();
      const walk = (x) => {
        if (!x || typeof x !== 'object') return;
        if (x.chit_id && JSON.stringify(x).includes(mark)) ids.add(x.chit_id);
        Object.values(x).forEach(walk);
      };
      walk((await first.get('/api/chits/inbox?limit=50')).body);
      return [...ids];
    };
    note('F5.held.1', 'what the first receiver holds after one press', await held());
    const again = await buyer.call('POST', '/api/chits/send', body, press);
    await sleep(8000);
    note('F5.again', 'the same press repeated (same Idempotency-Key, same body)', { said: answer(again), holds: await held() });
    const fresh = await buyer.call('POST', '/api/chits/send', body, { 'Idempotency-Key': crypto.randomUUID() });
    await sleep(8000);
    note('F5.fresh', 'send pressed anew (new Idempotency-Key, same body and client_ref)', { said: answer(fresh), holds: await held() });
    check('F5.repeat', 'after sending again the first receiver holds one chit at most', (await held()).length <= 1, await held());
    state.markers.f5 = mark;
    save();
  },

  async names([asker = 'customer', first = 'twinA', second = 'twinB']) {
    const a = await shop(asker);
    const one = await shop(first);
    const two = await shop(second);
    const find = async (q) => (await a.get('/api/entities/search?q=' + encodeURIComponent(q) + '&where=all')).body;
    const byName = await find(topo.shops[first].name);
    const hits = byName.results || [];
    check('N.same-name', 'two businesses with one name on two installations are both listed, told apart', hits.some((r) => r.bridge_id === one.bridge_id) && hits.some((r) => r.bridge_id === two.bridge_id), byName);
    note('N.same-name.rows', 'what the list shows for them', hits);
    for (const [id, who] of [[topo.shops[first].installation, one], [topo.shops[second].installation, two]]) {
      const got = await find(who.bridge_id);
      check('N.by-id.' + id, 'search by bridge id finds a business on another installation (NET-41)', (got.results || []).some((r) => r.bridge_id === who.bridge_id), got);
    }
  },

  /** one SELECT, the same on every installation: every row of this run's chits, and where the private markers occur */
  async sql() {
    const ids = [...new Set(Object.values(state.chits).map((c) => c.chit).filter(Boolean))];
    const list = ids.map((id) => "'" + String(id).replace(/[^0-9a-f-]/gi, '') + "'").join(',');
    const tables = ['chit_header', 'chit_detail', 'chit_status', 'chit_messages', 'chit_disputes', 'chit_proposal', 'ctp_event_out', 'chit_line_delivery', 'cb_attachment'];
    const part = (t) => "'" + t + "', (SELECT coalesce(json_agg(to_jsonb(r)), '[]'::json) FROM " + t + ' r WHERE r.chit_id IN (' + list + '))';
    const lit = (m) => "'%" + String(m).replace(/'/g, "''") + "%'";
    const scan = Object.entries(state.markers).map(([k, m]) => "'" + k + "', json_build_object(" + ['chit_header', 'chit_messages', 'chit_proposal', 'chit_line_delivery', 'catalogue_items', 'identities', 'ctp_event_out'].map((t) => "'" + t + "', (SELECT count(*) FROM " + t + ' r WHERE to_jsonb(r)::text LIKE ' + lit(m) + ')').join(', ') + ')');
    const subjects = Object.values(state.chits).map((c) => c.subject).filter(Boolean);
    const bySubject = subjects.map((s, i) => "'s" + i + "', (SELECT count(*) FROM chit_header r WHERE to_jsonb(r)::text LIKE " + lit(s.replace(/[[\]]/g, '_')) + ')');
    fs.writeFileSync(path.join(OUT, 'db.sql'), 'SELECT json_build_object(' + tables.map(part).join(', ') + ", 'markers', json_build_object(" + scan.join(', ') + "), 'subjects', json_build_object(" + bySubject.join(', ') + '));\n');
    console.log('wrote out/db.sql for ' + ids.length + ' chits');
  },

  /** ./out/db-<box>.json from each installation */
  async verify() {
    const boxes = ['sit-in', 'sit-au', 'sit-grund'].filter((b) => fs.existsSync(path.join(OUT, 'db-' + b + '.json')));
    const d = Object.fromEntries(boxes.map((b) => [b, JSON.parse(fs.readFileSync(path.join(OUT, 'db-' + b + '.json'), 'utf8'))]));
    const of = (box, table, chit) => ((d[box] || {})[table] || []).filter((r) => r.chit_id === chit);
    const md = (x) => sha256(JSON.stringify(x === undefined ? null : x));
    /* an unaccepted order holds its money in its lines (chit_detail), not in the header: the hand figure is quantity x price, read on each side */
    for (const [name, c] of Object.entries(state.chits).filter(([, x]) => x.net)) {
      const at = (k) => (topo.shops[k] || {}).installation;
      if (!d[at(c.buyer)] || !d[at(c.seller)]) continue;
      const side = (box) => {
        const row = of(box, 'chit_detail', c.chit)[0] || {};
        const lines = (row.line_items || []).map((l) => ({ quantity: Number(l.quantity), price: Number(l.price) }));
        return { lines, net: Math.round(lines.reduce((n, l) => n + l.quantity * l.price, 0) * 100) / 100, currency: ((of(box, 'chit_header', c.chit)[0] || {}).business_json || {}).currency };
      };
      const A = side(at(c.buyer));
      const B = side(at(c.seller));
      check('DB.' + name, 'net ' + c.currency + ' ' + c.net + ' on both installations, in that currency', A.net === c.net && B.net === c.net && A.currency === c.currency && B.currency === c.currency, { buyer: A, seller: B });
    }
    for (const [name, o] of Object.entries(state.chits).filter(([k]) => /^order/.test(k))) {
      const from = (topo.shops[o.buyer] || {}).installation;
      const to = (topo.shops[o.seller] || {}).installation;
      if (!d[from] || !d[to]) continue;
      const A = of(from, 'chit_header', o.chit);
      const B = of(to, 'chit_header', o.chit);
      check('DB.' + name + '.both', 'the order is in both databases', A.length > 0 && B.length > 0, { [from]: A.length, [to]: B.length });
      const pick = (r) => ({ money: (r.summary_json || {}).money, invoice: (r.business_json || {}).invoice });
      if (A.length && B.length) {
        check('DB.' + name + '.money', 'header money identical on both after the accept', md(pick(A[0]).money) === md(pick(B[0]).money), { buyer: pick(A[0]).money, seller: pick(B[0]).money });
        check('DB.' + name + '.total', 'the header total is the hand figure ' + o.total, Number((pick(B[0]).money || {}).total) === o.total, pick(B[0]).money);
        check('DB.' + name + '.invoice', 'the invoice document is identical on both', md(pick(A[0]).invoice) === md(pick(B[0]).invoice), { buyer: md(pick(A[0]).invoice), seller: md(pick(B[0]).invoice) });
      }
      const rounds = (box) => of(box, 'chit_proposal', o.chit).map((r) => r.round + ':' + r.kind + ':' + r.status).sort();
      check('DB.' + name + '.rounds', 'the round history is identical', md(rounds(from)) === md(rounds(to)) && rounds(to).length > 0, { buyer: rounds(from), seller: rounds(to) });
      const del = (box) => of(box, 'chit_line_delivery', o.chit).reduce((n, r) => n + Number(r.quantity), 0);
      check('F3.' + name, 'the delivered quantity (4) is on the buyer\'s installation too', del(from) === 4, { buyer: del(from), seller: del(to) });
      for (const t of ['chit_status', 'chit_disputes', 'cb_attachment']) note('DB.' + name + '.' + t, 'rows per side', Object.fromEntries(boxes.map((b) => [b, of(b, t, o.chit).map((r) => r.current_status || r.status || r.name)])));
    }
    const o = state.chits.orderA;
    for (const [name, c] of Object.entries(state.chits)) {
      if (!c.chit) continue;
      note('DB.where.' + name, 'header rows per installation', Object.fromEntries(boxes.map((b) => [b, of(b, 'chit_header', c.chit).length])));
      const q = boxes.flatMap((b) => of(b, 'ctp_event_out', c.chit).filter((r) => r.status !== 'accepted').map((r) => ({ box: b, kind: r.kind, status: r.status, attempts: r.attempts, why: r.last_error })));
      if (q.length) note('DB.queue.' + name, 'events not accepted', q);
    }
    if (state.chits.chain && d['sit-in']) check('C.walls', 'the chain\'s second link is not on the first supplier\'s installation', of('sit-in', 'chit_header', state.chits.chain.chit).length === 0, 'rows on sit-in');
    if (o && d['sit-grund']) check('C.walls.2', 'the first link is not on the customer\'s installation', of('sit-grund', 'chit_header', o.chit).length === 0, 'rows on sit-grund');
    const home = { cost: 'sit-au', note: 'sit-au', sellerInternal: 'sit-au', sellerMark: 'sit-au', internal: 'sit-in', internalB: 'sit-au', internalG: 'sit-grund', internalH: 'sit-au' };
    for (const [k, box] of Object.entries(home)) {
      if (!state.markers[k] || !d[box]) continue;
      const count = (b) => Object.values((d[b].markers || {})[k] || {}).reduce((n, v) => n + Number(v), 0);
      const far = boxes.filter((b) => b !== box);
      if (!far.length) continue;
      check('DB.priv.' + k + '.home', 'positive control: the scan finds ' + k + ' at home (' + box + ')', count(box) > 0, d[box].markers[k]);
      const seen = Object.fromEntries(far.map((b) => [b, count(b)]));
      if (k === 'sellerMark') check('DB.priv.seen', 'positive control: the scan finds the external message on a far side', far.some((b) => seen[b] > 0), seen);
      else check('DB.priv.' + k, k + ' is in no row on any other installation', far.every((b) => seen[b] === 0), seen);
    }
    note('DB.subjects', 'rows by subject (double press, F5)', Object.fromEntries(boxes.map((b) => [b, d[b].subjects])));
  }
};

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
