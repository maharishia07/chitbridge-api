'use strict';
// @stage poc
// OWNS      the CTP envelope: build · buildEvent (a copy | one change to a chit that crossed, RAIL-106) · sign (digest + seal) · open (shape → boundary → seal) → copy | event
// FLOW      sender: build / buildEvent → sign → lib/ctptransport · receiver: routes/ctp.js → open(env, { population, verify }) → mint.deliver | lib/ctpreturn.apply
// CARD      05-ctp-and-cross-installation/seal-rail
// CALLED BY lib/ctptransport.js, lib/mint.js, routes/ctp.js, lib/ctpreturn.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// @stage-note CTP step 3 (docs/CTP-DESIGN.md §6, §8). Builds and opens the envelope that carries ONE copy to ONE
//             entity. No route sends one yet — lib/mint.deliver refuses a remote address because there is no
//             transport. Proven by tests/ctp-conformance.test.cjs, which is the whole point of writing it now.
// @stage-why  The conformance claim ("both transports produce identical rows") is only checkable if the envelope
//             exists. Building it before the wire is how the design gets tested for a day's work instead of a
//             deployment.
/**
 * ── ⭐⭐⭐ THE ENVELOPE — ONE COPY, ONE RECIPIENT, SEALED ─────────────────────────────────────────────────────────
 *
 * The owner, 2026-09-15: *"we are thinking of creating something like SMTP?"* — yes, and this is the message format.
 *
 * ── ⭐ THE CONFORMANCE RULE IS THE REASON THIS FILE IS SHAPED AS IT IS ──────────────────────────────────────────
 *
 * The owner: *"this can be a completely different new machinery or a part of an existing engine — THE BEHAVIOUR
 * SHOULD BE THE SAME."*
 *
 * So the envelope must carry a copy **losslessly**: `open(seal(copy))` has to deep-equal `copy`, exactly, or the
 * two transports write different rows and the day a world is lifted onto its own machine everything quietly
 * changes. That is not an aspiration — it is one assertion, and tests/ctp-conformance.test.cjs makes it.
 *
 * ⚠️ WHICH IS WHY THERE IS NO "TRANSFORM" STEP HERE. It is tempting to normalise a copy on the way out — drop a
 * null, reorder a key, coerce a date. Every one of those is a row that differs. The envelope WRAPS; it does not
 * tidy.
 *
 * ── ⚠️⚠️ WHAT NEVER CROSSES ─────────────────────────────────────────────────────────────────────────────────────
 *
 * ONE copy — the recipient's. Not the sender's, not a third party's. Per-copy replication is the product's
 * central promise and a protocol that bundles "all the copies, sort it out at the other end" would undo it in
 * one commit. §6 rule 1. [[reference-cb-core-principle]]
 *
 * ── ⚠️ AND THE BOUNDARY TRAVELS WITH IT ─────────────────────────────────────────────────────────────────────────
 *
 * b247 refuses a cross-population chit with a database trigger that can SEE BOTH ENTITIES. Across installations
 * it cannot — the remote party is not in this database. So the envelope carries `from.population` and the
 * receiver refuses a mismatch. Without that, a test world on one machine delivers into a live world on another
 * and nothing anywhere stops it. §7.
 */

const crypto = require('crypto');
const log = require('./logger');
const canon = require('./canon');

/** the fields that are sealed — everything that decides what gets written, and nothing that does not */
/* RAIL-106: `kind` and `event` are sealed too. A deliver envelope has neither, and JSON drops an undefined key before the digest is taken (see digest()), so every
   envelope sealed before this change hashes exactly as it did: a signature made yesterday still verifies today (tests/ctp-return-path.test.cjs pins it). */
const SEALED_FIELDS = ['ctp', 'chit_id', 'from', 'to', 'header', 'copy', 'attachments', 'kind', 'event'];

