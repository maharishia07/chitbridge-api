'use strict';
// OWNS      CTP's READ verb: a signed question to a peer installation (the catalogue pull by store id), and the check of who is asking on the answering side
// FLOW      build / sign (lib/ctpkeys) ──▶ ask(peer) ──▶ peer open()s it and verifies the asker ──▶ answers with the public view only; a stranger is refused
// @stage poc
// CARD 05-ctp-and-cross-installation/deliver-query-across-domains
// CALLED BY routes/ctp.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// CARD 05-ctp-and-cross-installation/deliver-query-across-domains
// @stage-note CTP's READ verb — a signed question to a peer installation, answered with a public fact. Built
//             2026-09-16 on Athi's decision ("catalogue pull"). Reachable only when an installation is
//             hosted_locally = false, so on every deployment today this file is loaded and never called.
// @stage-why  The deliver verb moves a chit; this asks a question. They are different messages with the same
//             trust model, and putting the question inside a chit envelope would have meant faking a chit.
/**
 * ── ⭐⭐⭐ CTP QUERY — ask a peer installation a question, and prove who is asking ──────────────────────────────
 *
 * Athi, 2026-09-16: *"catalogue pull I guess. currently, within the platform, we are just pulling the catalogue
 * based on the store id, the store is not pushing the catalogue; the same resolves in cross platform also."*
 *
 * So the cross-installation shape is the local shape: **you pull, by store id**. Locally that is
 * `GET /api/catalogue/:bridge_id`, answered with `buildPublicView(asOwner: false)` — what any anonymous visitor
 * sees. Across a boundary it is the same view, over a signed question, so the answering installation knows
 * WHICH peer is asking and can refuse a stranger. Nothing is pushed, nothing is cached here.
 *
 * ── TWO QUESTIONS, and why only two ────────────────────────────────────────────────────────────────────────────
 *
 *     resolve    "who is alpha-timers?"        → bridge_id, display_name, address     closes NS-3
 *     search     "who is listed as 'timer'?" → listed shops, public fields only      NET-39 (a third question, same door)
 *     catalogue  "what does CBZQK5DAH9 sell?"  → the PUBLIC storefront view           the pull itself
 *
 * `resolve` exists because a person types a HANDLE and the wire wants a BRIDGE ID, and the handle is a name in
 * the other installation's database — we cannot translate it ourselves. Asked once, at add-supplier time; the
 * bridge id is stored and never asked for again (docs/NAMESPACE.md §5).
 *
 * ── ⚠️⚠️ TRUST: THE SAME AS deliver, NOT LESS ──────────────────────────────────────────────────────────────────
 *
 * A question is signed by the asking installation's key and verified by the answerer against the key on the
 * asker's OWN domain (lib/ctpdirectory) — never one it sent along. The answerer refuses a question from an
 * installation it has not paired with (b257 row), exactly as it refuses a chit. Discovery is open; being
 * answered is not. ⚠️ The population boundary is NOT applied to a read: a public catalogue is public to the whole
 * web already, and b247 bounds who may TRANSACT, not who may look.
 *
 * ⚠️ REPLAY. A signed question is a bearer of "this installation asked this" — so it carries a nonce and a time,
 * and the answerer refuses one older than five minutes. A captured question cannot be re-asked next week.
 *
 * ⚠️ THE ANSWER IS NOT SIGNED. The asker reached the endpoint it resolved for that domain over TLS with
 * `redirect: 'error'`; a signed reply would add a second key ceremony for a public fact. Recorded as open in
 * CTP-DESIGN §9.11 rather than done quietly.
 */

const canon = require('./canon');
const log = require('./logger');

const SEALED = ['ctp', 'kind', 'from', 'to', 'ask', 'nonce', 'at'];
/* RAIL-96/97: the NETWORK asks. They ride this same signed door (no new route): the master pulls a member's registry changes, a member asks the master for its
   certificate and the signed directory, a certified member asks the master where a bridge id lives. What each carries is in lib/netmember.js. */
const NETWORK_WANTS = ['registry_changes', 'certificate', 'directory', 'locate'];
const WANTS = ['resolve', 'catalogue', 'search', 'attachment'].concat(NETWORK_WANTS); /* attachment (RAIL-106): a file on a chit, pulled by a party of that chit */
const MAX_AGE_MS = 5 * 60 * 1000;

/** what each kind of question must carry, and the sentence when it does not (a search needs enough text to mean something) */
const MIN_SEARCH_TEXT = 2;
const ASK_NEEDS = {
  resolve: [(asked) => asked.handle, 'resolve needs a handle to look up'],
  catalogue: [(asked) => asked.bridge_id, 'catalogue needs a bridge id to read'],
  locate: [(asked) => asked.bridge_id, 'locate needs a bridge id to find'],
  attachment: [(asked) => asked.attachment_id && asked.chit_id && asked.owner_bridge_id, 'attachment needs the file, its chit and the business that holds it'],
  search: [(asked) => String(asked.q || '').trim().length >= MIN_SEARCH_TEXT, 'search needs at least ' + MIN_SEARCH_TEXT + ' characters to look for'] /* NET-39 */
};

