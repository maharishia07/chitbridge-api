// OWNS      a person's sign-in on a device: listed, bound and revocable (open · renew · close · revokeDevice · deviceListed), and the count of legacy tokens
'use strict';
/**
 * lib/person-session.js — A PERSON SIGNED IN ON A DEVICE: listed, bound, revocable (M05, SPEC-iam-build §3.3/§3.4, D3, D14).
 * FLOW  sign-in door → issueToken → open (listed) → auth deviceListed per request → renew / close / revoke; legacy tokens counted here
 * CARD 18-identity-sign-in-and-access/sessions-and-devices
 *
 * Until M05 an owner's or an employee's token was a bare 7-day JWT: no jti, no listing, nothing the shop could take back
 * (REVIEW-signin-iam I6). A person session now carries `jti` + `device_id` and is alive only while its jti is LISTED under
 * its device in the shop's `identities.policy_flags.devices` — the same "a credential is as alive as its listing" rule a
 * key already lives by (middleware/auth.js keyListed). No table, no SQL: `policy_flags` is already the home of `api_keys`
 * and `counters` (D14). docs/FIELDS.md has the entry.
 *
 *   policy_flags.devices[device_id] = { label, kind, by, first_seen, seen, ua, revoked_at?, revoked_by?,
 *                                       sessions: [{ jti, iat, exp, surface, by, renewed_from? }] }
 *
 * ⭐ LIFE (D3, the owner 2026-10-07): surface 'till' (a phone at the counter) 30 days, every other surface 7 days.
 *
 * ⚠️⚠️ ONLY A DEVICE THAT NAMED ITSELF GETS A SESSION. A session token is bound: every request must carry
 * `X-Device-Id` equal to the token's device_id. A client that never sent a device id at sign-in will not send the header
 * afterwards either — so binding it would turn every one of its requests into a 401. Today's pages send none, so they keep
 * getting today's token (legacy: no jti, unlisted, honoured until its own exp). The person door (M06) and the phone (M08)
 * send `device_id`; from then on a sign-in is a session.
 *
 * ⚠️ REVOCATION REACHES EVERY SERVER WITHIN 60 s. The answer for a jti is cached per process for CACHE_MS (60 s), exactly
 * as _keyCache does for keys. A revoke on THIS process forgets the jti at once; another process sees it when its cache
 * entry ages out — and an entry is never older than 60 s, so a revoked jti is refused within 60 s everywhere.
 * tests/person-session.test.cjs proves the bound with a fake clock (setClock).
 *
 * ⚠️ EVERY WRITE LOCKS THE ROW (FOR UPDATE) AND WRITES ONLY `devices` (jsonb_set) — the routes/keys.js mint() lesson: a
 * whole-object write from a stale read erases a concurrent writer's change. Two phones signing in at the same moment both
 * stay listed; sign-in on device B never touches device A.
 
 * CALLED BY lib/identity-auth.js, lib/signin-events.js, routes/actors.js, routes/signin.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
 */
const crypto = require('crypto');
const { boundRead } = require('./bound-read'); // SEC-185: the shop's identities row is read under its own binding

const DAY = 86400;
const LIFE = { till: 30 * DAY }; // seconds, by surface; anything else → DEFAULT_LIFE
const DEFAULT_LIFE = 7 * DAY;
/* M5 (VERIFY-GF-MONEY-SECURITY): a session chain has an ABSOLUTE life from its first sign-in (`born`); renewing never stretches it (ASVS V3.3.2 re-authentication) */
const ABSOLUTE_LIFE = { till: 90 * DAY }; // seconds, by surface; anything else → DEFAULT_ABSOLUTE_LIFE
const DEFAULT_ABSOLUTE_LIFE = 30 * DAY;
const absoluteLifeOf = (surface) => ABSOLUTE_LIFE[surfaceOf(surface)] || DEFAULT_ABSOLUTE_LIFE;
const CACHE_MS = 60000; // ⚠️ the revocation bound — never raise it above 60 s
const RENEW_REPLAY_S = 60; // a renew repeated within 60 s answers the same new session (idempotent)
const MAX_SESSIONS_PER_DEVICE = 10; // two or three people share a counter phone; ten is generous, and bounds the jsonb

