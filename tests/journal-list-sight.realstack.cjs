'use strict';
/**
 * tests/journal-list-sight.realstack.cjs — Journal list: one rule for who sees a client's figures. Real Postgres, real routers, CB_JOURNALS on.
 * OWNER     cb-accounting
 * HAND: two clients of one firm. One entry each by the client; INR 100.00 (10000 minor) at the first, INR 5291.00 and a waiting INR 7431.00 at the second.
 *       The second client's access says no to costs: the firm's owner and staff see there only what they wrote themselves.
 * Run: DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/journal-list-sight.realstack.cjs
 */
const url = process.env.DATABASE_URL || '';
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !/^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.CB_JOURNALS = 'on';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'journal_sight_test_secret_32_chars_pad';
const path = require('path');
const express = require('express');
const { shopToday } = require('./lib/shop-day.cjs');
const API = path.join(__dirname, '..');
const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  let who;
  try { who = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  if (who.identity_type === 'actor') {
    const row = (await query('SELECT access_level, whole_entity, can_see_costs FROM identities WHERE identity_id = $1', [who.identity_id])).rows[0];
    Object.assign(who, { access_level: row.access_level, whole_entity: row.whole_entity === true, can_see_costs: row.can_see_costs === true });
  }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const net = require(path.join(API, 'src', 'services', 'network'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + JSON.stringify(info).slice(0, 900) : '')); } };