/**
 * ── THE SEAL VERSIONS (RAIL-141 b · Q21, a DRAFT for Athi) ────────────────────────────────────────────────────────
 * "1"   seals the fields above. sealed.at and sealed.alg ride OUTSIDE the digest, so a replayer can restamp `at` and
 *       no age rule can ever be trusted.
 * "1.1" seals the same fields PLUS { alg, at, nonce }. A 1.1 envelope older than SEAL_MAX_AGE_MS is refused, and the
 *       nonce makes every seal unique. A retry of the SAME envelope inside the window is the ordinary lost-answer case
 *       and is already answered once by the door (RAIL-138 c), so no nonce store is needed.
 * Rollout (docs/05-…/functions/seal-rail.md, "Proposal: the versioned seal"): every installation first ACCEPTS both;
 * then senders switch (CTP_SEAL_VERSION=1.1); then, after the stated window, receivers refuse 1 (CTP_ACCEPT_V1_UNTIL).
 */
const SEAL_V1 = '1';
const SEAL_V1_1 = '1.1';
const SEAL_MAX_AGE_MS = 10 * 60 * 1000;
const SEAL_SKEW_MS = 2 * 60 * 1000; /* two clocks are never the same clock */

/** the version this installation SENDS — 1 until it is switched, because a peer that reads only 1 refuses 1.1 */
function sendVersion() {
  return process.env.CTP_SEAL_VERSION === SEAL_V1_1 ? SEAL_V1_1 : SEAL_V1;
}
/** does this installation still ACCEPT a version-1 seal at `now`? Yes until CTP_ACCEPT_V1_UNTIL (YYYY-MM-DD, UTC) passes; unreadable → no */
/* RAIL-1128 M6: unset used to mean accepted for ever (a day-0 envelope replayed after a purge re-minted a chit). The default window ends on this date: 4 months after this change; an operator sets CTP_ACCEPT_V1_UNTIL to move it (cb-platform / Athi's variable) */
const DEFAULT_V1_UNTIL = '2027-03-31';
function acceptsV1(now) {
  const until = process.env.CTP_ACCEPT_V1_UNTIL || DEFAULT_V1_UNTIL;
  const end = Date.parse(until + 'T00:00:00Z');
  return Number.isFinite(end) && now.getTime() < end;
}

/** throws the sentence for the first part a copy envelope lacks: sender population, one recipient, a named chit, a copy */
function requireParts(from, to, chit) {
  if (!from || !from.population) throw new Error('an envelope must carry the sender population — see §7');
  if (!to || !to.bridge_id) throw new Error('an envelope carries exactly one recipient');
  if (!chit || !chit.chit_id) throw new Error('an envelope must name its chit');
  if (!chit.copy) throw new Error('an envelope carries a copy');
}

/**
 * Build an envelope for ONE copy.
 *
 * @param from  { installation_key, population, bridge_id, display_name }  the SENDING ENTITY and its world
 * @param to    { bridge_id }                                             exactly one recipient
 * @param chit  { chit_id, header, copy, attachments }
 * @returns the envelope, unsigned. Signing is `sign()` below, so a caller cannot forget which bytes were covered.
 */
function build(from, to, chit) {
  requireParts(from, to, chit);
  /* ⚠️ Array, not "maybe an array" — a caller passing one object would produce an envelope that opens to a
     different shape than it was given, which is exactly the conformance failure this file exists to avoid. */
  if (chit.attachments !== undefined && !Array.isArray(chit.attachments)) {
    throw new Error('attachments must be an array of references');
  }
  return {
    ctp: sendVersion(),
    chit_id: chit.chit_id,
    from: {
      installation_key: from.installation_key || null,
      population: from.population,
      bridge_id: from.bridge_id || null,
      display_name: from.display_name || null
    },
    to: { bridge_id: to.bridge_id },
    header: chit.header || {},
    copy: chit.copy,
    /* ⚠️ BY REFERENCE, NEVER BY VALUE. Bytes in an envelope make it unbounded and duplicate storage that
       project-object-storage already solved. §6 rule 3. */
    attachments: chit.attachments || []
  };
}