let _now = () => Date.now();
/** tests only — a fake clock for the 60 s proof */
function setClock(fn) {
  _now = typeof fn === 'function' ? fn : () => Date.now();
}
const nowS = () => Math.floor(_now() / 1000);

/** a device id the page made (localStorage.cb_device_id): 8–80 of [A-Za-z0-9_.:-]; anything else is not a device id */
function deviceIdOf(v) {
  const s = v == null ? '' : String(v).trim();
  /* ⚠️ a device id becomes an object key in policy_flags.devices — never one that reaches Object.prototype */
  if (/^(__proto__|constructor|prototype)$/.test(s)) return null;
  return /^[A-Za-z0-9_.:-]{8,80}$/.test(s) ? s : null;
}
/** the surface the sign-in came from — a short lower-case word, else 'web' */
function surfaceOf(v) {
  const s = v == null ? '' : String(v).trim().toLowerCase();
  return /^[a-z]{2,16}$/.test(s) ? s : 'web';
}
/** D3 — how long a session on this surface lives, in seconds */
function lifeOf(surface) {
  return LIFE[surfaceOf(surface)] || DEFAULT_LIFE;
}
/** the shop slot a person's devices are listed under — the business, never the employee's own row */
function shopOf(identity) {
  const i = identity || {};
  return i.parent_entity_id || i.identity_id || null;
}

/**
 * deviceOfSignin(req) → { device_id, surface, ua } — what a sign-in door hands issueToken(). The device id comes from the
 * body (`device_id`) or the X-Device-Id header; a door that has neither gets device_id null → today's legacy token.
 */
function deviceOfSignin(req) {
  const b = (req && req.body) || {},
    h = (req && req.headers) || {};
  return {
    device_id: deviceIdOf(b.device_id) || deviceIdOf(h['x-device-id']),
    surface: surfaceOf(b.surface),
    ua: String(h['user-agent'] || '').slice(0, 160) || null
  };
}

/* ── the read side: is this jti alive? ─────────────────────────────────────────────────────────────────────────── */
const _cache = new Map(); // jti → { v: verdict, at }
function forget(jti) {
  _cache.delete(String(jti));
}

/**
 * verdictOf(devices, device_id, jti) → { ok:true, surface, counter } | { ok:false, code } — pure, the rule in one place.
 *   DEVICE_REVOKED   the owner removed this device (revoked_at), whatever sessions it lists
 *   SESSION_EXPIRED  the jti is not listed under this device (logout, revoke, renew, or never listed)
 * A jti that was RENEWED in the last 60 s also carries `renewed_to` — auth admits it to POST /api/signin/renew ONLY, so a
 * renew whose answer was lost can be repeated and gets the same new session (idempotent), while every other route
 * refuses the old token at once.
 */
function verdictOf(devices, device_id, jti) {
  const device = devices && Object.prototype.hasOwnProperty.call(devices, device_id) ? devices[device_id] : null;
  if (device && device.revoked_at) return { ok: false, code: 'DEVICE_REVOKED' };
  const s = device && Array.isArray(device.sessions) ? device.sessions.find((x) => x && String(x.jti) === String(jti)) : null;
  if (!s) {
    const t = nowS();
    const next = device && Array.isArray(device.sessions) ? device.sessions.find((x) => x && x.renewed_from === String(jti) && t - Number(x.iat) <= RENEW_REPLAY_S) : null;
    return next ? { ok: false, code: 'SESSION_EXPIRED', renewed_to: next.jti } : { ok: false, code: 'SESSION_EXPIRED' };
  }
  return { ok: true, surface: s.surface || null, counter: (device.till && device.till.prefix) || null };
}

/**
 * deviceListed(query, shop, device_id, jti) → verdict. One read of the shop's policy_flags per jti per 60 s.
 * ⚠️ A DATABASE FAULT THROWS (auth answers 500 "our fault") — it is never reported as "your session ended", which would
 * sign a person out over our outage.
 */
