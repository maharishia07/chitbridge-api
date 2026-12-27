// @guard
'use strict';
/**
 * tests/firm-invite-table.test.cjs — the e-mail invitations are kept in a TABLE (b944), proved over a stand-in table that follows the migration's rules.
 * OWNS      the proof that: the cap SURVIVES A RESTART (a fresh copy of lib/firm-invite.js still refuses the address) · a CANCELLED invitation still counts toward the caps · the address is never kept (hash + masked hint only) · the list shows delivered, not cancelled rows, hint only ·
 *           another business's id answers 404 · rows older than 8 days are purged on the next send · before b944 the send answers 503 in words and the list is empty · no in-process cap Map is left in the module
 * HAND-COMPUTED  invite a@example.com at t0: 1 row, list 1. Fresh module copy, invite again: INVITE_LIMIT. Cancel, invite again: INVITE_LIMIT, list 0. Day 7 later: allowed again (the week is over). A row 9 days old is gone after the next send.
 * CALLED BY CI (guards). Mutants: node tests/firm-invite-table.test.cjs --mutants (each must turn the run red).
 * CARD      04-network/connections-and-invitations
 */
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'firm_invite_test_secret_at_least_32_chars_pad';
process.env.FIRM_INVITE_HMAC_KEY = 'firm_invite_hmac_test_key_at_least_32_chars_pad';
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { fakeInviteDb, DAY_MS, WEEK_MS } = require('./lib/firm-invite-fake-db.cjs');

const API = path.join(__dirname, '..');
const LIB = path.join(API, 'lib', 'firm-invite.js');
const MUTANTS = {
  list_cancelled: ['lib/firm-invite.js', 'AND delivered AND cancelled_at IS NULL', 'AND delivered'],
  foreign_row: ['lib/firm-invite.js', 'AND entity_id = $2 AND cancelled_at IS NULL', 'AND cancelled_at IS NULL'],
  no_purge: ['lib/firm-invite.js', 'ops.firm_invite_purge() AS purged', '0 AS purged'],
  jwt_fallback: ['lib/firm-invite.js', 'process.env.FIRM_INVITE_HMAC_KEY; /*', '(process.env.FIRM_INVITE_HMAC_KEY || process.env.JWT_SECRET); /*'],
  plain_address: ['lib/firm-invite.js', "update(String(email).trim().toLowerCase()).digest('hex')", 'update(String(email).trim().toLowerCase()).digest("hex").replace(/^.*$/, String(email))']
};
let source = fs.readFileSync(LIB, 'utf8');
const mutated = process.env.FIRM_INVITE_MUTATE;
if (mutated) {
  const [file, from, to] = MUTANTS[mutated];
  if (file === 'lib/firm-invite.js') {
    if (!source.includes(from)) throw new Error('mutant anchor moved: ' + mutated);
    source = source.replace(from, to);
  }
}
/** a FRESH copy of the module, as after a restart or on a second instance (nothing is kept in the process) */
function freshLib() {
  const Module = require('module');
  const m = new Module(LIB, module);
  m.filename = LIB;
  m.paths = Module._nodeModulePaths(path.dirname(LIB));
  m._compile(source, LIB);
  return m.exports;
}

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 400) : '')); } };
const rejects = (promise) => promise.then(() => null, (e) => e);
const mailer = (delivered = true) => async () => ({ delivered });
const depsOf = (db, delivered) => ({ query: db.query, sendEmail: mailer(delivered), practiceOf: async () => false }); /* a shop sends, unless a case says a firm */

/** NET-132: the two letters by hand, the server's reading of which side sends, and the name kept escaped; the mail is caught here, nothing is sent */
async function letters() {
  const sent = [];
  const send = async (firm, extra) => {
    const table = fakeInviteDb();
    const named = async (sql, params) => { const answer = await table.query(sql, params); (answer.rows || []).forEach((row) => { if (/firm_invite_claim/.test(sql)) Object.assign(row, { name: 'Wattle <&> Ridge', user_id: 'wattle', bridge_id: 'CBWATTLE' }); }); return answer; };
    await freshLib().sendFirmInvite(Object.assign({ entityId: A, identityId: B, email: 'who@example.com', deps: { query: named, sendEmail: async (_to, subject, html) => { sent.push({ subject, html }); return { delivered: true }; }, practiceOf: async (entity, identity) => (entity === A && identity === B ? firm : false) } }, extra));
    return sent[sent.length - 1];
  };
  const firmMail = await send(true);
  ok('NET-132 a firm sends the firm\'s letter, the name escaped', firmMail.subject === 'Wattle <&> Ridge would like to keep your books on ChitBridge' && firmMail.html === '<p>Wattle &lt;&amp;&gt; Ridge would like to keep your books on ChitBridge. Create your business, then accept their request. You choose what they may see and do.</p>', JSON.stringify(firmMail));
  const shopMail = await send(false);
  ok('NET-132 a shop sends its letter as before', shopMail.subject === 'Wattle <&> Ridge invites you to connect on ChitBridge' && shopMail.html.startsWith('<p>Wattle &lt;&amp;&gt; Ridge would like you to look after their books or audit them on ChitBridge.</p>'), JSON.stringify(shopMail));
  ok('NET-132 a field of the request cannot choose the letter', (await send(false, { firm: true, is_practice: true })).subject === shopMail.subject);
  ok('NET-132 not known = the shop\'s letter', (await send(null)).subject === shopMail.subject);
}
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';