/** what an event envelope lacks, in the sentence buildEvent throws → the sentence, or null when it has every part */
function eventProblem(from, to, chit) {
  if (!from || !from.population) return 'an envelope must carry the sender population — see §7';
  if (!to || !to.bridge_id) return 'an envelope carries exactly one recipient';
  if (!chit || !chit.chit_id) return 'an envelope must name its chit';
  if (!chit.event || typeof chit.event !== 'object' || !chit.event.kind) return 'an event envelope carries an event with a kind';
  return null;
}

/**
 * RAIL-106 · THE RETURN PATH: an EVENT envelope — one change to a chit that already crossed (a status move, an external message), from the party who made it to ONE other
 * party on another installation. Same envelope, same seal, same door (POST /api/ctp/deliver); the difference is `kind: 'event'` and an `event` where a deliver carries a `copy`.
 * Nothing of the sender's rows travels, only the fact; the receiver applies it to ITS OWN rows (lib/ctpreturn.js apply).
 *
 * @param from  { installation_key, population, bridge_id, display_name }  the party that made the change
 * @param to    { bridge_id }                                              the one party it is for
 * @param chit  { chit_id, event }  event: { kind: 'status' | 'message', seq, ... } — the shape is lib/ctpreturn.js's
 */
function buildEvent(from, to, chit) {
  const problem = eventProblem(from, to, chit);
  if (problem) throw new Error(problem);
  return {
    ctp: sendVersion(),
    kind: 'event',
    chit_id: chit.chit_id,
    from: {
      installation_key: from.installation_key || null,
      population: from.population,
      bridge_id: from.bridge_id || null,
      display_name: from.display_name || null
    },
    to: { bridge_id: to.bridge_id },
    event: chit.event
  };
}

/**
 * The canonical bytes an envelope is signed over — one definition, used by both sign and verify.
 *
 * ── ⚠️⚠️ IT HASHES THE *WIRE* FORM, NOT THE IN-MEMORY ONE ───────────────────────────────────────────────────────
 *
 * Found by sending a real chit over a real socket, 2026-09-15: the receiver answered *"the seal does not match
 * the contents"* and it was right. `header.created_at` was a `Date` in the sender's memory and a STRING by the
 * time it arrived, because that is what JSON does to a Date. Two different values, two different hashes, and a
 * signature that could never verify.
 *
 * ⭐ THE RULE: a signature must cover exactly what the other end will see. Anything JSON alters on the way —
 * Date, undefined, BigInt, -0, a Map — must be altered BEFORE the digest is taken, not after. So the subject is
 * round-tripped through JSON first and both ends hash the identical thing by construction.
 *
 * ⚠️ AND IT COSTS A SERIALISATION, which is the correct price. The alternative — remembering to pass only
 * JSON-native values into every envelope, forever — is a rule nobody can keep and nothing can check.
 */
function digest(env) {
  const subject = {};
  for (const k of SEALED_FIELDS) subject[k] = env[k];
  if (env.ctp === SEAL_V1_1) {
    const seal = env.sealed || {};
    subject.seal = { alg: seal.alg, at: seal.at, nonce: seal.nonce }; /* 1.1: the seal's own sealFacts are inside the hash */
  }
  return canon.hash(JSON.parse(JSON.stringify(subject)));
}

/**
 * Seal it. ⚠️ `signer` is injected rather than read from config: the key belongs to the installation and this
 * file must not decide where a private key lives. Returns a NEW object — the input is not mutated, because a
 * caller who signs twice must get the same answer rather than a nested one.
 */
function sign(env, signer) {
  const sealFacts = { alg: (signer && signer.alg) || 'none', at: new Date().toISOString() };
  if (env.ctp === SEAL_V1_1) sealFacts.nonce = crypto.randomBytes(16).toString('hex');
  const hash = digest(Object.assign({}, env, { sealed: sealFacts }));
  return Object.assign({}, env, {
    sealed: Object.assign(sealFacts, { hash, sig: signer && typeof signer.sign === 'function' ? signer.sign(hash) : null })
  });
}

