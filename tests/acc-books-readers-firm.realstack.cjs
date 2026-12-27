'use strict';
/**
 * tests/acc-books-readers-firm.realstack.cjs — requirement 21 on REAL Postgres through the REAL sign-in: what a person of an accounting firm reads of a client's Bank page and books.
 * HAND: with the client's adviser grant, the firm's accountant reads the Bank page; a client that gave no grant, a client whose grant ended and a firm person who has no books seat are refused (403).
 * The status of every door for every seat is printed, so two versions of the code can be compared line by line.
 * Run: DATABASE_URL=postgres://cb_app:...@<sit host> node tests/acc-books-readers-firm.realstack.cjs
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'acc_readers_firm_secret_at_least_32_chars_padding';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const jsonWebToken = require('jsonwebtoken');
const API = path.join(__dirname, '..');
const net = require(path.join(API, 'src', 'services', 'network'));
const { query, withEntity } = require(path.join(API, 'db'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 500) : '')); } };
const RUN = 'br21f' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const made = [];
const tokenFor = (claims) => jsonWebToken.sign(claims, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(
    `INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id, display_name`,
    [bridgeId, 'Readers firm ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  made.push(identity.identity_id);
  const token = tokenFor({ identity_id: identity.identity_id, identity_type: 'entity', bridge_id: bridgeId, display_name: identity.display_name });
  return { tag, bridgeId, id: identity.identity_id, token, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
async function join(parent, member) {
  const asked = await net.requestConnect({ parentId: parent.node.id, childId: member.node.id }, parent.node);
  await net.approve({ edgeId: asked.id }, member.node);
}
async function person(biz, tag, level, whole, costs, hat) {
  const { rows: [row] } = await query(
    `INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'IN', 'INR', $4, $5, $6, $7, $8) RETURNING identity_id, display_name`,
    [biz.bridgeId + tag, 'Person ' + tag + ' ' + RUN, biz.id, (biz.bridgeId + tag).toLowerCase(), level, whole, costs, hat]);
  made.push(row.identity_id);
  return tokenFor({ identity_id: row.identity_id, identity_type: 'actor', bridge_id: biz.bridgeId, display_name: row.display_name, parent_entity_id: biz.id });
}

let base = '';
async function call(token, method, route, opts) {
  const o = opts || {};
  const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + token };
  if (o.member) headers['x-books-for'] = o.member;
  if (o.role) headers['x-books-role'] = o.role;
  const res = await fetch(base + route, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  let body = null;
  try { body = await res.json(); } catch (_) { body = null; }
  return { status: res.status, body };
}

/* a client with its books on, one bank account and one kept statement file */
async function client(biz) {
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country: 'IN', particulars: { period: 'monthly' }, currency: 'INR', fy_start_month: 4, tax: { registered: false }, source: { tax: 'typed' } }, biz.id));
  const enabled = await call(biz.token, 'POST', '/api/books/enable', { body: {} });
  const accounts = (await call(biz.token, 'GET', '/api/books/accounts')).body || {};
  const bank = ((accounts.accounts || accounts.rows || accounts || []).find((row) => row.role === 'bank') || {}).code;
  const text = 'Date,Description,Amount\n01/12/2026,Fee,-10.00\n';
  const kept = await call(biz.token, 'POST', '/api/books/bank/statement-files', { body: { account: bank, name: 'hand.csv', text, sha256: crypto.createHash('sha256').update(text, 'utf8').digest('hex'), currency: 'INR', period_from: '2026-12-01', period_to: '2026-12-02' } });
  const file = kept.body && (kept.body.id || (kept.body.file || {}).id);
  if (enabled.status !== 200 || !bank || !file) throw new Error('client ' + biz.tag + ': ' + JSON.stringify([enabled.status, bank, kept.status, kept.body]).slice(0, 300));
  return { bank, file };
}