/** the sentence saying what a question lacks, or null when it wants something known and carries what that needs */
function askProblem(asked) {
  if (!asked || WANTS.indexOf(asked.want) < 0) return 'a question must want one of: ' + WANTS.join(', ');
  const need = ASK_NEEDS[asked.want];
  return need && !need[0](asked) ? need[1] : null;
}

/**
 * build(from, to, ask) → an unsigned question.
 * @param from { installation_key, population, bridge_id? }   who is asking
 * @param to   { installation_key?, domain }                  whom
 * @param ask  { want: 'resolve', handle } | { want: 'catalogue', bridge_id } | { want: 'search', q, kind?, limit? }
 */
function build(from, to, nestedAsk) {
  if (!from || !from.installation_key) throw new Error('a question must say which installation is asking');
  if (!to || !(to.domain || to.installation_key)) throw new Error('a question must say whom it is for');
  const lacking = askProblem(nestedAsk);
  if (lacking) throw new Error(lacking);
  return {
    ctp: '1',
    kind: 'query',
    from: { installation_key: from.installation_key, population: from.population || null, bridge_id: from.bridge_id || null },
    to: { installation_key: to.installation_key || null, domain: to.domain ? String(to.domain).toLowerCase() : null },
    ask: askOf(nestedAsk),
    nonce: require('crypto').randomBytes(12).toString('hex'),
    at: new Date().toISOString()
  };
}

/** the sealed part of a question: only the fields its `want` carries, trimmed (a stray field is never signed in) */
function askOf(asked) {
  if (asked.want === 'resolve') return { want: 'resolve', handle: String(asked.handle).trim() };
  if (asked.want === 'attachment') return { want: 'attachment', attachment_id: String(asked.attachment_id), chit_id: String(asked.chit_id), owner_bridge_id: String(asked.owner_bridge_id).trim() };
  if (asked.want === 'catalogue' || asked.want === 'locate') return { want: asked.want, bridge_id: String(asked.bridge_id).trim() };
  /* NET-39: a search carries its text, kind and limit; the ANSWERER clamps them again (lib/business-search), never trusting this side */
  if (asked.want === 'search') return { want: 'search', q: String(asked.q).trim(), kind: asked.kind === 'product' ? 'product' : 'business', limit: Math.min(20, Math.max(1, Math.floor(Number(asked.limit)) || 10)) };
  if (asked.want === 'registry_changes') return { want: 'registry_changes', after: Math.max(0, Math.floor(Number(asked.after) || 0)), limit: Math.min(1000, Math.max(1, Math.floor(Number(asked.limit) || 500))) };
  return { want: asked.want };
}

function digest(q) {
  const subject = {};
  for (const k of SEALED) subject[k] = q[k];
  return canon.hash(JSON.parse(JSON.stringify(subject)));
}

/** the same sealing as a chit envelope — one signer, one canonical form */
function sign(q, signer) {
  const hash = digest(q);
  return Object.assign({}, q, {
    sealed: {
      alg: (signer && signer.alg) || 'none',
      hash,
      sig: signer && typeof signer.sign === 'function' ? signer.sign(hash) : null,
      at: new Date().toISOString()
    }
  });
}

/* nonces seen inside the validity window (insertion order = age order); dropped once older than the window, and capped so it cannot grow without bound */
const SEEN_MAX = 5000;
const seen_ = new Map();
function seenBefore_(key, nowMs) {
  for (const [k, at] of seen_) { if (nowMs - at > 2 * MAX_AGE_MS || seen_.size > SEEN_MAX) seen_.delete(k); else break; }
  if (seen_.has(key)) return true;
  seen_.set(key, nowMs);
  return false;
}

/** why the question's time is no good (unreadable, too old, in the future), or null when it is inside the window */
function timeRefusalOf(q, now) {
  const age = now.getTime() - Date.parse(q.at);
  if (!Number.isFinite(age)) return 'the question carries an unreadable time';
  if (age > MAX_AGE_MS) return 'the question is ' + Math.round(age / 60000) + ' minutes old — a captured question is not re-asked';
  if (age < -MAX_AGE_MS) return 'the question is dated in the future';
  return null;
}

/**
 * open(q, ctx) → { ok, why, ask, from } — the ANSWERER's side.
 * @param ctx { verify(hash, sig, installation_key) -> boolean, now?: () => Date }
 */
function open(q, ctx) {
  const no = (why) => ({ ok: false, why });
  if (!q || !require('./ctpenvelope').speaks(q.ctp) || q.kind !== 'query') return no('not a CTP/1 query');
  if (!q.from || !q.from.installation_key) return no('the question does not say who is asking');
  if (!q.ask || WANTS.indexOf(q.ask.want) < 0) return no('not a question this installation answers');
  if (!q.nonce || !q.at) return no('a question must carry a nonce and a time');
  const now = ctx && typeof ctx.now === 'function' ? ctx.now() : new Date();
  const timeRefusal = timeRefusalOf(q, now);
  if (timeRefusal) return no(timeRefusal);
  if (!ctx || typeof ctx.verify !== 'function') return no('this installation cannot verify a signature — refusing');
  const hash = digest(q);
  if (!q.sealed || q.sealed.hash !== hash) return no('the seal does not match the question');
  if (!ctx.verify(hash, q.sealed.sig, q.from.installation_key)) return no('signature did not verify');
  /* reviews1 M5: a nonce is used once inside the window. Checked AFTER the signature, so only a genuine asker can fill the set; bounded. */
  if (seenBefore_(q.from.installation_key + ':' + q.nonce, now.getTime())) return no('this question was already answered — a replayed question is refused');
  return { ok: true, why: 'accepted', ask: q.ask, from: q.from };
}