/**
 * Open an envelope: check it is intact, that it is addressed here, and that it may cross.
 *
 * @param env
 * @param ctx { population, verify(hash, sig, installation_key) -> boolean }
 * @returns {{ ok: boolean, why: string, copy?: object, header?: object, chit_id?: string }}
 *
 * ⚠️ IT NEVER THROWS. A malformed envelope from a stranger is an answer to give, not an exception to leak — and
 * a 500 on a protocol endpoint tells the sender to retry something that will never work.
 */
function open(env, ctx) {
  const refused = shapeRefusal(env) || boundaryRefusal(env, ctx) || sealAgeRefusal(env, ctx) || sealRefusal(env, ctx);
  if (refused) return refused;
  if (env.kind === 'event') return { ok: true, why: 'accepted', kind: 'event', chit_id: env.chit_id, event: env.event };
  return { ok: true, why: 'accepted', chit_id: env.chit_id, header: env.header, copy: env.copy, attachments: env.attachments || [] };
}

/**
 * ⭐ THE TOLERANT READER (RAIL-126 b; Postel, Fowler's tolerant reader). `ctp` is the envelope's version: a MAJOR ('1') that may carry a minor ('1.2').
 * A minor is additive by rule, so an unknown higher minor of our own major is read as ours and any field it adds is ignored (the seal covers SEALED_FIELDS only);
 * a different major may change what a field means, so it is refused, in words that name both. Strict on what we send ('1'), tolerant on what we receive.
 */
const SPEAKS = '1';
/** the major of a version text ('1' → '1', '1.4' → '1', '2.0' → '2'); null when the value is not a version at all (a number, '1x', '') */
const majorOf = (version) => (typeof version === 'string' && /^[0-9]+([.][0-9]+)*$/.test(version) ? version.split('.')[0] : null);
/** do we read this version: our major, any minor */
const speaks = (version) => majorOf(version) === SPEAKS;
/** the clear refusal of a well-formed version of another major → { status, code, why }, else null (ours, or not a version: the old "not an envelope" answers that) */
function versionRefusal(version) {
  const major = majorOf(version);
  if (major === null || major === SPEAKS) return null;
  return { status: 400, code: 'CTP_VERSION_UNSUPPORTED', why: 'this installation speaks CTP/' + SPEAKS + ' (any minor); the message is CTP/' + major + ', a version it does not read' };
}

/** a refusal, in the one shape open() answers */
const no = (reason) => ({ ok: false, why: reason });

/** is it a CTP/1 envelope of a kind we know, with every part → a refusal, or null. RAIL-106: an EVENT is not a copy — one change to a chit both sides already hold; same boundary, same seal */
function shapeRefusal(env) {
  if (!env || !speaks(env.ctp)) return no('not a CTP/1 envelope');
  const isEvent = env.kind === 'event';
  if (env.kind !== undefined && !isEvent) return no('not a kind of envelope this installation knows');
  if (!env.chit_id || !env.from || !env.to || (isEvent ? !env.event : !env.copy)) return no('envelope is missing a required part');
  return null;
}

/** may this envelope's world deliver into ours → a refusal, or null */
function boundaryRefusal(env, ctx) {
  /**
   * ⚠️⚠️ THE BOUNDARY, BEFORE ANYTHING ELSE. `live` is a universally shared meaning — live is live on any
   * installation, and two live worlds trading is ordinary cross-border commerce. Every other code is a LOCAL
   * name: `test` here and `test` on a customer's engine are two unrelated sealed worlds that share a word, and
   * matching on the string would wire a stranger's sandbox to ours. §7.1.
   */
  const theirs = String(env.from.population || '');
  const mine = String((ctx && ctx.population) || '');
  if (!theirs || !mine) return no('population is missing — refused');
  if (theirs !== mine) return no('population ' + theirs + ' may not deliver into ' + mine);
  return theirs === 'live' ? null : pairingRefusal(env, ctx, theirs);
}

/** a non-live world may deliver only when the two installations are explicitly paired → a refusal, or null */
function pairingRefusal(env, ctx, theirs) {
  const paired = ctx && typeof ctx.pairedWith === 'function' && ctx.pairedWith(env.from.installation_key, theirs);
  if (!paired) {
    return no('“' + theirs + '” is a local name on both sides — a non-live world needs an explicit pairing');
  }
  return null;
}