const RUN = 'js' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = shopToday();
const SHARED_NOTHING = ['529100', '743100'];

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id, display_name`, [bridgeId, 'SIGHT ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const join = async (parent, member) => net.approve({ edgeId: (await net.requestConnect({ parentId: parent.node.id, childId: member.node.id }, parent.node)).id }, member.node);
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
async function person(biz, tag) {
  const { rows: [row] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'IN', 'INR', $4, 'editor', true, true, 'act') RETURNING identity_id, display_name`, [biz.bridgeId + tag, 'Person ' + tag + ' ' + RUN, biz.id, (biz.bridgeId + tag).toLowerCase()]);
  return { identity_id: row.identity_id, identity_type: 'actor', parent_entity_id: biz.id, bridge_id: biz.bridgeId, display_name: row.display_name };
}
let base = '';
async function call(who, method, route, opts) {
  const given = opts || {};
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': RUN + Math.random().toString(36).slice(2) };
  if (given.member) Object.assign(headers, { 'x-books-for': given.member, 'x-books-role': given.role || 'adviser' });
  const res = await fetch(base + route, { method, headers, body: given.body === undefined ? undefined : JSON.stringify(given.body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const firm = (who, client, method, route, body) => call(who, method, '/api/books-actions' + route, { member: client.id, body: body === undefined ? undefined : Object.assign({ store_id: client.id }, body) });
const owner = (client, method, route, body) => call(ownerOf(client), method, '/api/books-actions' + route, { body: body === undefined ? undefined : Object.assign({ store_id: client.id }, body) });
const carries = (answer) => SHARED_NOTHING.filter((figure) => JSON.stringify(answer).includes(figure));

async function main() {
  const P = await business('p'); const open = await business('1'); const closed = await business('2');
  await join(P, open); await join(P, closed);
  const A = await person(P, 'a'); const B = await person(P, 'b');
  const app = express();
  app.use(express.json());
  for (const name of ['books', 'books-grants', 'books-actions']) app.use('/api/' + name, require(path.join(API, 'routes', name + '.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const client of [open, closed]) {
      await withEntity(client.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, client.id, { country: 'IN', particulars: { period: 'monthly' }, currency: 'INR', fy_start_month: 4, tax: { registered: true, number: '33AAAAA0000A1Z9', scheme: 'regular' }, source: { tax: 'typed' } }, client.id));
      ok('books on', (await call(ownerOf(client), 'POST', '/api/books/enable', { body: {} })).status === 200);
    }
    const accounts = (await call(ownerOf(open), 'GET', '/api/books/accounts')).body;
    const list = accounts.accounts || accounts.rows || accounts || [];
    const cash = (list.find((a) => /cash/i.test(a.name || '')) || {}).code || '1000';
    const sales = (list.find((a) => /^sales/i.test(a.name || '')) || {}).code || '4000';
    const typed = (tag, minor) => ({ narration: 'sight ' + tag, date: day, lines: [{ code: cash, dr_minor: minor }, { code: sales, cr_minor: minor }] });
    const grant = (client, costs) => call(ownerOf(client), 'POST', '/api/books-grants', { body: { grantee: P.id, purpose: 'adviser of the books', consent: true, preset: 'adviser', posting: 'adviser_posts', can_see_costs: costs } });
    const shared = await grant(open, true); const withheld = await grant(closed, false);
    ok('one client shares costs, the other does not', shared.status === 201 && withheld.status === 201, [shared, withheld]);
    const entry = (client, major) => withEntity(client.id, (h) => require(path.join(API, 'lib', 'books.js')).postEntry(h, client.id, { type: 'manual', owner: true, date: day, currency: 'INR', narration: 'by the client ' + major, by: client.id, lines: [{ account: cash, dr: major, cr: 0 }, { account: sales, dr: 0, cr: major }] }));
    await entry(open, 100); await entry(closed, 5291);
    const ownDraft = await owner(closed, 'POST', '/drafts', typed('waiting', 743100));
    const waiting = await owner(closed, 'POST', '/drafts/' + ownDraft.body.draft_id + '/send', {});
    ok('the client that withholds costs has a journal waiting', waiting.status === 201 && /^waiting/.test(waiting.body.state), waiting);

    for (const [label, reader] of [['the firm\'s owner', ownerOf(P)], ['a staff member', B]]) {
      const got = (await call(reader, 'GET', '/api/books-grants/journals?limit=100')).body || {};
      const rows = got.rows || [];
      ok(label + ': the sharing client\'s entry is listed', rows.some((r) => r.client.entity_id === open.id && r.total_minor === 10000), got);
      ok(label + ': no row and no figure of the other client', rows.every((r) => r.client.entity_id === open.id) && carries(got).length === 0, { found: carries(got), rows });
      ok(label + ': one client is counted as held back, and left out of the tab counts', got.held_back === 1 && got.clients === 1 && got.counts.posted === 1 && got.counts.waiting === 0 && got.waiting_for_me === 0, got);
    }
    const mine = await firm(A, closed, 'POST', '/drafts', typed('mine', 834200));
    await firm(B, closed, 'POST', '/drafts', typed('a colleague', 6100));
    const after = (await call(A, 'GET', '/api/books-grants/journals?limit=100')).body || {};
    const there = (after.rows || []).filter((r) => r.client.entity_id === closed.id);
    ok('there the writer still sees what they wrote, and nothing a colleague or the client wrote', mine.status === 201 && there.length === 1 && there[0].draft_id === mine.body.draft_id && carries(after).length === 0 && !JSON.stringify(after).includes('6100'), there);

    const drafts = await firm(B, closed, 'GET', '/drafts');
    ok('the drafts door there: a staff member sees only their own', drafts.status === 200 && drafts.body.total === 1 && !JSON.stringify(drafts.body).includes('834200'), drafts);

    /* the queue, one journal and Approve, at the client that withholds costs */
    const approval = (view) => ({ body_hash: view.body_hash, total_minor: view.total_minor, currency: view.currency });
    const posted = async () => (await withEntity(closed.id, (h) => h.query("SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND event_type = 'manual'", [closed.id]))).rows[0].n;
    /* a journal the firm's own person sent: the queue and one journal */
    const written = await firm(A, closed, 'POST', '/drafts/' + mine.body.draft_id + '/send', {});
    const actionId = written.body.action_id;
    const mineRead = await firm(A, closed, 'GET', '/' + actionId);
    ok('the writer reads their own whole', mineRead.body.total_minor === 834200 && mineRead.body.cost_hidden === undefined, [written, mineRead]);
    const cut = (view) => !!view && view.cost_hidden === true && view.total_minor === null && view.currency === null && !(view.body && view.body.lines) && !JSON.stringify(view).includes('834200');
    for (const [label, reader] of [['the firm\'s owner', ownerOf(P)], ['a staff member', B]]) {
      const queue = await firm(reader, closed, 'GET', '');
      const row = ((queue.body && queue.body.actions) || []).find((view) => view.action_id === actionId);
      ok(label + ': the queue lists it without amount, lines or total', queue.status === 200 && cut(row) && queue.body.totals === undefined && carries(queue.body).length === 0, queue);
      const single = await firm(reader, closed, 'GET', '/' + actionId);
      ok(label + ': one journal reads the same way', single.status === 200 && cut(single.body), single);
    }

    /* Approve by id: the firm-written journal and the one the client wrote */
    const before = await posted();
    for (const [label, view] of [['a colleague\'s journal', mineRead.body], ['the client\'s journal', waiting.body]]) {
      const refused = await firm(B, closed, 'POST', '/' + view.action_id + '/approve', approval(view));
      const still = await owner(closed, 'GET', '/' + view.action_id);
      ok('Approve of ' + label + ' by id is refused 403 and nothing is written', refused.status === 403 && carries(refused.body).length === 0 && (await posted()) === before && /^waiting/.test(still.body.state), [refused, still]);
      ok('the client\'s owner reads ' + label + ' whole', still.body.total_minor === view.total_minor && still.body.cost_hidden === undefined, still);
    }

    /* a review is a word on the figures: refused like Approve; returning stays, and its answer carries no figures either */
    const unreviewed = await firm(B, closed, 'POST', '/' + actionId + '/review', { body_hash: mineRead.body.body_hash });
    const afterReview = await owner(closed, 'GET', '/' + actionId);
    ok('review without cost sight is refused 403 and no step is written', unreviewed.status === 403 && unreviewed.body.code === 'ACTION_OWNER_ACCEPTS' && afterReview.body.steps.length === 1, [unreviewed, afterReview]);
    const toReturn = await firm(A, closed, 'POST', '/', { kind: 'journal', client_ref: RUN + 'back', body: { date: day, narration: 'sight to return', lines: typed('back', 834200).lines } });
    const returned = await firm(B, closed, 'POST', '/' + toReturn.body.action_id + '/return', { body_hash: toReturn.body.body_hash, reason: 'please check the date' });
    ok('a colleague\'s return is allowed and answers without the figures', toReturn.status === 201 && toReturn.body.total_minor === 834200 && returned.status === 200 && cut(returned.body.action || returned.body), [toReturn, returned]);

    /* an auditor on an access without costs reads the same way */
    const audit = await call(ownerOf(closed), 'POST', '/api/books-grants', { body: { grantee: P.id, purpose: 'audit of the books', consent: true, preset: 'auditor', can_see_costs: false } });
    const asAuditor = (path2) => call(B, 'GET', '/api/books-actions' + path2, { member: closed.id, role: 'auditor' });
    const audited = await asAuditor('');
    const auditedRow = ((audited.body && audited.body.actions) || []).find((view) => view.action_id === actionId);
    const auditedOne = await asAuditor('/' + actionId);
    ok('an auditor without costs: the queue and one journal carry no amount, lines or total', audit.status === 201 && cut(auditedRow) && audited.body.totals === undefined && carries(audited.body).length === 0 && cut(auditedOne.body), [audit, audited, auditedOne]);
    const auditorApproves = await call(B, 'POST', '/api/books-actions/' + actionId + '/approve', { member: closed.id, role: 'auditor', body: Object.assign({ store_id: closed.id }, approval(mineRead.body)) });
    ok('an auditor cannot approve', auditorApproves.status === 403 && (await posted()) === before, auditorApproves);
    /* the list takes one access per client: the audit ends here, so the pages below read the adviser's */
    await call(ownerOf(closed), 'POST', '/api/books-grants/' + audit.body.grant_id + '/revoke', { body: {} });

    /* the business's own people: as before */
    const keeper = Object.assign(await person(closed, 'k'), { hat: 'manager' });
    await query("UPDATE identities SET hat = 'manager' WHERE identity_id = $1", [keeper.identity_id]);
    for (const [label, got] of [['the owner', await owner(closed, 'GET', '')], ['the shop\'s own accountant', await call(keeper, 'GET', '/api/books-actions')]]) {
      const row = ((got.body && got.body.actions) || []).find((view) => view.action_id === actionId);
      ok(label + ' reads the queue whole, with its total', got.status === 200 && !!row && row.total_minor === 834200 && row.cost_hidden === undefined && (got.body.totals || []).length === 1, got);
    }
    const accepted = await owner(closed, 'POST', '/' + actionId + '/accept', approval(mineRead.body));
    ok('the owner accepts as before', accepted.status === 200 && (await posted()) === before + 1, accepted);

    /* the client that shares costs: as before */
    const openDraft = await firm(A, open, 'POST', '/drafts', typed('open', 9900));
    const openWaiting = await firm(A, open, 'POST', '/drafts/' + openDraft.body.draft_id + '/send', {});
    const openQueue = await firm(B, open, 'GET', '');
    const openRead = await firm(B, open, 'GET', '/' + openWaiting.body.action_id);
    ok('with shared costs the queue and one journal are whole', openRead.body.total_minor === 9900 && openRead.body.cost_hidden === undefined && openQueue.body.actions.some((view) => view.total_minor === 9900) && openQueue.body.totals.length === 1, [openQueue, openRead]);
    const done = await firm(B, open, 'POST', '/' + openWaiting.body.action_id + '/approve', approval(openWaiting.body));
    ok('with shared costs a second person approves', done.status === 200 && done.body.action.state === 'accepted', done);

    /* the firm's list over both clients, page by page: one count, every row once */
    const whole = (await call(B, 'GET', '/api/books-grants/journals?limit=100')).body || {};
    const keyOf = (row) => [row.client.entity_id, row.entry_id || row.action_id || row.draft_id].join();
    const pages = [];
    for (let page = 1; page <= (whole.total || 0); page++) pages.push((await call(B, 'GET', '/api/books-grants/journals?limit=1&page=' + page)).body || {});
    ok('the list mixes both clients and counts only what may be shown', whole.total === (whole.rows || []).length && whole.total > 1 && new Set(whole.rows.map((row) => row.client.entity_id)).size === 2 && whole.held_back === 1, whole);
    ok('page by page: the same count, one row each, more until the last, the same rows in order', pages.every((one, at) => one.total === whole.total && one.rows.length === 1 && one.has_more === (at < whole.total - 1) && one.held_back === 1) && pages.map((one) => keyOf(one.rows[0])).join(';') === whole.rows.map(keyOf).join(';'), { total: whole.total, pages: pages.map((one) => [one.total, one.has_more, (one.rows || []).length]) });
  } finally {
    server.close();
  }
  console.log('\n── ' + (pass + fail) + ' cases · ' + pass + ' pass · ' + fail + ' fail ──');
  process.exit(fail ? 1 : 0);
}
main().catch((error) => { console.log('  FAIL crashed ' + (error && error.stack)); process.exit(1); });
