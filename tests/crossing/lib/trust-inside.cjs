'use strict';
/**
 * tests/crossing/lib/trust-inside.cjs — runs INSIDE the sending installation's api container (it needs that installation's own signing key, which never leaves the box).
 * OWNS      building one message event with the product's own envelope code, breaking it in one named way, posting it to the far installation's public door, printing the answer
 * CALLED BY scenarios/ctpx-proof.cjs (piped over ssh: the job is one JSON line in argv[2], base64)
 * FLOW      job → lib/mint.senderAddress → envelope.buildEvent → sign with lib/ctpkeys (or a throwaway key) → mutate → fetch(far door) → [{ name, status, code, accepted }]
 * The expected answer of every case is written in the scenario, before the run. Nothing here prints a key.
 */
const crypto = require('crypto');
const path = require('path');
const root = process.cwd();
const envelope = require(path.join(root, 'lib/ctpenvelope'));
const keys = require(path.join(root, 'lib/ctpkeys'));
const mint = require(path.join(root, 'lib/mint'));

/** a signature made with a key this installation does not publish */
const stranger = () => {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  return { alg: 'ed25519', sign: (hash) => crypto.sign(null, Buffer.from(hash), privateKey).toString('base64') };
};

async function post(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  const got = await res.json().catch(() => ({}));
  return { status: res.status, code: got.code || null, accepted: got.accepted === true, applied: got.applied === undefined ? null : got.applied, answer: got.answer || null, duplicate: got.duplicate === true || got.repeat === true, why: String(got.why || got.error || '').slice(0, 160) };
}

/** one signed question to the far installation's question door, sent once or again byte for byte → what each answer said */
async function ask(job, from, c) {
  const query = require(path.join(root, 'lib/ctpquery'));
  const door = job.door.replace(/deliver$/, 'query');
  const out = [];
  for (const asked of c.query) {
    const q = query.build({ installation_key: from.installation_key, population: from.population, bridge_id: from.bridge_id }, { domain: new URL(door).hostname }, { want: 'catalogue', bridge_id: asked.bridge_id || 'CB00000000' });
    if (asked.want) q.ask = { want: asked.want };
    const signed = query.sign(q, keys.signer());
    for (let n = 0; n < (c.replay ? 2 : 1); n++) {
      const res = await fetch(door, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(signed), signal: AbortSignal.timeout(20000) });
      const got = await res.json().catch(() => ({}));
      out.push({ status: res.status, code: got.code || null, accepted: got.ok === true, found: got.found === undefined ? null : got.found, why: String(got.why || '').split(asked.bridge_id || 'CB00000000').join('<id>').slice(0, 160) });
    }
  }
  return out;
}

/** a 1.1 envelope sealed at a chosen time, or without its time or its number used once (sign() always writes now) */
function sealAt(env, signer, c) {
  const facts = { alg: signer.alg, at: new Date(Date.now() + (c.ageMs || 0)).toISOString(), nonce: crypto.randomBytes(16).toString('hex') };
  if (c.drop) delete facts[c.drop];
  const hash = envelope.digest(Object.assign({}, env, { sealed: facts }));
  return Object.assign({}, env, { sealed: Object.assign(facts, { hash, sig: signer.sign(hash) }) });
}

/** what the product's own sending code makes of the far door's real answer to the same change */
async function senderReading(door, env) {
  const answers = require(path.join(root, 'lib/ctp-answers'));
  const receipt = await require(path.join(root, 'lib/ctptransport')).send(door, env);
  return { far_answer: receipt.far_answer || null, notApplied: answers.notApplied(receipt) === true };
}

(async () => {
  const job = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));
  const from = await mint.senderAddress(job.from_entity_id);
  const event = (seq, text, id) => ({ kind: 'message', seq, message_id: id || crypto.randomUUID(), message_text: text, msg_type: 'info', sender_display_name: from.display_name, at: new Date().toISOString() });
  const given = (seq, c) => Object.assign({ seq, message_id: crypto.randomUUID(), sender_display_name: from.display_name, at: new Date().toISOString() }, c.event);
  const make = (text, seq, over, id) => envelope.buildEvent(Object.assign({}, from, (over || {}).from), { bridge_id: (over || {}).to || job.to_bridge }, { chit_id: (over || {}).chit_id || job.chit_id, event: (over || {}).event ? given(seq, over) : (over || {}).move ? { kind: 'status', seq: over.stale_seq, status: over.move, copy: 'received', by_name: from.display_name, note: text, at: new Date().toISOString() } : event(seq, text, id) });
  const out = [];
  let seq = job.seq_from;
  for (const c of job.cases) {
    seq += 2;
    const text = job.tag + ' trust ' + c.name;
    if (c.query) {
      out.push({ name: c.name, text, posts: await ask(job, from, c) });
      continue;
    }
    let env = c.copy ? envelope.build(Object.assign({}, from, c.from), { bridge_id: job.to_bridge }, { chit_id: job.chit_id, copy: c.copy }) : make(text, c.seq === 'older' ? seq - 3 : seq, c);
    if (c.version) env.ctp = c.version;
    if (c.alter === 'empty') env.event.message_text = '';
    if (c.alter === 'resealed') env.event.message_text += ' CHANGED';
    env = c.version === '1.1' ? sealAt(env, keys.signer(), c) : envelope.sign(env, c.signer === 'stranger' ? stranger() : keys.signer());
    if (c.extra) env[c.extra] = 1;
    if (c.alter === 'body') env.event.message_text += ' CHANGED';
    if (c.alter === 'seal') env.sealed.hash = env.sealed.hash.replace(/^./, (ch) => (ch === 'a' ? 'b' : 'a'));
    if (c.alter === 'unsigned') env.sealed.sig = null;
    if (c.alter === 'old') env.sealed.at = '2020-01-01T00:00:00.000Z';
    const posts = c.twice === 'at-once' ? await Promise.all([post(job.door, env), post(job.door, env)]) : [await post(job.door, env)];
    if (c.twice === 'again') posts.push(await post(job.door, env));
    out.push({ name: c.name, text, posts, sender: c.stale ? await senderReading(job.door, make(text, seq, c)) : undefined });
  }
  console.log('TRUST ' + JSON.stringify(out));
  process.exit(0);
})().catch((e) => {
  console.log('TRUSTERR ' + e.message);
  process.exit(1);
});
