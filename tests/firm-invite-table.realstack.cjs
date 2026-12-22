'use strict';
/**
 * tests/firm-invite-table.realstack.cjs — the firm_invite table (b944) on a REAL Postgres as cb_app: the SQL half of tests/firm-invite-table.test.cjs.
 *
 * OWNS      the proof, against the real table and the two ops doors, that: a send makes ONE row and the list shows it · the caps live in the TABLE (a second, fresh copy of the lib refuses the address: a restart changes nothing) ·
 *           the address cap spans businesses · a CANCELLED row still counts · ANOTHER BUSINESS cannot read the row (RLS: 0 rows), cannot cancel it (404) and cannot UPDATE or DELETE it · cb_app can neither INSERT nor DELETE directly ·
 *           two sends AT ONCE for one address: exactly one passes (the lock) · a row older than 8 days is PURGED by the next send and a younger one is not · the stored hash is not the address
 * HAND-COMPUTED  A invites p@example.com: A.list = 1, B.list = 0, B reads firm_invite directly: 0 rows. B invites p@example.com: INVITE_LIMIT. A cancels: list 0, A invites again: INVITE_LIMIT. Two at once for q@example.com: 1 sent, 1 INVITE_LIMIT.
 *           A row made 9 days old (admin) is gone after A's next send; one made 5 days old stays.
 * CALLED BY CI integration job / sit-realstack.sh. Run: DATABASE_URL=postgres://cb_app:...@<host>/<db> ADMIN_DATABASE_URL=postgres://postgres:...@<same host>/<same db> node tests/firm-invite-table.realstack.cjs
 * CARD      04-network/connections-and-invitations
 */
const url = process.env.DATABASE_URL || '';
const ADMIN = process.env.ADMIN_DATABASE_URL || process.env.CB_OWNER_DB_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const roleOf = (u) => { const p = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(u || ''); return p && ALLOWED_HOSTS.test(p[2]) ? p[1] : null; };
if (roleOf(url) !== 'cb_app' || !roleOf(ADMIN)) { console.error('REFUSED: needs DATABASE_URL as cb_app and ADMIN_DATABASE_URL (postgres role) on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'error';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'firm_invite_table_secret_at_least_32_chars_pad';
process.env.FIRM_INVITE_HMAC_KEY = process.env.FIRM_INVITE_HMAC_KEY || 'firm_invite_hmac_test_key_at_least_32_chars_pad';
const path = require('path');
const fs = require('fs');
const API = path.join(__dirname, '..');
const { query } = require(path.join(API, 'db'));
const LIB = path.join(API, 'lib', 'firm-invite.js');
/** a FRESH copy of the lib (as after a restart or on a second instance) */
const freshLib = () => { delete require.cache[require.resolve(LIB)]; return require(LIB); };

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 400) : '')); } };
const RUN = 'fi' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const made = [];
const rejects = (promise) => promise.then(() => null, (e) => e);
const mail = { sendEmail: async () => ({ delivered: true }) };
const address = (tag) => tag + '.' + RUN + '@example.com';

