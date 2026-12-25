'use strict';
/**
 * tests/crossing/lib/phases-doors.cjs — phase of proof.cjs: the rows of messages.tsv that need no app step, one signed case each, sent to the far installation's two doors.
 * OWNS      the cases and the answer each must get, written here before any run · `doors-job` writes the same job as `trust-job`, and `trust-check` judges it
 * CALLED BY proof.cjs (PHASES) · lib/trust-inside.cjs sends the job from inside the sender's api container
 * Rows NOT here: 21 needs an installation in the live world · 23 withdraws a member's certificate · 45 needs an installation off for an hour · 69 waits on certificate renewal (RAIL-243).
 */
const MB = 1024 * 1024;
const NONE = '00000000-0000-4000-8000-000000000000';
const ZEROS = '0'.repeat(64);

const bad = (name, row, code, more) => Object.assign({ name, row, refused: true, code }, more);

/** the cases; `ids` carries what only the running shops know */
function cases(ids) {
  const file = (over) => Object.assign({ kind: 'attachment', attachment_id: ids.fileId, sha256: ids.sha, size: ids.size, name: ids.fileName, mime: 'text/plain', message_id: null }, over);
  const msg = (row, name, more) => Object.assign({ name, row }, more);
  return [
    msg(16, 'sealed-1.1-control', { version: '1.1', stored: 1, status: 200 }),
    bad('a-part-not-sealed', 15, 'CTP_ENVELOPE_REFUSED', { version: '1.1', extra: 'note', stored: 0 }),
    bad('sealed-11-minutes-ago', 16, 'CTP_ENVELOPE_REFUSED', { version: '1.1', ageMs: -11 * 60 * 1000, stored: 0 }),
    bad('sealed-3-minutes-ahead', 17, 'CTP_ENVELOPE_REFUSED', { version: '1.1', ageMs: 3 * 60 * 1000, stored: 0 }),
    bad('without-its-time', 18, 'CTP_ENVELOPE_REFUSED', { version: '1.1', drop: 'at', stored: 0 }),
    bad('without-its-number', 18, 'CTP_ENVELOPE_REFUSED', { version: '1.1', drop: 'nonce', stored: 0 }),
    msg(28, 'the-same-message-twice', { twice: 'again', answers: ['taken', 'seen_before'], stored: 1 }),
    msg(44, 'answer-lost-sent-again', { twice: 'again', answers: ['taken', 'seen_before'], stored: 1 }),
    bad('a-state-nobody-knows', 29, 'CTP_EVENT_BAD', { event: { kind: 'status', status: 'teleported' } }),
    bad('a-document-not-here', 30, 'CTP_EVENT_NO_CHIT', { chit_id: NONE }),
    bad('not-a-party', 31, 'CTP_EVENT_PARTY_MISMATCH', { from: ids.outsider, stored: 0 }),
    bad('a-file-before-its-message', 32, 'CTP_EVENT_NOT_YET', { event: file({ message_id: NONE }) }),
    bad('a-file-over-the-limit', 33, 'CTP_EVENT_TOO_LARGE', { event: file({ size: 7 * MB }), status: 413 }),
    bad('bytes-not-as-announced', 34, 'CTP_EVENT_ATTACHMENT_UNREADABLE', { event: file({ sha256: ZEROS }), status: 502 }),
    bad('yes-before-its-quotation', 38, 'CTP_EVENT_NOT_YET', { event: { kind: 'proposal_decide', proposal_id: NONE, decision: 'accept' } }),
    bad('a-dispute-message-without-its-dispute', 40, 'CTP_EVENT_NO_DISPUTE', { event: { kind: 'dispute_message', dispute_id: NONE, message_text: 'no such dispute', msg_type: 'info' } }),
    bad('a-kind-nobody-knows', 70, 'CTP_EVENT_BAD', { event: { kind: 'weather' } }),
    bad('accepted-before-its-order', 73, 'CTP_EVENT_NO_CHIT', { move: 'accepted', stale_seq: 501, chit_id: NONE }),
    bad('the-same-id-from-another-sender', 4, 'CTP_CHIT_ID_TAKEN', { from: ids.outsider, copy: ids.outsiderCopy }),
    { name: 'catalogue-of-a-shop-that-does-not-sell-outside', row: 48, sameWords: true, query: [{ bridge_id: ids.homeOnly }, { bridge_id: 'CB99999999' }] },
    { name: 'a-question-sent-again', row: 49, replay: true, lastRefused: true, code: 'CTP_QUERY_REFUSED', query: [{ bridge_id: ids.homeOnly }] },
    Object.assign(bad('a-question-nobody-knows', 50, 'CTP_UNKNOWN_QUESTION'), { query: [{ want: 'weather' }] }),
    /* last: it moves the receiver's watermark far past the other cases' numbers, after which they would be answered "older" */
    msg(25, 'the-same-change-twice', { move: 'accepted', stale_seq: 500, twice: 'again', answers: ['taken', 'seen_before'] })
  ];
}

module.exports = ({ fs, path, OUT, state, save, topo, shop, chitPath, arrives, tag, order, sha256 }) => ({
  /** an order from the buyer, one from an outsider (so the receiver knows it), one file, then the job for lib/trust-inside.cjs */
  async 'doors-job'([buyerKey = 'chennai', sellerKey = 'sydney', outsiderKey = 'aubuyer', homeOnlyKey = 'firm']) {
    const buyer = await shop(buyerKey);
    const outsider = await shop(outsiderKey);
    const homeOnly = await shop(homeOnlyKey);
    const s = state.shops;
    const made = await order(buyerKey, sellerKey, 1, 'D3 doors');
    const id = made.sent.body.chit_id;
    await arrives(await shop(sellerKey), chitPath(id), 'D3 doors');
    const known = await order(outsiderKey, sellerKey, 1, 'D3 outsider');
    await arrives(await shop(sellerKey), chitPath(known.sent.body.chit_id), 'D3 outsider');
    const bytes = Buffer.from('doors ' + state.run + '\n', 'utf8');
    const up = await buyer.post('/api/attachments', { chit_id: id, name: 'doors.txt', mime: 'text/plain', data_base64: bytes.toString('base64') });
    const ids = {
      fileId: up.body.id || up.body.attachment_id, sha: sha256(bytes), size: bytes.length, fileName: 'doors.txt', homeOnly: homeOnly.bridge_id,
      outsider: { bridge_id: outsider.bridge_id },
      outsiderCopy: { chit_id: id, sender_entity_id: s[outsiderKey].entity_id, sender_entity_bridge_id: outsider.bridge_id, purpose: 'general', subject: tag('D3 taken id'), all_recipients: [{ bridge_id: s[sellerKey].bridge_id, role: 'to' }] }
    };
    const job = { tag: tag('D3'), chit_id: id, from_entity_id: s[buyerKey].entity_id, to_bridge: s[sellerKey].bridge_id, door: topo.base(s[sellerKey].box) + '/api/ctp/deliver', seq_from: 100, cases: cases(ids) };
    state.chits.trust = { chit: id, cases: job.cases, seller: sellerKey };
    save();
    fs.writeFileSync(path.join(OUT, 'trust-job.b64'), Buffer.from(JSON.stringify(job)).toString('base64'));
  }
});
module.exports.cases = cases;
