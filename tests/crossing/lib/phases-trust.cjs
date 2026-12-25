'use strict';
/**
 * tests/crossing/lib/phases-trust.cjs — phases of proof.cjs: forged, altered and repeated envelopes (trust-job, trust-check).
 * proof.cjs passes its own helpers in; nothing here keeps state of its own.
 */
/** what a case expects of its answers, written with the case before any run → [in words, met?] */
function verdict(c, posts) {
  if (c.answers) return ['answers ' + c.answers.join(' then '), c.answers.every((word, i) => posts[i] && posts[i].answer === word)];
  if (c.sameWords) return ['the same words for both, and found nothing', posts.length === 2 && posts[0].found === false && posts[1].found === false && posts[0].why === posts[1].why];
  if (c.lastRefused) return ['the second sending refused ' + c.code, posts.length === 2 && !posts[1].accepted && posts[1].code === c.code];
  if (!c.refused) return ['accepted', posts.every((p) => p.status === c.status && p.accepted)];
  const statusRight = (p) => (c.status ? p.status === c.status : p.status >= 400 && p.status < 500);
  return ['refused' + (c.code ? ' ' + c.code : ''), posts.every((p) => !p.accepted && statusRight(p) && (!c.code || p.code === c.code))];
}

module.exports = ({ fs, path, OUT, state, save, check, answer, topo, shop, chitPath, arrives, tag, order, sleep }) => ({
  /** prints the job for lib/trust-inside.cjs, run inside sit-in's api container (the sender) against sit-au's door */
  async 'trust-job'([buyerKey = 'chennai', sellerKey = 'sydney', other = 'customer', receiver = 'same']) {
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
      { name: 'version-1', alter: 'old', stored: 1, status: 200 },
      { name: 'body-changed-then-resealed', alter: 'resealed', stored: 1, status: 200 },
      { name: 'stale-status', move: 'rejected', stale_seq: 1, stored: 0, stale: true },
      { name: 'badly-shaped', alter: 'empty', stored: 0, refused: true, code: 'CTP_EVENT_BAD' },
      { name: 'after-a-badly-shaped-one', stored: 1, status: 200 }
    ];
    const job = { tag: tag('D2'), chit_id: id, from_entity_id: s[buyerKey].entity_id, to_bridge: s[sellerKey].bridge_id, door: topo.base(s[sellerKey].box) + '/api/ctp/deliver', seq_from: 100, cases };
    state.chits.trust = { chit: id, cases, seller: sellerKey, oldReceiver: receiver === 'old' };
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
      if (c.stale && state.chits.trust.oldReceiver) {
        /* a new sender and a receiver from before the answer set: it says only "accepted", and the sender must read that as taken, never as not applied */
        check('F4.old-receiver', 'the older change is accepted and the answer carries no `answer` word', got.posts.every((p) => p.accepted && !p.answer), said);
        check('F4.old-receiver.sender', 'the sending code reads it as taken', !!got.sender && got.sender.notApplied === false && !got.sender.far_answer, got.sender || 'no sender reading');
        continue;
      }
      if (c.stale) {
        check('F4.stale', 'an older change is taken in but not used, and the answer says "older"', got.posts.every((p) => p.accepted && p.applied === false && p.answer === 'older'), said + ' answer=' + got.posts.map((p) => p.answer + ' applied=' + p.applied).join(','));
        /* the sender's own reading of that real answer; the row's words are held offline by tests/ctp-answers.test.cjs */
        check('F4.sender', 'the sending code reads the answer as not applied', !!got.sender && got.sender.notApplied === true, got.sender || 'no sender reading');
        continue;
      }
      const label = 'D2.' + (c.row ? 'row' + c.row + '.' : '') + c.name;
      const [want, right] = verdict(c, got.posts);
      check(label, want, right, said);
      if (c.stored === undefined) continue;
      const stored = msgs.filter((m) => String(m.message_text).startsWith(got.text)).length;
      check('D2.' + c.name + '.rows', c.stored + ' message(s) on the receiver', stored === c.stored, 'found ' + stored + ' of ' + msgs.length);
    }
  },
});