/**
 * ── THE ASKER'S SIDE: ask(addressOrDomain, ask) → the answer, or { ok:false, why } ────────────────────────────
 *
 * Resolves the peer through lib/ctpaddress (so an unpaired installation is refused before anything is sent),
 * signs with this installation's key, POSTs to the peer's `/api/ctp/query`, returns the JSON answer.
 * ⚠️ Injected `deps` so it is testable without a network: { resolvePeer, signer, from, fetch }.
 */
async function ask(target, want, deps) {
  const d = deps || {};
  const resolvePeer =
    d.resolvePeer ||
    (async (nestedT) => {
      const A = require('./ctpaddress');
      /* ⚠️ the address is BUILT by ctpaddress.format, never joined here — a placeholder bridge id is enough to
       resolve the DOMAIN, which is all a question needs; tests/namespace fails any second "@" join */
      const r = await A.resolveAddress(A.format(nestedT.bridge_id || 'CB00000000', nestedT.domain));
      return r.ok && !r.local ? { installation_key: r.installation_key, endpoint: r.endpoint, domain: nestedT.domain } : null;
    });
  const peer = await resolvePeer(target);
  if (!peer || !peer.endpoint) return { ok: false, why: 'no installation we deal with answers for that domain' }; /* RAIL-140 (e) · Q19 */
  const from =
    d.from ||
    (await (async () => {
      const keys = require('./ctpkeys');
      return { installation_key: process.env.INSTALLATION_KEY || 'platform-0', population: 'live', can_sign: keys.status().can_sign };
    })());
  const signer = d.signer || require('./ctpkeys').signer();
  const q = sign(build(from, { installation_key: peer.installation_key, domain: peer.domain }, want), signer);
  if (!q.sealed.sig) return { ok: false, why: 'this installation cannot sign — nothing was asked' };
  /* the query door sits beside the deliver door on the same endpoint base */
  const url = String(peer.endpoint).replace(/\/deliver\/?$/, '') + '/query';
  const f = d.fetch || fetch;
  const ctl = new AbortController();
  /* ⚠️ a resolve is a ping; a CATALOGUE is not. tallytest has 10,441 products, and serialising the public view
     of that legitimately takes longer than a 10s ping allows — the first live pull timed out on exactly this.
     So the caller may set it, and a catalogue defaults higher than a resolve. A size cap / pagination is the
     real long-term answer and is noted in CTP-DESIGN §9.11. */
  const timeout = d.timeout || (want && want.want === 'catalogue' ? 30000 : 10000); /* a search passes its own: NET-39, 5 s per installation */
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await f(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(q),
      signal: ctl.signal,
      redirect: 'error'
    });
    let body = null;
    try {
      body = await res.json();
    } catch (e) {
      log.fellBack('ctpquery ask: failed — answered with nothing', e);
      body = null;
    }
    return farAnswer(res, want, body);
  } catch (e) {
    return unreachable(url, e);
  } finally {
    clearTimeout(timer);
  }
}

/** what a far end's answer is: our fixed refusal, or its body. A 200 catalogue that says no is a refusal too, so their words never travel as our why (NET-80, cb-api). */
function farAnswer(res, want, body) {
  const saidNo = want && want.want === 'catalogue' && body && body.ok !== undefined && body.ok !== true;
  if (!res.ok || !body || saidNo) return farRefusal(res.status, body);
  return Object.assign({ ok: true }, body);
}

/**
 * RAIL-140 (e) · Q19: a far end that refused, said in a fixed sentence. Its own words are QUOTED, not guessed at — in far_why,
 * a member of their own, never inside our sentence (the web still renders why through innerHTML at some sites).
 */
function farRefusal(status, body) {
  const farWhy = body && typeof body.why === 'string' ? body.why.slice(0, 300) : null;
  const sentence = body ? 'the far installation refused the question' : 'the far installation did not give an answer we can read';
  return { ok: false, why: sentence, status, far_why: farWhy };
}

/** RAIL-140 (e): the url and the error text are for our log; the sentence that travels is fixed. */
function unreachable(url, err) {
  log.fellBack('ctpquery ask: could not reach ' + url, err);
  const silent = err.name === 'AbortError'; /* timed_out is the FACT a reader asks for; the words are for a person and may change (NET-80) */
  return { ok: false, timed_out: silent, why: silent ? 'the far installation did not answer in time' : 'the far installation could not be reached' };
}

module.exports = { build, sign, open, digest, ask, SEALED, WANTS, NETWORK_WANTS, MAX_AGE_MS };