async function main() {
  const firm = await business('f');
  const given = await business('g'); const none = await business('n'); const ended = await business('e');
  for (const each of [given, none, ended]) await join(firm, each);
  const app = express();
  app.use(express.json());
  app.use(require(path.join(API, 'middleware', 'books-grant.js')).refuseElsewhere);
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const books = {};
    for (const each of [given, none, ended]) books[each.tag] = await client(each);
    const grant = (each) => call(each.token, 'POST', '/api/books-grants', { body: { grantee: firm.id, preset: 'adviser', posting: 'owner_approves', purpose: 'adviser of the books', consent: true } });
    const first = await grant(given); const second = await grant(ended);
    const grantId = second.body && (second.body.grant_id || second.body.id);
    const revoked = await call(ended.token, 'POST', '/api/books-grants/' + grantId + '/revoke', { body: {} });
    ok('0 one grant given, one given and ended', first.status === 201 && second.status === 201 && revoked.status === 200, JSON.stringify([first.status, second.status, revoked.status, revoked.body]));

    /* [name, level, whole, costs, hat, has a books seat] */
    const SEATS = [
      ['accountant', 'editor', true, true, 'act', true],
      ['accountant without cost sight', 'editor', true, false, 'act', true],
      ['reviewer', 'commenter', true, true, 'audit', true],
      ['reports', 'commenter', true, false, 'mis', true],
      ['staff of one part', 'editor', false, false, 'act', false]
    ];
    const seats = [['firm owner', firm.token, true]];
    let n = 0;
    for (const [name, level, whole, costs, hat, has] of SEATS) seats.push([name, await person(firm, 's' + ++n, level, whole, costs, hat), has]);

    const doorsOf = (kept) => ['/bank/log?account=' + kept.bank, '/bank/statement-files?accounts=' + kept.bank, '/bank/statement-files/' + kept.file + '/file', '/bank/answers?account=' + kept.bank, '/bank/rules', '/bank/rail?account=' + kept.bank, '/trial-balance', '/pl', '/bs', '/daybook'];
    for (const [name, token, has] of seats) {
      for (const each of [given, none, ended]) {
        const got = [];
        for (const route of doorsOf(books[each.tag])) {
          const answer = await call(token, 'GET', '/api/books' + route, { member: each.id });
          got.push({ door: route.split('?')[0].replace(books[each.tag].file, ':id'), status: answer.status });
        }
        const line = got.map((row) => row.door + ' ' + row.status).join(' | ');
        console.log('  seen  ' + name + ' @ ' + each.tag + ' : ' + line);
        const open = got.filter((row) => row.status !== 403);
        if (each !== given) ok(name + ' is refused the client ' + (each === none ? 'that gave no access' : 'whose access ended'), !open.length, open.map((row) => row.door + ' ' + row.status).join(' · '));
        else if (!has) ok(name + ' (no books seat) is refused the client that gave access', !open.length, line);
        else if (name === 'accountant') ok('accountant reads the Bank page of the client that gave access', got.slice(0, 6).every((row) => row.status === 200), line);
        else if (name === 'accountant without cost sight') {
          ok('an accountant without cost sight reads the bank record and its statements', got.slice(0, 3).every((row) => row.status === 200), line);
          ok('and stays without the reports that show costs', got.slice(6, 9).every((row) => row.status === 403), line);
        }
      }
    }
    const list = await call(seats[1][1], 'GET', '/api/books-grants/practice');
    const text = JSON.stringify(list.body);
    ok('the accountant\'s first page lists the client that gave access and not the one that gave none', list.status === 200 && text.includes(given.id) && !text.includes(none.id), JSON.stringify([list.status, text.slice(0, 300)]));
  } finally {
    server.close();
  }
}

async function cleanup() {
  const nodes = (await query(`SELECT e.id FROM cb_entity e JOIN identities i ON upper(i.bridge_id) = upper(e.bridge_id) WHERE i.identity_id = ANY($1::uuid[])`, [made])).rows.map((x) => x.id);
  await query(`DELETE FROM cb_edge WHERE parent_id = ANY($1::uuid[]) OR child_id = ANY($1::uuid[])`, [nodes]);
  await query(`DELETE FROM cb_entity WHERE id = ANY($1::uuid[])`, [nodes]);
  await query(`DELETE FROM identities WHERE identity_id = ANY($1::uuid[])`, [made]);
}
(async () => {
  console.log('\n── who of an accounting firm reads a client\'s Bank page and books · real sign-in · run ' + RUN + ' ──');
  try { await main(); } catch (e) { ok('the run reached its end', false, e && e.stack); } finally { await cleanup().catch((e) => console.log('  note  the throwaway businesses stay (insert-only rows keep them): ' + (e && e.code))); }
  console.log('── ' + (pass + fail) + ' cases · ' + pass + ' pass · ' + fail + ' fail (0 of them known gaps) ──');
  process.exit(fail ? 1 : 0);
})();