async function deviceListed(query, shop, device_id, jti) {
  const c = _cache.get(String(jti));
  if (c && _now() - c.at < CACHE_MS) return c.v;
  const r = await boundRead(query, shop, 'SELECT policy_flags FROM identities WHERE identity_id = $1', [shop]);
  const pf = (r.rows[0] && r.rows[0].policy_flags) || {};
  const v = verdictOf(pf.devices || {}, device_id, jti);
  _cache.set(String(jti), { v, at: _now() });
  return v;
}

/** SEC-185: the shop's identities row opens under its own binding; inside a bare transaction the binding is SET LOCAL, so it ends with the commit and cannot reach another request */
const bindShop = (db, shop) => db.query("SELECT set_config('app.current_entity', $1, true)", [String(shop)]);

/* ── the write side: one locked read, one jsonb_set of `devices` ──────────────────────────────────────────────── */
async function edit(withTransaction, shop, fn) {
  return withTransaction(async (db) => {
    await bindShop(db, shop);
    const found = await db.query('SELECT policy_flags FROM identities WHERE identity_id = $1 FOR UPDATE', [shop]);
    if (!found.rows[0]) throw Object.assign(new Error('shop not found'), { status: 404 });
    const policyFlags = found.rows[0].policy_flags || {};
    const devices = policyFlags.devices && typeof policyFlags.devices === 'object' && !Array.isArray(policyFlags.devices) ? policyFlags.devices : {};
    const out = fn(devices);
    if (out && out.unchanged) return out;
    await require('./policy').patchKey(db, shop, ['devices'], devices); /* T2-POLICY: the one writer */
    return out;
  });
}
const live = (sessions, t) => (Array.isArray(sessions) ? sessions : []).filter((item) => item && item.jti && !(Number(item.exp) <= t));
const iso = (s) => new Date(s * 1000).toISOString();

/** newSession(opts, asked, knownDevice, nowSecs) → the session row to list: its surface (`asked`, or web when 'till' is claimed on a device with no till pairing), jti, expiry and `born`; throws SESSION_EXPIRED past the absolute life */
function newSession(opts, asked, knownDevice, nowSecs) {
  /* M5: 'till' is self-asserted by the caller; it is honoured only on a device that holds a till pairing (lib/api-keys.js writes devices[d].till) */
  const paired = !!(knownDevice && knownDevice.till);
  const surface = asked === 'till' && !paired ? 'web' : asked;
  /* S6: a legacy token carries its own first-issue time; the chain keeps it as `born`, so a legacy token cannot restart the absolute life (never later than now) */
  const born = Number(opts.born) > 0 && Number(opts.born) <= nowSecs ? Number(opts.born) : nowSecs;
  if (nowSecs - born > absoluteLifeOf(surface)) throw Object.assign(new Error('Sign in to continue.'), { status: 401, code: 'SESSION_EXPIRED' });
  const sess = { jti: crypto.randomUUID(), iat: nowSecs, exp: Math.min(nowSecs + lifeOf(surface), born + absoluteLifeOf(surface)), surface, by: opts.by || null, born };
  if (opts.renewed_from) sess.renewed_from = String(opts.renewed_from);
  return sess;
}

/**
 * open(withTransaction, shop, { device_id, surface, by, ua, label, kind, renewed_from? }) → { jti, iat, exp, surface, device_id }
 * Lists a new session under the device (made on first sign-in). Expired sessions on that device are dropped on the way.
 * ⚠️ A REVOKED DEVICE STAYS REVOKED: throws { status:403, code:'DEVICE_REVOKED' } — only the owner can let it back.
 */
