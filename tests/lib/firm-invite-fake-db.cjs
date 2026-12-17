'use strict';
/**
 * tests/lib/firm-invite-fake-db.cjs — a stand-in for the firm_invite table and its two ops doors, for tests that must not need a database.
 * OWNS      fakeInviteDb({ missing? }) → { query, rows, clock } : the SAME rules as migrations/b944_firm_invite.sql (fixed windows 1 day / 7 days, both caps count cancelled and undelivered rows, the address cap spans every business, the purge cuts at 8 days, a row is visible to its own business only)
 * CALLED BY tests/firm-invite-table.test.cjs · tests/firm-connect-1138.test.cjs
 * NOTE      this proves the JS (what the lib sends, how it reads the answer); the SQL itself is proved on a real Postgres by tests/firm-invite-table.realstack.cjs.
 */
const crypto = require('crypto');

const DAY_MS = 24 * 3600 * 1000;
const WEEK_MS = 7 * DAY_MS;
const PURGE_MS = 8 * DAY_MS;
const missingError = () => Object.assign(new Error('relation "firm_invite" does not exist'), { code: '42P01' });

function fakeInviteDb({ missing = false } = {}) {
  const rows = [];
  const clock = { now: Date.now() };
  const inviter = { name: 'Rao <b>Stores</b>', user_id: 'rao-stores', bridge_id: 'CBRAO1' };
  const since = (span) => clock.now - span;
  const claim = ([entity, hash, hint, perBusiness, perAddress]) => {
    if (rows.filter((r) => r.entity_id === entity && r.sent_at >= since(DAY_MS)).length >= perBusiness) return { rows: [{ invite_id: null, refused: 'business' }] };
    if (rows.filter((r) => r.address_hash === hash && r.sent_at >= since(WEEK_MS)).length >= perAddress) return { rows: [{ invite_id: null, refused: 'address' }] };
    const row = { invite_id: crypto.randomUUID(), entity_id: entity, address_hash: hash, address_hint: hint, sent_at: clock.now, delivered: false, cancelled_at: null };
    rows.push(row);
    return { rows: [Object.assign({ invite_id: row.invite_id, refused: null }, inviter)] };
  };
  const finish = ([inviteId, delivered], purges) => {
    const row = rows.find((r) => r.invite_id === inviteId);
    if (row) row.delivered = delivered;
    if (purges) for (let i = rows.length - 1; i >= 0; i--) if (rows[i].sent_at < since(PURGE_MS)) rows.splice(i, 1);
    return { rows: [{ marked: row ? 1 : 0, purged: 0 }] };
  };
  const list = ([entity, from], sql) => ({ rows: rows.filter((r) => r.entity_id === entity && (!sql.includes('AND delivered') || r.delivered) && (!sql.includes('cancelled_at IS NULL') || !r.cancelled_at) && r.sent_at >= from.getTime()).sort((a, b) => b.sent_at - a.sent_at).map((r) => ({ invite_id: r.invite_id, hint: r.address_hint, sent_at: new Date(r.sent_at).toISOString() })) });
  const cancel = ([inviteId, entity, at], sql) => {
    const row = rows.find((r) => r.invite_id === inviteId && (!sql.includes('entity_id = $2') || r.entity_id === entity) && (!sql.includes('cancelled_at IS NULL') || !r.cancelled_at));
    if (row) row.cancelled_at = at.getTime();
    return { rows: row ? [{ invite_id: inviteId }] : [] };
  };
  const query = async (sql, params) => {
    if (missing) throw missingError();
    if (sql.includes('ops.firm_invite_claim')) return claim(params);
    if (sql.includes('UPDATE firm_invite SET delivered')) return finish(params, sql.includes('ops.firm_invite_purge()'));
    if (sql.startsWith('SELECT invite_id, address_hint')) return list(params, sql);
    if (sql.startsWith('UPDATE firm_invite SET cancelled_at')) return cancel(params, sql);
    throw new Error('fakeInviteDb: a statement it does not know: ' + sql.slice(0, 60));
  };
  return { query, rows, clock };
}
module.exports = { fakeInviteDb, DAY_MS, WEEK_MS };
