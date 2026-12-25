'use strict';
/**
 * tests/crossing/lib/phases-two.cjs — phases of proof.cjs: two receivers with one down, and the name search.
 * proof.cjs passes its own helpers in; nothing here keeps state of its own.
 */
module.exports = ({ crypto, state, save, check, note, answer, topo, shop, text, tag, connect, sleep, order, chitPath, arrives }) => ({
  /** a change refused for good with one behind it, made by two ordinary calls at once: the seller prices again while the buyer accepts the round before */
  async crossed([buyerKey = 'chennai', sellerKey = 'sydney', tries = '20']) {
    const seller = await shop(sellerKey);
    const buyer = await shop(buyerKey);
    let hit = 0;
    for (let n = 1; n <= Number(tries) && !hit; n++) {
      const mark = 'CROSS' + n + '-' + Date.now().toString(36);
      const made = await order(buyerKey, sellerKey, 10, mark);
      const id = made.sent.body.chit_id;
      await arrives(seller, chitPath(id), mark);
      const price = (value, label) => seller.post(chitPath(id, '/proposals'), { lines: [{ line_index: 0, price: value, quantity: 10 }], note: tag(mark + ' ' + label) });
      const first = await price(12, 'first');
      await arrives(buyer, chitPath(id, '/proposals'), mark + ' first');
      const [again, yes] = await Promise.all([price(11, 'again'), buyer.post(chitPath(id, '/proposals/' + first.body.proposal_id + '/accept'), { note: tag(mark + ' yes') })]);
      const behind = mark + ' behind';
      await buyer.post(chitPath(id, '/messages'), { message_text: behind, thread_type: 'external' });
      const got = await arrives(seller, chitPath(id, '/messages'), behind, 200000);
      await sleep(10000);
      const read = (await buyer.get(chitPath(id))).body;
      const told = read.ctp_unconfirmed || (read.chit || {}).ctp_unconfirmed || null;
      const rounds = async (who) => JSON.stringify((await who.get(chitPath(id, '/proposals'))).body).slice(0, 900);
      note('Q.try' + n, 'both calls and what each side holds', { again: answer(again), yes: answer(yes), ctp: yes.body.ctp, told, buyer: await rounds(buyer), seller: await rounds(seller) });
      check('Q.behind.' + n, 'a message sent right behind arrives', got, 'not there after 200 s');
      if (yes.ok && again.ok && told && told.failed) {
        hit = n;
        check('Q.told', 'the acceptance that could not be applied is told to the buyer as failed', true, told);
        state.chits.crossed = { chit: id, buyer: buyerKey, seller: sellerKey };
        save();
      }
    }
    note('Q.hit', hit ? 'hit on try ' + hit + ' of ' + tries : 'not hit in ' + tries + ', so the case did not run', hit);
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