async function open(withTransaction, shop, o) {
  const device_id = deviceIdOf(o && o.device_id);
  if (!device_id) throw Object.assign(new Error('device_id is required'), { status: 400, code: 'NO_DEVICE' });
  const asked = surfaceOf(o.surface),
    t = nowS();
  return edit(withTransaction, shop, (devices) => {
    const sess = newSession(o, asked, devices[device_id], t);
    const surface = sess.surface;
    const device = devices[device_id] || { label: null, kind: surface === 'till' ? 'till' : 'web', by: o.by || null, first_seen: iso(t), sessions: [] };
    if (device.revoked_at) throw Object.assign(new Error('The shop removed this device. Ask the owner.'), { status: 403, code: 'DEVICE_REVOKED' });
    device.sessions = live(device.sessions, t).concat([sess]).slice(-MAX_SESSIONS_PER_DEVICE);
    device.seen = iso(t);
    if (o.ua) device.ua = String(o.ua).slice(0, 160);
    if (o.label && !device.label) device.label = String(o.label).slice(0, 60);
    devices[device_id] = device;
    return { jti: sess.jti, iat: sess.iat, exp: sess.exp, surface, device_id };
  });
}

/**
 * close(withTransaction, shop, device_id, jti) → { removed } — logout, or a revoke of one session. Idempotent.
 * When device_id is null the jti is looked for under every device (an owner revoking a jti from the list).
 */
async function close(withTransaction, shop, device_id, jti) {
  const out = await edit(withTransaction, shop, (devices) => {
    let removed = false;
    for (const id of Object.keys(devices)) {
      if (device_id && id !== device_id) continue;
      const device = devices[id];
      const before = Array.isArray(device.sessions) ? device.sessions.length : 0;
      device.sessions = (device.sessions || []).filter((item) => !(item && String(item.jti) === String(jti)));
      if (device.sessions.length !== before) removed = true;
    }
    return removed ? { removed } : { removed, unchanged: true };
  });
  forget(jti);
  return { removed: !!out.removed };
}

/**
 * renew(withTransaction, shop, device_id, jti, by) → the new session; the old jti is forgotten in the same write.
 * ⭐ IDEMPOTENT WITHIN 60 s: a renew repeated with the OLD jti (a retry whose answer was lost) answers the session that
 * renew already made, instead of failing — so a lost reply never signs a phone out.
 */
async function renew(withTransaction, shop, device_id, jti, by) {
  const t = nowS();
  const out = await edit(withTransaction, shop, (devices) => {
    const device = devices[device_id];
    if (!device || device.revoked_at) throw Object.assign(new Error('The shop removed this device. Ask the owner.'), { status: 401, code: 'DEVICE_REVOKED' });
    const list = live(device.sessions, t);
    const again = list.find((item) => item.renewed_from === String(jti) && t - Number(item.iat) <= RENEW_REPLAY_S);
    if (again) return { unchanged: true, sess: again };
    const old = list.find((item) => String(item.jti) === String(jti));
    if (!old) throw Object.assign(new Error('Sign in to continue.'), { status: 401, code: 'SESSION_EXPIRED' });
    const born = Number(old.born || old.iat) || t;
    if (t - born > absoluteLifeOf(old.surface)) throw Object.assign(new Error('Sign in to continue.'), { status: 401, code: 'SESSION_EXPIRED' });
    const sess = { jti: crypto.randomUUID(), iat: t, exp: Math.min(t + lifeOf(old.surface), born + absoluteLifeOf(old.surface)), surface: old.surface, by: by || old.by || null, renewed_from: String(jti), born };
    device.sessions = list
      .filter((item) => item !== old)
      .concat([sess])
      .slice(-MAX_SESSIONS_PER_DEVICE);
    device.seen = iso(t);
    return { sess };
  });
  forget(jti);
  const s = out.sess;
  return { jti: s.jti, iat: s.iat, exp: s.exp, surface: s.surface, device_id };
}

/** revokeDevice(withTransaction, shop, device_id, by) → { revoked } — the owner removes a device: every session on it ends */
async function revokeDevice(withTransaction, shop, device_id, by) {
  const out = await edit(withTransaction, shop, (devices) => {
    const device = devices[device_id];
    if (!device) return { revoked: false, unchanged: true };
    const jtis = (device.sessions || []).map((item) => item && item.jti).filter(Boolean);
    device.revoked_at = iso(nowS());
    device.revoked_by = by || null;
    device.sessions = [];
    return { revoked: true, jtis };
  });
  /* forgotten AFTER the write commits — forgetting first would let a request in between re-cache the old answer */
  (out.jtis || []).forEach(forget);
  return { revoked: !!out.revoked };
}

