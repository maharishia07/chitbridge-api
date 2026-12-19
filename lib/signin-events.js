// OWNS      the sign-in log writer: signin_events rows (b282), the ACTIONS / METHODS lists that mirror the migration's CHECK, and flush()
// FLOW      route calls record(ev) without awaiting ──▶ write(ev) inside withEntity ──▶ signin_events row; a lost row is logged (once per window if the table is absent), never thrown
// CARD      18-identity-sign-in-and-access/sign-in
'use strict';
/**
 * lib/signin-events.js — the sign-in log writer (b282 `signin_events`, M06, SPEC-iam-build §b282, decision D11).
 *
 * Modelled on lib/access-events.js record() — a failed write NEVER fails the sign-in — but, unlike it was at first, NEVER
 * SILENT: every lost row is said with log.error('signin_events', { code }).
 *
 * ⚠️ b282 MAY NOT BE APPLIED YET (the owner runs migrations; code deploys first). An absent table (42P01) is logged ONCE per
 *   window (WINDOW_MS) with the number of rows lost since the last line — loud enough to be seen, not one line per
 *   sign-in. Any other failure (an RLS refusal 42501, a dead connection) is logged every time: that is a real lost row.
 * ⚠️ NO VALUE OUTSIDE THE b282 CHECK LISTS IS EVER SENT (IAM §30: a writer that cannot fail loudly must not be handed
 *   something it will fail at). ACTIONS / METHODS below ARE the migration's lists — tests/signin-routes.test.cjs reads
 *   migrations/b282_signin_events.sql and compares. A new value means widening the CHECK in the same PR.
 * ⭐ FIRE AND FORGET. A route calls record() without awaiting it: the row costs the person no round trip, and record()
 *   never rejects. flush() waits for the rows in flight (tests; a graceful shutdown).
 * ⭐ RLS WITH (b282 policy on app.current_entity): the INSERT runs inside withEntity(entity_id), so it files under the shop.
 *   An attempt with no shop (an unknown id) has no row here — the request log (res.locals.code NO_ACCOUNT) carries it.
 
 * CALLED BY routes/signin.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
 */
const netModule = require('net');
const log = require('./logger');

const ACTIONS = ['ask', 'in', 'fail', 'locked', 'renew', 'out', 'revoke', 'link', 'unlink', 'device_new', 'device_revoke'];
const METHODS = ['otp', 'pin', 'passkey', 'google', 'apple', 'microsoft', 'key'];
const WINDOW_MS = 10 * 60 * 1000;
const COLS = ['entity_id', 'identity_id', 'action', 'method', 'device_id', 'jti', 'ip', 'ua', 'code', 'surface'];

let _noHash = false; // 42703: b880 (signin_events.subject_hash) is not applied, so rows are written without that column
let _missing = { at: 0, lost: 0 }; // 42P01: when it was last said, and how many rows were lost since
const _pending = new Set();

function refuse(why, ev) {
  log.error('signin_events', { code: 'NOT_WRITTEN', why, action: ev && ev.action, method: ev && ev.method });
  return { written: false, code: 'NOT_WRITTEN', why };
}

/** a text cut to the column's length, or null when there is none */
const cutText = (value, max) => (value ? String(value).slice(0, max) : null);

/** the event as the signin_events row stores it: every field cut to its column, the address and the subject hash only when well-formed */
function rowOf(e) {
  return {
    entity_id: e.entity_id,
    identity_id: e.identity_id || null,
    action: e.action,
    method: e.method || null,
    device_id: cutText(e.device_id, 80),
    jti: e.jti || null,
    ip: e.ip && netModule.isIP(String(e.ip)) ? String(e.ip) : null, // inet: an unparseable address is null, never an error
    ua: cutText(e.ua, 160),
    code: cutText(e.code, 60),
    surface: cutText(e.surface, 20),
    subject_hash: /^[0-9a-f]{64}$/.test(String(e.subject_hash || '')) ? String(e.subject_hash) : null // SEC-112 (b880): the keyed hash of a provider subject, never the subject
  };
}

/** one INSERT of the row's `cols`, as the entity (RLS) */
function insertRow(row, cols) {
  const { withEntity } = require('../db');
  return withEntity(row.entity_id, (db) =>
    db.query(
      `INSERT INTO signin_events (${cols.join(', ')}) VALUES (${cols.map((_, index) => '$' + (index + 1)).join(', ')})`,
      cols.map((item) => row[item])
    )
  );
}

/** write the row; the hash column only when there is a hash and b880 is applied (42703 on the first try: write without it, and stop trying) */
async function insertWithHash(row) {
  const withHash = !_noHash && row.subject_hash;
  try {
    await insertRow(row, withHash ? COLS.concat(['subject_hash']) : COLS);
  } catch (first) {
    if (!(withHash && first && first.code === '42703')) throw first;
    _noHash = true; // b880 is not run: the row is written without the hash (optional evidence), and the writer stops trying
    await insertRow(row, COLS);
  }
}

/** a failed write is said, never thrown: b282 missing is said once a window with the rows lost since; anything else each time */
function sayWriteFailed(err, row) {
  const code = (err && err.code) || 'UNKNOWN';
  if (code === '42P01') {
    _missing.lost++;
    const now = Date.now();
    if (!_missing.at || now - _missing.at >= WINDOW_MS) {
      log.error('signin_events', {
        code,
        why: 'b282 not applied — sign-in rows are being lost; sign-in itself is unaffected',
        lost_since_last_line: _missing.lost,
        window_min: WINDOW_MS / 60000
      });
      _missing = { at: now, lost: 0 };
    }
  } else {
    log.error('signin_events', { code, why: (err && err.message) || String(err), action: row.action });
  }
  return code;
}

/** write(ev) → { written: true } or { written: false, code }: validated against the b282 CHECKs, never throws */
async function write(event) {
  const e = event || {};
  if (!e.entity_id) return refuse('no entity_id (NOT NULL)', e);
  if (!ACTIONS.includes(e.action)) return refuse('action outside the b282 CHECK: ' + e.action, e);
  if (e.method != null && !METHODS.includes(e.method)) return refuse('method outside the b282 CHECK: ' + e.method, e);
  const row = rowOf(e);
  try {
    await insertWithHash(row);
    return { written: true };
  } catch (err) {
    return { written: false, code: sayWriteFailed(err, row) };
  }
}

/** record(ev) → Promise<{ written, code? }> — never rejects; call it without await from a route */
function record(ev) {
  const p = write(ev).catch((err) => {
    log.error('signin_events', { code: 'WRITER_THREW', why: String(err && err.message) });
    return { written: false };
  });
  _pending.add(p);
  p.then(() => _pending.delete(p));
  return p;
}
async function flush() {
  while (_pending.size) await Promise.all(Array.from(_pending));
}

/** the request half of a row: device, surface, ua, ip — read the same way the sign-in door reads them */
function fromRequest(req) {
  const h = (req && req.headers) || {},
    b = (req && req.body) || {};
  const sessions = require('./person-session');
  const d = sessions.deviceOfSignin(req);
  const ip = require('./client-ip').clientIp(req); /* M8: the trusted-proxy rule, never the caller-typed left end of X-Forwarded-For */
  return { device_id: d.device_id || null, surface: d.surface || (typeof b.surface === 'string' ? b.surface : null), ua: d.ua, ip };
}

module.exports = {
  record,
  flush,
  fromRequest,
  ACTIONS,
  METHODS,
  WINDOW_MS,
  _resetWindow: () => {
    _missing = { at: 0, lost: 0 };
  }
};