/**
 * hashOrNull(env) — the digest, or null when the contents cannot be canonicalised.
 * ⚠️ RAIL-141 (c): open() promises never to throw, but canon throws on a copy nested past its depth limit or holding a
 * value JSON has no form for (a BigInt). A peer's deep body then reached the route's catch as a 500 — the code that tells
 * a sender to retry. It is an answer: this cannot be one sealed message.
 */
function hashOrNull(env) {
  try {
    return digest(env);
  } catch (e) {
    log.fellBack('ctp envelope: the contents could not be canonicalised — refused as unsealed', e, 'debug');
    return null;
  }
}

/**
 * sealAgeRefusal(env, ctx) — a version-1 seal (or any minor but 1.1, which digests as 1) after this installation stopped taking them, or a 1.1 seal outside its
 * window → a refusal, or null. ctx.now (a Date factory) is for tests, as lib/ctpquery's.
 */
function sealAgeRefusal(env, ctx) {
  const now = ctx && typeof ctx.now === 'function' ? ctx.now() : new Date();
  if (env.ctp !== SEAL_V1_1) return acceptsV1(now) ? null : no('a version 1 seal is no longer accepted here — send 1.1');
  return closedSealRefusal(env) || windowRefusal(env, now);
}

/** the 1.1 envelope is CLOSED and signed → a refusal, or null */
function closedSealRefusal(env) {
  /* RAIL-141 b (Athi, 14 Nov): a 1.1 envelope is CLOSED. The tolerant reader (RAIL-126 b) ignores an unknown field of a higher minor, which is right for
     a later minor but not for 1.1 itself, whose every field is sealed: an extra top-level key is one nobody signed. And an unsigned seal is no seal. */
  const extra = Object.keys(env).find((key) => key !== 'sealed' && !SEALED_FIELDS.includes(key));
  if (extra !== undefined) return no('a 1.1 envelope carries a part that is not sealed (' + extra + ') — refused');
  if (!env.sealed || !env.sealed.alg || env.sealed.alg === 'none') return no('a 1.1 seal must be signed (alg none is refused)');
  return null;
}

/** the 1.1 seal's own time: present, with its nonce, and inside the window → a refusal, or null */
function windowRefusal(env, now) {
  const at = Date.parse((env.sealed && env.sealed.at) || '');
  if (!Number.isFinite(at) || !(env.sealed && env.sealed.nonce)) return no('a 1.1 seal must carry its time and nonce');
  if (now.getTime() - at > SEAL_MAX_AGE_MS) return no('the seal is too old to be delivered');
  if (at - now.getTime() > SEAL_SKEW_MS) return no('the seal is dated in the future');
  return null;
}

/** is it sealed over these contents, by the key the caller trusts → a refusal, or null */
function sealRefusal(env, ctx) {
  /* ⚠️ the signature covers the canonical form, so a re-ordered key cannot pass as the same message.
     ⚠️ RAIL-141 (a): NO VERIFIER IS A REFUSAL, NOT A PASS. The check ran only when a verifier was handed in, so a caller
     that forgot one opened any envelope with any hash — fail OPEN, the one direction this file must never go.
     ctpquery.open already refused; this now matches it. */
  if (!ctx || typeof ctx.verify !== 'function') return no('no way to check the signature here — refused');
  const hash = hashOrNull(env);
  if (hash === null) return no('the envelope cannot be read as one sealed message — refused');
  if (!env.sealed || env.sealed.hash !== hash) return no('the seal does not match the contents');
  if (!ctx.verify(hash, env.sealed.sig, env.from.installation_key)) return no('signature did not verify');
  return null;
}

module.exports = { build, buildEvent, sign, open, digest, SEALED_FIELDS, speaks, versionRefusal, SEAL_V1, SEAL_V1_1, SEAL_MAX_AGE_MS, acceptsV1 };