/**
 * closeBy(withTransaction, shop, person) → { ended, jtis } — PEOPLE-SRV1 (G4): a person switched off or removed is signed out
 * of EVERY phone and browser of the shop: each session they opened (`by`) is unlisted, on every device, in one locked write.
 * The device itself stays (a shared counter phone keeps its other people and its counter number). Before this the sessions
 * stayed listed — auth refused them only while the person was off, so switching them back on brought every old phone back.
 * Pass `(fn) => fn(client)` as withTransaction to run inside a caller's own transaction; that caller forgets `jtis` again
 * after its COMMIT (a request in between may have re-cached the old answer).
 */
async function closeBy(withTransaction, shop, person) {
  const who = String(person || '');
  if (!who) return { ended: 0, jtis: [] };
  const out = await edit(withTransaction, shop, (devices) => {
    const jtis = [];
    for (const id of Object.keys(devices)) {
      const device = devices[id];
      if (!device || !Array.isArray(device.sessions)) continue;
      device.sessions = device.sessions.filter((item) => {
        const mine = !!(item && String(item.by || '') === who);
        if (mine && item.jti) jtis.push(String(item.jti));
        return !mine;
      });
    }
    return jtis.length ? { jtis } : { jtis, unchanged: true };
  });
  out.jtis.forEach(forget);
  return { ended: out.jtis.length, jtis: out.jtis };
}


/* ── ⭐ SEC-157 · A LEGACY TOKEN (no jti) CAN BE SIGNED OUT: the shop keeps a short list of ended tokens by hash until their own exp ────
 * A token with no jti has no listing to remove, so logout answered 200 and the same token went on reading (the tester-code sign-in
 * mints one). The logout now writes the token's SHA-256 (first 32 hex, never the token) and its exp under policy_flags.ended_tokens;
 * auth refuses a legacy token found there 401 SESSION_EXPIRED, with the same 60 s bound as a listed session (a sign-out on THIS process
 * is seen at once: the logout forgets the cache entry). Entries are pruned by their own exp only (a legacy token lives at most 7 days, so the list holds a week of sign-outs): never cut by count, which could bring a live token back. policy_flags.ended_tokens is
 * internal state, not a flag (docs/FIELDS.md entry). */
const ENDED_KEY = 'ended_tokens';
const _ended = new Map(); // token hash → { ended: bool, at } — cached CACHE_MS, as a listed jti is
const ENDED_CACHE_MAX = 2000; // the cache holds at most this many hashes: expired entries go first, then the oldest, so a flood of random tokens cannot grow it without end
/** remember(hash, ended) — one cached answer, the map kept to ENDED_CACHE_MAX */
function remember(hash, ended) {
  if (_ended.size >= ENDED_CACHE_MAX) {
    for (const [key, held] of _ended) if (_now() - held.at >= CACHE_MS) _ended.delete(key);
    while (_ended.size >= ENDED_CACHE_MAX) _ended.delete(_ended.keys().next().value);
  }
  _ended.set(hash, { ended, at: _now() });
}
const tokenHash = (token) => crypto.createHash('sha256').update(String(token || '')).digest('hex').slice(0, 32);
const endedList = (flags) => (Array.isArray(flags && flags[ENDED_KEY]) ? flags[ENDED_KEY] : []).filter((item) => item && item.h && Number(item.exp) > nowS());

/** endLegacy(withTransaction, shop, token, exp) → { removed } — the token is refused from now on, until its own exp (removed:false: no such shop row, nothing to keep a list on) */
async function endLegacy(withTransaction, shop, token, expiresAt) {
  const hash = tokenHash(token);
  const kept = await withTransaction(async (db) => {
    await bindShop(db, shop);
    const shopRow = await db.query('SELECT policy_flags FROM identities WHERE identity_id = $1 FOR UPDATE', [shop]);
    if (!shopRow.rows[0]) return false;
    const list = endedList(shopRow.rows[0].policy_flags).filter((item) => item.h !== hash);
    list.push({ h: hash, exp: Number(expiresAt) || nowS() + DEFAULT_LIFE });
    await require('./policy').patchKey(db, shop, [ENDED_KEY], list);
    return true;
  });
  _ended.delete(hash); /* forgotten like a closed jti: the next request on this process re-reads the list at once (another process sees it within CACHE_MS) */
  return { removed: kept };
}

