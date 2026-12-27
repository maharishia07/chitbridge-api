'use strict';
/**
 * tests/net-131-client-doors.realstack.cjs — NET-131 step A: the firm's doors (/api/client-drafts) and the client's (/api/client-invite) over HTTP, the real routers on a REAL Postgres as cb_app, identity row security on.
 * Only the sign-in is a stand-in (a header names who calls) and the letter is caught instead of sent. A second, owner connection switches the firm on and reads what was written.
 *   1 the firm: permission tick, its own and its people's mailbox in any spelling refused, one mailbox once on its list, only the owner.
 *   2 sending: switched-on firms only, the link's address from our configuration, a day's limit per address and per firm, "Sent" in every case.
 *   3 the client: opening writes nothing, a code is counted before it is compared, the terms are said, the end date chosen is the end date kept, one yes.
 *   4 "I did not ask for this": the details go, the address gets no more letters.   5 a fault of ours says one plain sentence.
 * Run: DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 CB_OWNER_DB_URL=postgres://postgres:postgres@localhost:5432/cb_s41 node tests/net-131-client-doors.realstack.cjs
 * CARD      04-network/connections-and-invitations
 */
const url = process.env.DATABASE_URL || '';
const ownerUrl = process.env.CB_OWNER_DB_URL || process.env.DATABASE_URL_OWNER || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
const ownerParts = /^postgres(?:ql)?:\/\/[^@]*@([^:/]+)/.exec(ownerUrl);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2]) || !ownerParts || !ALLOWED_HOSTS.test(ownerParts[1])) {
  console.error('REFUSED: needs DATABASE_URL as cb_app and CB_OWNER_DB_URL, both on localhost, the compose db or a SIT host (a throwaway database)');
  process.exit(3);
}
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'net131_test_secret_at_least_32_chars_padding';
process.env.CLIENT_DRAFT_HMAC_KEY = 'net131_test_address_key_32_characters_long';
process.env.PUBLIC_WEB_BASE = 'https://app.example.com';
delete process.env.CLIENT_DRAFT_MAIL;
delete process.env.CLIENT_DRAFT_OUTBOX;
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { Client } = require('pg');
const API = path.join(__dirname, '..');
const lib = (name) => require(path.join(API, 'lib', name));
/* the sign-in stand-in goes in BEFORE the modules that load middleware/auth */
const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const fakeAuth = (req, res, next) => {
  try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const { withEntity } = require(path.join(API, 'db'));
const net = require(path.join(API, 'src', 'services', 'network'));
const mail = lib('client-draft-mail');
const clientSide = lib('client-draft-client');
const letters = [];
mail.deliver = async (to, letter) => { letters.push({ to, subject: letter.subject, html: letter.html }); return true; };

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info === undefined ? '' : '\n         ' + String(JSON.stringify(info)).slice(0, 700))); } };
const RUN = 'd131' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const owner = new Client({ connectionString: ownerUrl });
const own = async (sql, params) => (await owner.query(sql, params)).rows;
let base = '';