async function adminRun(sql, params) {
  const { Client } = require('pg');
  const client = new Client({ connectionString: ADMIN });
  await client.connect();
  try { return await client.query(sql, params); } finally { await client.end(); }
}
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(
    "INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id",
    [bridgeId, 'FIRMINVITE ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  made.push(identity.identity_id);
  return { tag, id: identity.identity_id };
}
const send = (who, to) => freshLib().sendFirmInvite({ entityId: who.id, email: to, deps: mail });
const waiting = (who) => freshLib().waitingInvites(who.id);
/** what this business can see of the table through its own binding */
const visibleRows = async (who) => (await query.as(who.id, 'SELECT invite_id FROM firm_invite', [])).rows.length;
const code = async (promise) => { const e = await rejects(promise); return e ? e.code : null; };

async function main() {
  /* the throwaway database is built from migrations/ and already holds b944; the migration's CREATE TABLE is not repeatable, so apply it only on a database that lacks the table */
  if (!(await adminRun("SELECT to_regclass('public.firm_invite') AS t")).rows[0].t) await adminRun(fs.readFileSync(path.join(API, 'migrations', 'b944_firm_invite.sql'), 'utf8'));
  const A = await business('a'), B = await business('b');
  const first = await send(A, address('p'));
  const mine = await waiting(A);
  ok('1 a send makes ONE row and the owner\'s list shows it with a masked hint', first.sent === true && mine.invites.length === 1 && mine.invites[0].invite_id === first.invite_id && /^p\*\*\*@example\.com$/.test(mine.invites[0].hint), JSON.stringify(mine));
  const stored = (await adminRun('SELECT address_hash, address_hint FROM firm_invite WHERE invite_id = $1', [first.invite_id])).rows[0];
  ok('2 the stored hash is 64 hex characters, is not the address, and the hint is the masked shape', /^[0-9a-f]{64}$/.test(stored.address_hash) && stored.address_hint === 'p***@example.com' && !JSON.stringify(stored).includes(address('p')), JSON.stringify(stored));
  ok('3 RLS: another business reads 0 rows of the table, and its list is empty', (await visibleRows(B)) === 0 && (await waiting(B)).invites.length === 0 && (await visibleRows(A)) === 1);
  const foreign = await rejects(freshLib().cancelInvite({ entityId: B.id, inviteId: first.invite_id }));
  ok('4 another business cancelling this id gets 404 INVITE_NOT_FOUND and the row is still waiting', foreign && foreign.status === 404 && (await waiting(A)).invites.length === 1);
  const touch = await query.as(B.id, 'UPDATE firm_invite SET cancelled_at = now() WHERE invite_id = $1 RETURNING invite_id', [first.invite_id]);
  const wipe = await rejects(query.as(B.id, 'DELETE FROM firm_invite WHERE invite_id = $1', [first.invite_id]));
  ok('5 another business cannot UPDATE the row (0 rows), and cb_app has no DELETE at all (permission refused)', touch.rows.length === 0 && wipe && wipe.code === '42501', wipe && wipe.code);
  const direct = await rejects(query.as(A.id, "INSERT INTO firm_invite (entity_id, address_hash, address_hint) VALUES ($1, repeat('a', 64), 'a***@x.y')", [A.id]));
  ok('6 cb_app cannot INSERT directly: the only door is ops.firm_invite_claim', direct && direct.code === '42501', direct && direct.code);
  ok('7 AFTER A RESTART (fresh lib) the same address is refused INVITE_LIMIT; so is another business with it', (await code(send(A, address('p')))) === 'INVITE_LIMIT' && (await code(send(B, address('p').toUpperCase()))) === 'INVITE_LIMIT');
  await freshLib().cancelInvite({ entityId: A.id, inviteId: first.invite_id });
  ok('8 cancel takes it off the list, and a CANCELLED row still counts: the address is refused again', (await waiting(A)).invites.length === 0 && (await code(send(A, address('p')))) === 'INVITE_LIMIT');
  ok('9 the cancel left the row in the table (RLS-visible to its owner)', (await visibleRows(A)) === 1);

  const results = await Promise.all([send(A, address('q')), send(B, address('q'))].map((p) => p.then((r) => r.invite_id ? 'sent' : 'odd', (e) => e.code)));
  ok('10 two sends AT ONCE for one address: exactly one passes, the other is INVITE_LIMIT (the lock)', results.filter((r) => r === 'sent').length === 1 && results.filter((r) => r === 'INVITE_LIMIT').length === 1, JSON.stringify(results));

  const old = await send(A, address('old')), young = await send(A, address('young'));
  await adminRun("UPDATE firm_invite SET sent_at = now() - interval '9 days' WHERE invite_id = $1", [old.invite_id]);
  await adminRun("UPDATE firm_invite SET sent_at = now() - interval '5 days' WHERE invite_id = $1", [young.invite_id]);
  await send(A, address('trigger'));
  const left = (await adminRun('SELECT invite_id FROM firm_invite WHERE invite_id = ANY($1)', [[old.invite_id, young.invite_id]])).rows.map((r) => r.invite_id);
  ok('11 PURGE: the row 9 days old is gone after the next send, the one 5 days old stays', !left.includes(old.invite_id) && left.includes(young.invite_id), JSON.stringify(left));
  ok('12 the 5-day row is still on the list; a row cannot be aged by cb_app (sent_at is not updatable)', (await waiting(A)).invites.some((r) => r.invite_id === young.invite_id) && !!(await rejects(query.as(A.id, "UPDATE firm_invite SET sent_at = now() - interval '30 days' WHERE invite_id = $1", [young.invite_id]))));

  const today = Number((await adminRun("SELECT count(*) AS n FROM firm_invite WHERE entity_id = $1 AND sent_at >= now() - interval '1 day'", [A.id])).rows[0].n);
  for (let n = 0; n < 20 - today; n++) await send(A, address('fill' + n));
  const flood = await rejects(send(A, address('overflow')));
  ok('13 the 21st invitation of one business in a day is INVITE_LIMIT (business words)', flood && flood.code === 'INVITE_LIMIT' && /today/.test(flood.message), flood && flood.message);
  // gate DB-79 (17 Dec): grants left by the baseline's default privileges, the definer's own checks, the business-cap race
  const grants = (await adminRun("SELECT has_table_privilege('cb_backup', 'firm_invite', 'SELECT') AS backup_read, has_table_privilege('cb_app', 'firm_invite', 'INSERT') AS app_insert")).rows[0];
  ok('14 cb_backup cannot read the table (the hashes stay out of backups) and cb_app holds no INSERT grant', !grants.backup_read && !grants.app_insert, JSON.stringify(grants));
  const hash = 'b'.repeat(64);
  const otherShop = await code(query.as(A.id, 'SELECT * FROM ops.firm_invite_claim($1, $2, $3, 20, 1)', [B.id, hash, 'b***@x.y']));
  const noCap = await code(query.as(A.id, 'SELECT * FROM ops.firm_invite_claim($1, $2, $3, NULL, NULL)', [A.id, hash, 'b***@x.y']));
  ok('15 the claim door refuses a business this session is not bound to (42501) and a NULL cap (22004)', otherShop === '42501' && noCap === '22004', otherShop + ' ' + noCap);
  const C = await business('c');
  await adminRun("INSERT INTO firm_invite (entity_id, address_hash, address_hint) SELECT $1, md5(n::text || $2) || md5($2 || n::text), 'f***@x.y' FROM generate_series(1, 19) n", [C.id, RUN]);
  const race = await Promise.all([send(C, address('r1')), send(C, address('r2'))].map((p) => p.then((r) => (r.invite_id ? 'sent' : 'odd'), (e) => e.code)));
  ok('16 two sends AT ONCE by one business with 19 of 20 used (different addresses): exactly one passes (the business lock)', race.filter((r) => r === 'sent').length === 1 && race.filter((r) => r === 'INVITE_LIMIT').length === 1, JSON.stringify(race));
  console.log('\nfirm-invite-table realstack: ' + pass + ' passed, ' + fail + ' failed');
}

main().catch((e) => { fail++; console.error(e); }).then(async () => {
  try { if (made.length) await adminRun('DELETE FROM identities WHERE identity_id = ANY($1)', [made]); } catch (e) { console.error('cleanup failed (rows stay, test shops are FIRMINVITE ' + RUN + '): ' + e.message); }
  process.exit(fail ? 1 : 0);
});