/** legacyEnded(query, shop, token) → true when this no-jti token was signed out. One read per token per 60 s; an ended token stays ended in the cache. */
async function legacyEnded(query, shop, token) {
  const hash = tokenHash(token);
  const held = _ended.get(hash);
  if (held && _now() - held.at < CACHE_MS) return held.ended;
  const shopRow = await boundRead(query, shop, 'SELECT policy_flags FROM identities WHERE identity_id = $1', [shop]);
  const ended = endedList(shopRow.rows[0] && shopRow.rows[0].policy_flags).some((item) => item.h === hash);
  remember(hash, ended);
  return ended;
}

/* ── ⭐ K-SEC PR A · LEGACY TOKENS (no jti): COUNTED NOW, REFUSED ONLY WHEN THE OWNER SAYS SO ─────────────────────────────
 * A legacy token is a 7-day JWT with no jti: unlisted, not revocable. The refusal is ready but OFF: it turns on only when the
 * Railway variable LEGACY_TOKEN_REFUSE is '1' (or 'true'), which Athi sets after 7 days of zero legacy mints in /health.
 * Until then every legacy token passes exactly as before. Counts are per process since boot (no table): /health reads them.
 *   minted           person (entity/actor) tokens issued without a session — a door that sent no device id
 *   customer_minted  storefront customer tokens (exempt from the refusal for now — Athi to confirm), counted apart
 *   used             requests that arrived on a person legacy token
 *   refused          requests refused because the flag was on
 * CALLED BY lib/identity-auth.js issueToken (mints), middleware/auth.js (use, refusal), server.js /health (counts) */
const LEGACY_FLAG = 'LEGACY_TOKEN_REFUSE';
const _legacy = { minted: 0, customer_minted: 0, used: 0, refused: 0 };
/** is the owner refusing legacy person tokens? Read per call so a test (or a restart with the variable) changes it at once */
function refusingLegacy() {
  return /^(1|true)$/i.test(String(process.env[LEGACY_FLAG] || '').trim());
}
/** noteLegacyMint(identity_type, reason) — one count and one log line per legacy token issued */
function noteLegacyMint(identity_type, reason) {
  const customer = identity_type === 'customer';
  _legacy[customer ? 'customer_minted' : 'minted'] += 1;
  require('./logger').info('legacy token issued', { identity_type: identity_type || null, why: reason || null });
}
/** noteLegacyUse(refused) — a request on a person legacy token; refused = the flag turned it away */
function noteLegacyUse(refused) {
  _legacy[refused ? 'refused' : 'used'] += 1;
}
/** legacyCounts() → a copy of the counts and whether the refusal is on — what /health shows */
function legacyCounts() {
  return Object.assign({ refusing: refusingLegacy() }, _legacy);
}

/** devicesOf(query, shop) → the listing as stored ({} when none) */
async function devicesOf(query, shop) {
  const r = await boundRead(query, shop, 'SELECT policy_flags FROM identities WHERE identity_id = $1', [shop]);
  const pf = (r.rows[0] && r.rows[0].policy_flags) || {};
  return pf.devices && typeof pf.devices === 'object' && !Array.isArray(pf.devices) ? pf.devices : {};
}

module.exports = {
  deviceIdOf,
  surfaceOf,
  lifeOf,
  shopOf,
  deviceOfSignin,
  verdictOf,
  deviceListed,
  forget,
  open,
  close,
  renew,
  revokeDevice,
  closeBy,
  endLegacy,
  legacyEnded,
  endedCacheSize: () => _ended.size,
  devicesOf,
  refusingLegacy,
  noteLegacyMint,
  noteLegacyUse,
  legacyCounts,
  LEGACY_FLAG,
  setClock,
  CACHE_MS,
  LIFE,
  ABSOLUTE_LIFE,
  DEFAULT_ABSOLUTE_LIFE,
  absoluteLifeOf,
  DEFAULT_LIFE
};