async function main() {
  await letters();
  const db = fakeInviteDb();
  const first = await freshLib().sendFirmInvite({ entityId: A, email: 'Partner@Example.com', deps: depsOf(db, true) });
  ok('1 a delivered invitation makes ONE row, marked delivered', first.sent === true && db.rows.length === 1 && db.rows[0].delivered === true && first.invite_id === db.rows[0].invite_id);
  const row = db.rows[0];
  ok('2 the address is NEVER kept: a 64-character hash and a masked hint only', /^[0-9a-f]{64}$/.test(row.address_hash) && row.address_hint === 'P***@Example.com' && !JSON.stringify(row).toLowerCase().includes('partner@example'), JSON.stringify(row));
  const restarted = await rejects(freshLib().sendFirmInvite({ entityId: A, email: 'partner@example.com', deps: depsOf(db, true) }));
  ok('3 AFTER A RESTART (a fresh module) the same address is still 429 INVITE_LIMIT: the cap lives in the table', restarted && restarted.code === 'INVITE_LIMIT' && restarted.status === 429, restarted && restarted.code);
  const other = await rejects(freshLib().sendFirmInvite({ entityId: B, email: 'partner@example.com', deps: depsOf(db, true) }));
  ok('4 another business inviting the same address is refused too (the address cap spans businesses)', other && other.code === 'INVITE_LIMIT');

  const lib = freshLib();
  const listed = await lib.waitingInvites(A, { now: db.clock.now, deps: { query: db.query } });
  ok('5 the list shows the invitation: invite_id, hint, sent_at and nothing else', listed.invites.length === 1 && Object.keys(listed.invites[0]).sort().join() === 'hint,invite_id,sent_at', JSON.stringify(listed));
  const foreign = await rejects(lib.cancelInvite({ entityId: B, inviteId: row.invite_id, deps: { query: db.query } }));
  ok('6 another business cancelling this id gets 404 INVITE_NOT_FOUND and the row is untouched', foreign && foreign.status === 404 && foreign.code === 'INVITE_NOT_FOUND' && !row.cancelled_at);
  const unknown = await rejects(lib.cancelInvite({ entityId: B, inviteId: '33333333-3333-4333-8333-333333333333', deps: { query: db.query } }));
  ok('6b another business\'s id and an id that exists nowhere answer the SAME 404 (status, code, words): no existence oracle', unknown && foreign && unknown.status === foreign.status && unknown.code === foreign.code && unknown.message === foreign.message);
  const junk = await rejects(lib.cancelInvite({ entityId: A, inviteId: 'not-an-id', deps: { query: db.query } }));
  ok('7 an id that is not an id is 404, never a database error', junk && junk.status === 404);
  const done = await lib.cancelInvite({ entityId: A, inviteId: row.invite_id, now: db.clock.now, deps: { query: db.query } });
  ok('8 cancel answers { cancelled: true } in words, sets cancelled_at and KEEPS the row', done.cancelled === true && /already went out/.test(done.message) && db.rows.length === 1 && !!row.cancelled_at);
  ok('9 a cancelled invitation leaves the list', (await lib.waitingInvites(A, { now: db.clock.now, deps: { query: db.query } })).invites.length === 0);
  const again = await rejects(lib.cancelInvite({ entityId: A, inviteId: row.invite_id, deps: { query: db.query } }));
  ok('10 cancelling twice is 404 (nothing waits)', again && again.code === 'INVITE_NOT_FOUND');
  const afterCancel = await rejects(freshLib().sendFirmInvite({ entityId: A, email: 'partner@example.com', deps: depsOf(db, true) }));
  ok('11 CANCELLED STILL COUNTS: the same address is refused after the cancel', afterCancel && afterCancel.code === 'INVITE_LIMIT');

  db.clock.now += WEEK_MS + 1000;
  const later = await freshLib().sendFirmInvite({ entityId: A, email: 'partner@example.com', deps: depsOf(db, true) });
  ok('12 a week and a second later the address may be invited again', later.sent === true);
  db.clock.now += 2 * DAY_MS;
  const purging = await freshLib().sendFirmInvite({ entityId: A, email: 'y@example.com', deps: depsOf(db, true) });
  ok('13 a row older than 8 days is PURGED by the next send (the week-old one stays: it is inside 8 days)', purging.sent === true && !db.rows.some((r) => r.invite_id === row.invite_id) && db.rows.some((r) => r.invite_id === later.invite_id), 'rows ' + db.rows.length);

  const undelivered = await freshLib().sendFirmInvite({ entityId: A, email: 'x@example.com', deps: depsOf(db, false) });
  ok('14 an e-mail that did not go says NOT sent, is not listed, but still counts toward the cap', undelivered.sent === false && /NOT sent/.test(undelivered.message) && (await lib.waitingInvites(A, { now: db.clock.now, deps: { query: db.query } })).invites.length === 2 && !!(await rejects(freshLib().sendFirmInvite({ entityId: A, email: 'x@example.com', deps: depsOf(db, true) }))));
  const business = fakeInviteDb();
  let last = null;
  for (let n = 0; n < 20; n++) last = await rejects(freshLib().sendFirmInvite({ entityId: A, email: 'b' + n + '@example.com', deps: depsOf(business, true) }));
  const twentyFirst = await rejects(freshLib().sendFirmInvite({ entityId: A, email: 'b99@example.com', deps: depsOf(business, true) }));
  ok('15 20 a day pass, the 21st from one business is 429 INVITE_LIMIT in the business words', last === null && twentyFirst && twentyFirst.code === 'INVITE_LIMIT' && /today/.test(twentyFirst.message));

  const gone = fakeInviteDb({ missing: true });
  const notReady = await rejects(freshLib().sendFirmInvite({ entityId: A, email: 'c@example.com', deps: depsOf(gone, true) }));
  ok('16 before b944 the send is 503 INVITE_NOT_MIGRATED in words (no migration number)', notReady && notReady.status === 503 && notReady.code === 'INVITE_NOT_MIGRATED' && !/b9\d\d/.test(notReady.message), notReady && notReady.message);
  ok('17 before b944 the list is empty, not an error', (await freshLib().waitingInvites(A, { deps: { query: gone.query } })).invites.length === 0);
  ok('18 no in-process cap is left in the module (the table is the only memory)', !/new Map\(|byBusiness|byAddress/.test(source.replace(/\/\*[\s\S]*?\*\//g, '')));
  ok('19 the migration forces RLS, grants cb_app no INSERT or DELETE, and fixes the purge cut-off inside', (() => { const sql = fs.readFileSync(path.join(API, 'migrations', 'b944_firm_invite.sql'), 'utf8'); return /FORCE ROW LEVEL SECURITY/.test(sql) && !/GRANT[^;]*(INSERT|DELETE)[^;]*TO cb_app/.test(sql.replace(/--.*$/gm, '')) && /interval '8 days'/.test(sql) && /firm_invite_purge\(\)/.test(sql); })());
  ok('20 the table is revoked from cb_app and cb_backup before the grants (the baseline default privileges would give INSERT and a backup read)', (() => { const sql = fs.readFileSync(path.join(API, 'migrations', 'b944_firm_invite.sql'), 'utf8').replace(/--.*$/gm, ''); return /REVOKE ALL ON firm_invite FROM PUBLIC, cb_app, cb_backup/.test(sql) && !/GRANT[^;]*cb_backup/.test(sql); })());
  // the cap's key is its OWN secret: rotating the sign-in secret must never reset the caps (Athi 17 Dec), so no JWT_SECRET fallback
  const keep = process.env.FIRM_INVITE_HMAC_KEY;
  const fresh = fakeInviteDb();
  const attempt = async (key) => { if (key === undefined) delete process.env.FIRM_INVITE_HMAC_KEY; else process.env.FIRM_INVITE_HMAC_KEY = key; return rejects(freshLib().sendFirmInvite({ entityId: A, email: 'k@example.com', deps: depsOf(fresh, true) })); };
  const noKey = await attempt(undefined), shortKey = await attempt('too-short-31-characters-xxxxxxx');
  process.env.FIRM_INVITE_HMAC_KEY = keep;
  ok('21 no invitation key (the sign-in secret IS set): 503 INVITE_NOT_MIGRATED, no row made', noKey && noKey.status === 503 && noKey.code === 'INVITE_NOT_MIGRATED' && fresh.rows.length === 0 && !!process.env.JWT_SECRET, noKey && noKey.code);
  ok('22 a key shorter than 32 characters is the same 503, no row made', shortKey && shortKey.code === 'INVITE_NOT_MIGRATED' && fresh.rows.length === 0, shortKey && shortKey.code);
  console.log('\nfirm-invite-table: ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
}

if (process.argv.includes('--mutants')) {
  let escaped = 0;
  for (const name of Object.keys(MUTANTS)) {
    const run = spawnSync(process.execPath, [__filename], { env: Object.assign({}, process.env, { FIRM_INVITE_MUTATE: name }), windowsHide: true, encoding: 'utf8' });
    const killed = run.status === 1;
    if (!killed) escaped++;
    console.log((killed ? '  killed   ' : '  ESCAPED  ') + name + (run.status === 2 ? '  (anchor moved)' : ''));
  }
  process.exitCode = escaped ? 1 : 0;
} else {
  main().catch((e) => { console.error(e); process.exitCode = 2; });
}
void DAY_MS;
