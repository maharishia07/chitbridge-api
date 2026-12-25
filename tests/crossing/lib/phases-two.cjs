'use strict';
/**
 * tests/crossing/lib/phases-two.cjs — phases of proof.cjs: two receivers with one down, and the name search.
 * proof.cjs passes its own helpers in; nothing here keeps state of its own.
 */
module.exports = ({ crypto, state, save, check, note, answer, topo, shop, text, tag, connect, sleep, order, chitPath, arrives }) => ({
  /** rows 37, 39, 71 and 72: two acts that meet. Each is one order and two ordinary calls; the expected state is messages.tsv's, written before the run */
  async meet([buyerKey = 'chennai', sellerKey = 'sydney']) {
    const seller = await shop(sellerKey);
    const buyer = await shop(buyerKey);
    const fresh = async (label) => {
      const mark = label + '-' + Date.now().toString(36);
      const id = (await order(buyerKey, sellerKey, 10, mark)).sent.body.chit_id;
      await arrives(seller, chitPath(id), mark);
      return { id, mark };
    };
    const states = async (who, id) => (JSON.stringify((await who.get(chitPath(id))).body).match(/"current_status":"[a-z_]+"/g) || []).join(' ');
    const both = async (id) => ({ buyer: await states(buyer, id), seller: await states(seller, id) });
    const only = (text_, word) => !!text_ && text_.split(' ').every((one) => one === '"current_status":"' + word + '"');
    const move = (id, status, mark) => seller.put(chitPath(id, '/status'), { status, note: tag(mark + ' ' + status) });
    const withdraw = (id, mark) => buyer.put(chitPath(id, '/void'), { reason: tag(mark + ' withdrawn') });

    const twice = await fresh('row37');
    const quote = await seller.post(chitPath(twice.id, '/proposals'), { lines: [{ line_index: 0, price: 12, quantity: 10 }], note: tag(twice.mark + ' quote') });
    await arrives(buyer, chitPath(twice.id, '/proposals'), twice.mark + ' quote');
    const yes = () => buyer.post(chitPath(twice.id, '/proposals/' + quote.body.proposal_id + '/accept'), { note: tag(twice.mark + ' yes') });
    const one = await yes();
    await sleep(15000);
    const two = await yes();
    await sleep(15000);
    const listed = JSON.stringify((await seller.get(chitPath(twice.id, '/proposals'))).body);
    check('M.row37', 'yes to a quotation twice applies once: the seller holds one accepted round', one.ok && (listed.match(/"status":"accepted"/g) || []).length === 1, { first: answer(one), second: answer(two), seller: listed.slice(0, 600) });

    for (const [row, status, expected] of [['39', 'cancelled', 'cancelled'], ['71', 'rejected', 'rejected'], ['72', 'accepted', 'accepted']]) {
      const made = await fresh('row' + row);
      const [theirs, mine] = await Promise.all([move(made.id, status, made.mark), withdraw(made.id, made.mark)]);
      await sleep(90000);
      const held = await both(made.id);
      const right = only(held.buyer, expected) && only(held.seller, expected); /* only() is false for an empty read: two failed reads never count as the same state */
      check('M.row' + row, 'both copies show ' + expected, right, { seller_call: answer(theirs), buyer_call: answer(mine), held });
    }
    save();
  },

  /**
   * rows 53, 74 and 77: a dispute when the round moved on, a second bill after a dispute, and two suppliers with one bill number. A bill here is a document that carries its
   * number (business_json.invoice.number), sent by the ordinary send; the expected answer of each is messages.tsv's, written before the run.
   */
  async bills([buyerKey = 'chennai', sellerKey = 'grund-trader', otherSellerKey = 'root-shop']) {
    const buyer = await shop(buyerKey);
    const seller = await shop(sellerKey);
    const run = 'BILL-' + Date.now().toString(36);
    const send = async (fromKey, subject, number) => {
      const from = await shop(fromKey);
      const stub = (await connect(fromKey, buyerKey)).stub;
      return from.send({
        recipients: [{ name: stub.display_name, display_name: stub.display_name, entity_id: stub.supplier_entity_id, bridge_id: buyer.bridge_id, kind: 'to', role: 'to', self: false }],
        purpose: 'general', subject: tag(subject), manual_subject: tag(subject), client_ref: subject, business_json: { note: subject, invoice: { number } }
      });
    };
    const disputes = async (who, id) => {
      const body = (await who.get(chitPath(id, '/disputes'))).body;
      return [].concat(body.disputes || body || []);
    };

    const made = await order(buyerKey, sellerKey, 10, run + ' order');
    const id = made.sent.body.chit_id;
    await arrives(seller, chitPath(id), run + ' order');
    const price = (value, label) => seller.post(chitPath(id, '/proposals'), { lines: [{ line_index: 0, price: value, quantity: 10 }], note: tag(run + ' ' + label) });
    await price(12, 'first');
    await arrives(buyer, chitPath(id, '/proposals'), run + ' first');
    const raised = await buyer.post(chitPath(id, '/disputes'), { category: 'docs', reason: tag(run + ' dispute on the first price'), target_entity_id: made.stub.supplier_entity_id });
    await arrives(seller, chitPath(id, '/disputes'), raised.body.dispute_id);
    await price(11, 'again');
    await arrives(buyer, chitPath(id, '/proposals'), run + ' again');
    const named = async (who) => (JSON.stringify(await disputes(who, id)).match(/"(version|round|proposal_round|disputed_version)":[^,}]+/g) || []).sort().join(' ');
    const theirs = { buyer: await named(buyer), seller: await named(seller) };
    check('M.row53', 'the dispute names the version it was raised on, and both sides show the same one', theirs.buyer !== '' && theirs.buyer === theirs.seller, { raised: answer(raised), named: theirs });

    const second = await send(sellerKey, run + ' bill 2', run + '-2');
    const done = await buyer.put(chitPath(id, '/disputes/' + raised.body.dispute_id + '/resolve'), { resolution_note: tag(run + ' corrected bill received') });
    await sleep(60000);
    const state74 = async (who) => ({ dispute: (JSON.stringify(await disputes(who, id)).match(/"status":"[a-z_]+"/g) || []).join(' '), bill2: second.ok ? (await who.get(chitPath(second.body.chit_id))).status : 'not sent' });
    const held = { buyer: await state74(buyer), seller: await state74(seller) };
    const ended = (one) => one.dispute.includes('resolved') && !one.dispute.includes('"status":"open"') && one.bill2 === 200;
    check('M.row74', 'after the second bill the dispute is ended and bill 2 is on both sides', ended(held.buyer) && ended(held.seller), { bill: answer(second), resolve: answer(done), held });

    const number = run + '-SAME';
    const first = await send(sellerKey, run + ' supplier one', number);
    const other = await send(otherSellerKey, run + ' supplier two', number);
    await sleep(45000);
    const got = [first, other].map((x) => (x.ok ? x.body.chit_id : null));
    const at = await Promise.all(got.map(async (chit) => (chit ? (await buyer.get(chitPath(chit))).status : 'not sent')));
    check('M.row77', 'two suppliers with one bill number are two documents at the buyer', !!got[0] && !!got[1] && got[0] !== got[1] && at.every((code) => code === 200), { first: answer(first), other: answer(other), at });
    save();
  },

  /** a change refused for good with one behind it, made by two ordinary calls at once: the seller prices again while the buyer accepts the round before */
  async crossed([buyerKey = 'chennai', sellerKey = 'sydney', tries = '20']) {
    const seller = await shop(sellerKey);
    const buyer = await shop(buyerKey);
    let met = 0;
    /* every round a side holds, with the server's own times */
    const rounds = async (who, id) => {
      const out = [];
      const walk = (x) => {
        if (!x || typeof x !== 'object') return;
        if (x.proposal_id && x.created_at) out.push({ proposal_id: x.proposal_id, round: x.round, status: x.status, created_at: x.created_at, decided_at: x.decided_at || null });
        else Object.values(x).forEach(walk);
      };
      walk((await who.get(chitPath(id, '/proposals'))).body);
      return out;
    };
    for (let n = 1; n <= Number(tries) && !met; n++) {
      const mark = 'CROSS' + n + '-' + Date.now().toString(36);
      const made = await order(buyerKey, sellerKey, 10, mark);
      const id = made.sent.body.chit_id;
      await arrives(seller, chitPath(id), mark);
      const price = (value, label) => seller.post(chitPath(id, '/proposals'), { lines: [{ line_index: 0, price: value, quantity: 10 }], note: tag(mark + ' ' + label) });
      const first = await price(12, 'first');
      await arrives(buyer, chitPath(id, '/proposals'), mark + ' first');
      const clock = {};
      const timed = async (name, call) => {
        clock[name + '_sent'] = new Date().toISOString();
        const got = await call();
        clock[name + '_back'] = new Date().toISOString();
        return got;
      };
      const [again, yes] = await Promise.all([timed('again', () => price(11, 'again')), timed('yes', () => buyer.post(chitPath(id, '/proposals/' + first.body.proposal_id + '/accept'), { note: tag(mark + ' yes') }))]);
      const behind = mark + ' behind';
      await buyer.post(chitPath(id, '/messages'), { message_text: behind, thread_type: 'external' });
      const got = await arrives(seller, chitPath(id, '/messages'), behind, 200000);
      await sleep(10000);
      const read = (await buyer.get(chitPath(id))).body;
      const told = read.ctp_unconfirmed || (read.chit || {}).ctp_unconfirmed || null;
      const held = { buyer: await rounds(buyer, id), seller: await rounds(seller, id) };
      /* a try counts only when the two calls truly overlapped: each side took its own person's act, and on the seller's own clock the acceptance was not already in before the
         second quotation was made (two calls that merely both succeed, one after the other, are not a meeting). An acceptance applied AFTER the new round stays counted: that is the fault looked for. */
      const newRound = held.seller.find((r) => r.proposal_id === (again.body || {}).proposal_id);
      const oldRound = held.seller.find((r) => r.proposal_id === first.body.proposal_id);
      const inBefore = !!(oldRound && newRound && oldRound.status === 'accepted' && oldRound.decided_at && oldRound.decided_at <= newRound.created_at);
      const overlapped = !!(yes.ok && again.ok && newRound && oldRound && !inBefore);
      note('Q.try' + n, overlapped ? 'the two calls overlapped' : 'no overlap: not counted', { calls: clock, again: answer(again), yes: answer(yes), told, held });
      check('Q.behind.' + n, 'a message sent right behind arrives', got, 'not there after 200 s');
      if (overlapped) {
        met++;
        check('Q.told', 'the acceptance that could not be applied is told to the buyer as failed', !!(told && told.failed), told);
        check('Q.old-round', 'neither side shows the replaced round as accepted', ![...held.buyer, ...held.seller].some((r) => r.proposal_id === first.body.proposal_id && r.status === 'accepted'), held);
        state.chits.crossed = { chit: id, buyer: buyerKey, seller: sellerKey };
        save();
      }
    }
    note('Q.met', 'met ' + met + ' of ' + Number(tries) + (met ? '' : ', so the case did not run'), met);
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

  /** the recipient that was asked cancels: does the SENDER's copy on the other installation say it was confirmed? */
  async 'cancel-confirm'([buyerKey = 'sydney', sellerKey = 'root-shop']) {
    const buyer = await shop(buyerKey);
    const seller = await shop(sellerKey);
    const stub = (await connect(buyerKey, sellerKey)).stub;
    const mark = 'CCX' + Date.now().toString(36);
    const subject = tag('cancel confirm ' + mark);
    const sent = await buyer.send({
      recipients: [{ name: stub.display_name, display_name: stub.display_name, entity_id: stub.supplier_entity_id, bridge_id: seller.bridge_id, kind: 'to', role: 'to', self: false }],
      purpose: 'general', subject, manual_subject: subject, client_ref: 'cc-' + mark, business_json: { note: mark }
    });
    if (!check('CC.send', buyerKey + ' sends to ' + sellerKey, sent.ok, answer(sent))) return;
    const id = sent.body.chit_id;
    await sleep(15000);
    const v = await buyer.put('/api/chits/' + id + '/void', { reason: tag('CC withdrawn ' + mark) });
    check('CC.withdraw', 'the sender asks to cancel', v.ok, answer(v));
    await sleep(20000);
    const c = await seller.put('/api/chits/' + id + '/status', { status: 'cancelled', note: tag('CC agreed ' + mark) });
    check('CC.agree', 'the recipient cancels its own copy', c.ok, answer(c));
    await sleep(75000);
    const at = async (who) => {
      const body = JSON.stringify((await who.get('/api/chits/' + id)).body);
      return {
        confirmed_at: (body.match(/"cancel_confirmed_at":("[^"]*"|null)/) || [])[1] || 'not sent',
        requested_at: (body.match(/"cancel_requested_at":("[^"]*"|null)/) || [])[1] || 'not sent',
        says_confirmed: body.includes('[cancel confirmed]')
      };
    };
    const mine = await at(buyer);
    note('CC.sender', 'what the sender holds after the agreement', mine);
    note('CC.recipient', 'what the recipient holds', await at(seller));
    /* the single-chit answer carries no cancel_confirmed_at; the posted message is the sign here, the column is read in the database */
    check('CC.confirmed', 'the sender is told the recipient cancelled its copy', mine.says_confirmed, mine);
    state.chits['cc-' + mark] = { chit: id };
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
});