async function call(who, method, route, body, headers) {
  const res = await fetch(base + route, { method, headers: Object.assign({ 'content-type': 'application/json' }, who ? { 'x-test-as': JSON.stringify(who) } : {}, headers), body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch (_) { json = null; }
  return { status: res.status, body: json || {}, code: (json && json.code) || null };
}
const is = (r, status, code) => r.status === status && (!code || r.code === code);

function abn() {
  const weights = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  for (;;) {
    const d = Array.from({ length: 11 }, () => crypto.randomInt(10));
    if (d[0] !== 0 && d.reduce((sum, x, i) => sum + (i === 0 ? x - 1 : x) * weights[i], 0) % 89 === 0) return d.join('');
  }
}
async function firmOf(tag, switchedOn = true) {
  const bridgeId = 'CB' + RUN + tag;
  const email = 'firm' + bridgeId.toLowerCase() + '@test.chitbridge';
  const [identity] = await own(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id, email, status) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3, $4, 'active') RETURNING identity_id`,
    [bridgeId, 'D131 firm ' + tag + ' ' + RUN, bridgeId.toLowerCase(), email]);
  const id = identity.identity_id;
  await withEntity(id, (h) => net.nodeOf(id, { ensure: true }, h));
  if (switchedOn) await own("INSERT INTO client_draft_sender (entity_id, on_by, checked) VALUES ($1, 'test', 'test')", [id]);
  return { id, bridgeId, email, who: { identity_id: id, identity_type: 'entity', parent_entity_id: null, bridge_id: bridgeId } };
}
let seq = 0;
const todayAU = () => lib('client-draft-rules').todayOf({ country: 'AU', timezone: 'Australia/Sydney' });
const bodyOf = (extra) => {
  seq++;
  return Object.assign({ name: 'D131 Client ' + seq, country: 'AU', tax_no: abn(), gst: 'yes', gst_period: 'quarterly', gst_basis: 'accrual', timezone: 'Australia/Sydney', start_day: todayAU(),
    email: RUN + 'c' + seq + '@example.com', opening: [{ code: '1200', dr_minor: 150000, cr_minor: 0 }, { code: '1011', dr_minor: 0, cr_minor: 60000 }], permission: true }, extra);
};
const save = (firm, extra) => call(firm.who, 'POST', '/api/client-drafts', bodyOf(extra));
const send = (firm, draft, headers) => call(firm.who, 'POST', '/api/client-drafts/' + draft.draft_id + '/send', { version: draft.version }, headers);
/** save and send; → the token in the letter's link */
async function invite(firm, extra) {
  const saved = await save(firm, extra);
  const before = letters.length;
  const sent = await send(firm, saved.body);
  const letter = letters[before];
  const token = letter && (/client-invite\.html#([A-Za-z0-9_-]+)/.exec(letter.html) || [])[1];
  return { saved: saved.body, sent, letter, token };
}
const pub = (route, body) => call(null, 'POST', '/api/client-invite/' + route, body);
async function codeFor(token) {
  const before = letters.length;
  const asked = await pub('code', { token });
  const letter = letters[before];
  return { asked, code: letter && (/<b>(\d{6})<\/b>/.exec(letter.html) || [])[1] };
}

async function firmDoors(firm) {
  console.log('1 the firm');
  ok('without the permission tick: 422', is(await save(firm, { permission: false }), 422, 'CLIENT_PERMISSION_NEEDED'));
  const mine = firm.email.replace('@', '+client@');
  ok("the firm's own mailbox with a +tag is refused", is(await save(firm, { email: mine }), 422, 'CLIENT_DRAFT_WRONG'));
  ok("the firm's own mailbox in capitals is refused", is(await save(firm, { email: firm.email.toUpperCase() }), 422));
  const publicMail = lib('client-draft-rules').PUBLIC_MAIL;
  const real = mail.normalAddress;
  mail.normalAddress = (email) => String(email).toLowerCase();
  publicMail.add('test.chitbridge');
  const loose = await save(firm, { email: mine });
  mail.normalAddress = real;
  publicMail.delete('test.chitbridge');
  ok('MUTANT of the address rule: the same address gets through, so the case above bites', loose.status === 201, loose);
  ok('address rule, another box on the same domain: refused', is(await save(firm, { email: 'someone' + RUN + '@test.chitbridge' }), 422, 'CLIENT_ADDRESS_OF_FIRM'));
  await own('DELETE FROM client_draft WHERE draft_id = $1', [loose.body.draft_id]);
  const staff = 'staff' + RUN + '@test.chitbridge';
  await own(`INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, email) VALUES ($1, 'D131 staff', 'actor', $2, 'AU', 'AUD', $3, $4)`, [firm.bridgeId + 'S', firm.id, (firm.bridgeId + 's').toLowerCase(), staff]);
  ok("a staff member's mailbox with a +tag is refused", is(await save(firm, { email: staff.replace('@', '+x@') }), 422, 'CLIENT_DRAFT_WRONG'));
  const one = await save(firm);
  ok('a draft is saved, 201, a draft', one.status === 201 && one.body.state === 'draft', one);
  ok('the same mailbox a second time, with a +tag: 409', is(await save(firm, { email: one.body.email.replace('@', '+2@') }), 409, 'CLIENT_DRAFT_TWICE'));
  const person = { identity_id: crypto.randomUUID(), identity_type: 'actor', parent_entity_id: firm.id, bridge_id: firm.bridgeId, access_level: 'editor' };
  ok('a person of the firm is refused: owner only', is(await call(person, 'GET', '/api/client-drafts'), 403));
  ok("another firm cannot send this firm's draft: 404", is(await send(await firmOf('x'), one.body), 404, 'CLIENT_DRAFT_NOT_FOUND'));
}

async function sending(firm) {
  console.log('2 sending');
  const off = await firmOf('o', false);
  const waiting = await save(off);
  ok('a firm that is not switched on: 403', is(await send(off, waiting.body), 403, 'CLIENT_SENDER_OFF'));
  const first = await invite(firm, {});
  ok('sent, and one letter left', first.sent.status === 200 && first.sent.body.state === 'sent' && !!first.token, first.sent);
  ok('the answer to the firm holds no link and no code', !JSON.stringify(first.sent.body).includes(first.token));
  const hosted = await send(firm, first.saved, { 'x-forwarded-host': 'evil.example.com', origin: 'https://evil.example.com' });
  const last = letters[letters.length - 1];
  ok("the link's address comes from our configuration, not from the request", hosted.status === 200 && last.html.includes('https://app.example.com/client-invite.html#') && !last.html.includes('evil'), last);
  ok('a base in the body is refused by the schema', is(await call(firm.who, 'POST', '/api/client-drafts/' + first.saved.draft_id + '/send', { version: first.saved.version, base: 'https://evil.example.com' }), 422));
  await send(firm, first.saved); /* the third letter to this address today */
  const count = letters.length;
  const fourth = await send(firm, first.saved);
  ok('the fourth letter to one address in a day: the firm reads Sent, nothing leaves', fourth.status === 200 && fourth.body.state === 'sent' && letters.length === count, [fourth.status, letters.length - count]);
  const busy = await firmOf('b');
  let refusedAt = 0;
  for (let n = 1; n <= 21 && !refusedAt; n++) {
    const made = await save(busy);
    const sent = await send(busy, made.body);
    if (sent.status === 429 && sent.code === 'CLIENT_LETTER_LIMIT') refusedAt = n;
  }
  ok("a firm's 21st letter of the day: 429", refusedAt === 21, refusedAt);
}

async function theClient(firm) {
  console.log('3 the client');
  const made = await invite(firm, {});
  const token = made.token;
  const before = (await own('SELECT version, code_hash, total_tries, state FROM client_draft WHERE draft_id = $1', [made.saved.draft_id]))[0];
  const opened = await pub('open', { token });
  const after = (await own('SELECT version, code_hash, total_tries, state FROM client_draft WHERE draft_id = $1', [made.saved.draft_id]))[0];
  ok('open: the two names, nothing written', opened.status === 200 && !!opened.body.firm && opened.body.name === made.saved.name && JSON.stringify(before) === JSON.stringify(after), [opened, before, after]);
  ok('a link that is not one: 410', is(await pub('open', { token: 'x'.repeat(43) }), 410, 'CLIENT_DRAFT_GONE'));
  ok('look before any code: refused', is(await pub('look', { token, code: '000000' }), 429, 'CLIENT_CODE_LOCKED'));
  let { asked, code } = await codeFor(token);
  ok('a code leaves for the address', asked.status === 200 && !!code, asked);
  const wrong = String((Number(code) + 1) % 1000000).padStart(6, '0');
  const tries = [];
  for (let n = 0; n < 6; n++) tries.push((await pub('look', { token, code: wrong })).status);
  ok('five wrong codes, then locked', tries.join() === '401,401,401,401,401,429', tries);
  ok('the right code is locked too', is(await pub('look', { token, code }), 429));
  ({ code } = await codeFor(token));
  const seen = await pub('look', { token, code });
  ok('look: the figures, what is not explained, and the version', seen.status === 200 && seen.body.seen === made.saved.version && seen.body.opening.not_explained_minor === 90000 && seen.body.opening.lines.length === 2, seen);
  const terms = (seen.body.terms || []).join(' ');
  ok('the terms: 12 months, no limit on a post, the connection stays', /12 months/.test(terms) && /no limit on the amount/.test(terms) && /connection stays/.test(terms), terms);
  const yesBody = { token, code, seen: seen.body.seen, may: 'post', costs: false, agree: true };
  ok('an end date in the past: refused in words', is(await pub('yes', Object.assign({}, yesBody, { until: '2020-01-01' })), 422, 'CLIENT_UNTIL_WRONG'));
  const until = new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10);
  const yes = await pub('yes', Object.assign({}, yesBody, { until }));
  ok('yes: a business and a user id', yes.status === 200 && !!yes.body.client_entity && !!yes.body.user_id, yes);
  const grant = await own('SELECT expires_at, posting FROM books_access_grant WHERE grantor_entity = $1', [yes.body.client_entity]);
  ok('the end date chosen is the end date kept', grant.length === 1 && new Date(grant[0].expires_at).toISOString().slice(0, 10) === until, grant);
  ok('the link is used up: 410', is(await pub('open', { token }), 410));
}

async function sayingNo(firm) {
  console.log('4 I did not ask for this');
  const made = await invite(firm, {});
  const answered = await pub('no', { token: made.token });
  const [row] = await own('SELECT state, email, tax_no, opening, link_hash FROM client_draft WHERE draft_id = $1', [made.saved.draft_id]);
  ok('one press: refused, the details deleted', answered.status === 200 && row.state === 'refused' && row.email === null && row.tax_no === null && row.opening.length === 0 && row.link_hash === null, [answered, row]);
  ok('the link is dead', is(await pub('open', { token: made.token }), 410));
  const again = await invite(firm, { email: made.saved.email.replace('@', '+again@') });
  ok('a new letter to that mailbox: the firm reads Sent, nothing leaves', again.sent.status === 200 && again.sent.body.state === 'sent' && !again.letter, again.sent);
}

async function faults() {
  console.log('5 a fault of ours, and the limit on the public doors');
  const real = clientSide.open;
  clientSide.open = async () => { throw Object.assign(new Error('secret table name client_draft'), { code: '42P01', words: 'secret words', status: 418 }); };
  const r = await pub('open', { token: 'x'.repeat(43) });
  clientSide.open = real;
  ok('one plain sentence, nothing of the cause', r.status === 500 && r.code === 'INTERNAL' && !JSON.stringify(r.body).includes('secret') && !JSON.stringify(r.body).includes('42P01'), r);
  ok('the public doors are behind a per-address limit in server.js', /app\.use\('\/api\/client-invite', catalogueLimiter\)/.test(fs.readFileSync(path.join(API, 'server.js'), 'utf8')));
}

async function main() {
  await owner.connect();
  const migration = (name) => fs.readFileSync(path.join(API, 'migrations', name), 'utf8').replace(/DO \$guard\$[\s\S]*?END \$guard\$;/, '');
  for (const name of ['RUN-2026-11-14-b860-identities-rls.sql', 'RUN-2026-11-16-identities-read-grant-party.sql', 'RUN-2026-11-22-b909-identities-creator-narrow.sql']) await owner.query(migration(name));
  const app = express();
  app.use(express.json());
  app.use('/api/client-drafts', require(path.join(API, 'routes', 'client-drafts.js')));
  app.use('/api/client-invite', require(path.join(API, 'routes', 'client-invite.js')));
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const firm = await firmOf('f');
    await firmDoors(firm);
    await sending(await firmOf('s'));
    await theClient(await firmOf('t'));
    await sayingNo(await firmOf('n'));
    await faults();
  } finally {
    server.close();
  }
}

main()
  .catch((e) => { fail++; console.log('  FAIL the run stopped: ' + e.stack); })
  .then(async () => {
    await owner.end().catch(() => {});
    console.log('\n' + pass + ' ok, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
  });
