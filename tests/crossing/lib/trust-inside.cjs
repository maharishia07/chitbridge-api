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

const clone = (x) => JSON.parse(JSON.stringify(x));

/** a signature made with a key this installation does not publish */
const stranger = () => {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  return { alg: 'ed25519', sign: (hash) => crypto.sign(null, Buffer.from(hash), privateKey).toString('base64') };
};

async function post(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  const got = await res.json().catch(() => ({}));
  return { status: res.status, code: got.code || null, accepted: got.accepted === true, duplicate: got.duplicate === true || got.repeat === true, why: String(got.why || got.error || '').slice(0, 160) };
}

(async () => {
  const job = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));
  const from = await mint.senderAddress(job.from_entity_id);
  const event = (seq, text, id) => ({ kind: 'message', seq, message_id: id || crypto.randomUUID(), message_text: text, msg_type: 'info', sender_display_name: from.display_name, at: new Date().toISOString() });
  const make = (text, seq, over, id) => envelope.buildEvent(Object.assign({}, from, (over || {}).from), { bridge_id: (over || {}).to || job.to_bridge }, { chit_id: job.chit_id, event: event(seq, text, id) });
  const out = [];
  let seq = job.seq_from;
  for (const c of job.cases) {
    seq += 2;
    const text = job.tag + ' trust ' + c.name;
    let env = make(text, c.seq === 'older' ? seq - 3 : seq, c);
    if (c.version) env.ctp = c.version;
    env = envelope.sign(env, c.signer === 'stranger' ? stranger() : keys.signer());
    if (c.alter === 'body') env.event.message_text += ' CHANGED';
    if (c.alter === 'seal') env.sealed.hash = env.sealed.hash.replace(/^./, (ch) => (ch === 'a' ? 'b' : 'a'));
    if (c.alter === 'unsigned') env.sealed.sig = null;
    if (c.alter === 'old') env.sealed.at = '2020-01-01T00:00:00.000Z';
    const posts = c.twice === 'at-once' ? await Promise.all([post(job.door, env), post(job.door, env)]) : [await post(job.door, env)];
    if (c.twice === 'again') posts.push(await post(job.door, env));
    /* the red proof of the seal check: the same altered envelope against a copy of the verifier that skips the seal would be accepted */
    let localOpen = null;
    if (c.alter === 'body') {
      const real = envelope.open(clone(env), { population: from.population, verify: (h, s) => keys.verifyWith(keys.status().public_key, h, s) });
      localOpen = real.ok;
    }
    out.push({ name: c.name, text, posts, localOpen });
  }
  console.log('TRUST ' + JSON.stringify(out));
  process.exit(0);
})().catch((e) => {
  console.log('TRUSTERR ' + e.message);
  process.exit(1);
});
