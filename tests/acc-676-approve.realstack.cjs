'use strict';
/**
 * tests/acc-676-approve.realstack.cjs — ACC-676/677 on REAL Postgres with CB_JOURNALS on: drafts, a second person for every journal, the list over all clients, the walls of b979.
 * HAND: every journal is INR 100.00 (10000 minor), cash Dr, sales Cr. Set-up as tests/acc-176b-adviser.realstack.cjs (a sign-in stand-in; real routes, real grants).
 * Run: DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/acc-676-approve.realstack.cjs
 */
const url = process.env.DATABASE_URL || '';
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !/^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.CB_JOURNALS = 'on';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'acc676_test_secret_at_least_32_chars_padding';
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
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + JSON.stringify(info).slice(0, 600) : '')); } };
const RUN = 'a676' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = shopToday();

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id, display_name`, [bridgeId, 'ACC676 ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const join = async (parent, member) => net.approve({ edgeId: (await net.requestConnect({ parentId: parent.node.id, childId: member.node.id }, parent.node)).id }, member.node);
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
async function person(biz, tag) {
  const { rows: [row] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'IN', 'INR', $4, 'editor', true, true, 'act') RETURNING identity_id, display_name`, [biz.bridgeId + tag, 'Person ' + tag + ' ' + RUN, biz.id, (biz.bridgeId + tag).toLowerCase()]);
  return { identity_id: row.identity_id, identity_type: 'actor', parent_entity_id: biz.id, bridge_id: biz.bridgeId, display_name: row.display_name };
}
let base = '';
async function call(who, method, route, opts) {
  const o = opts || {};
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': RUN + Math.random().toString(36).slice(2) };
  if (o.member) Object.assign(headers, { 'x-books-for': o.member, 'x-books-role': 'adviser' });
  if (o.key !== undefined) headers['idempotency-key'] = o.key; /* one attempt sent again keeps its key */
  if (o.key === null) delete headers['idempotency-key'];
  const res = await fetch(base + route, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const firm = (who, M, method, route, body) => call(who, method, '/api/books-actions' + route, { member: M.id, body: body === undefined ? undefined : Object.assign({ store_id: M.id }, body) });
const owner = (M, method, route, body) => call(ownerOf(M), method, '/api/books-actions' + route, { body: body === undefined ? undefined : Object.assign({ store_id: M.id }, body) });
const one = (M, sql, params) => withEntity(M.id, (h) => h.query(sql, params)).then((r) => r.rows[0]);
const posted = async (M) => (await one(M, "SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND event_type = 'manual'", [M.id])).n;
const approval = (view) => ({ body_hash: view.body_hash, total_minor: view.total_minor, currency: view.currency });
const refusedBySql = async (M, sql, params) => withEntity(M.id, (h) => h.query(sql, params)).then((r) => (r.rowCount ? '' : 'no row'), (e) => e.code || 'refused');

async function main() {
  const P = await business('p');
  const M1 = await business('1'); const M2 = await business('2');
  await join(P, M1); await join(P, M2);
  const A = await person(P, 'a'); const B = await person(P, 'b');
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  app.use('/api/books-actions', require(path.join(API, 'routes', 'books-actions.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const M of [M1, M2]) {
      await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'IN', particulars: { period: 'monthly' }, currency: 'INR', fy_start_month: 4, tax: { registered: true, number: '33AAAAA0000A1Z9', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
      ok('books on for ' + M.tag, (await call(ownerOf(M), 'POST', '/api/books/enable', { body: {} })).status === 200);
    }
    const accounts = (await call(ownerOf(M1), 'GET', '/api/books/accounts')).body;
    const list = accounts.accounts || accounts.rows || accounts || [];
    const cash = (list.find((a) => /cash/i.test(a.name || '')) || {}).code || '1000';
    const sales = (list.find((a) => /^sales/i.test(a.name || '')) || {}).code || '4000';
    const typed = (tag) => ({ narration: 'acc676 ' + tag, date: day, lines: [{ code: cash, dr_minor: 10000 }, { code: sales, cr_minor: 10000 }] });
    const grant = async (M, posting) => call(ownerOf(M), 'POST', '/api/books-grants', { body: { grantee: P.id, purpose: 'adviser of the books', consent: true, preset: 'adviser', posting } });
    const g1 = await grant(M1, 'adviser_posts'); const g2 = await grant(M2, 'owner_approves');
    ok('M1 lets the firm post, M2 approves itself', g1.status === 201 && g2.status === 201, [g1, g2]);

    /* 1 a firm person's draft: unfinished, saved, stale save refused, sent, waits, writer refused, colleague posts */
    const d1 = await firm(A, M1, 'POST', '/drafts', { narration: 'half', lines: [{ code: cash, dr_minor: 10000 }] });
    ok('1 an unfinished draft is kept (no date, one side), with no number and nothing posted', d1.status === 201 && d1.body.draft_id && d1.body.date === null && (await posted(M1)) === 0, d1);
    const saved = await firm(A, M1, 'PUT', '/drafts/' + d1.body.draft_id, Object.assign({ updated_at: d1.body.updated_at }, typed('one')));
    ok('1 saving it again works', saved.status === 200 && saved.body.lines.length === 2, saved);
    const stale = await firm(B, M1, 'PUT', '/drafts/' + d1.body.draft_id, Object.assign({ updated_at: d1.body.updated_at }, typed('stale')));
    ok('1 a save over a newer draft is refused DRAFT_CHANGED', stale.status === 409 && stale.body.code === 'DRAFT_CHANGED', stale);
    const elsewhere = await firm(A, M2, 'PUT', '/drafts/' + d1.body.draft_id, Object.assign({ updated_at: saved.body.updated_at }, typed('x')));
    const theirs = await firm(A, M2, 'GET', '/drafts');
    ok('walls: in another client the draft is 404 and the list is empty', elsewhere.status === 404 && theirs.status === 200 && theirs.body.total === 0, [elsewhere, theirs]);
    const sent = await firm(A, M1, 'POST', '/drafts/' + d1.body.draft_id + '/send', {});
    ok('1 sent: it WAITS although the firm may post, the draft is gone, nothing posted', sent.status === 201 && /^waiting/.test(sent.body.state) && (await firm(A, M1, 'GET', '/drafts')).body.total === 0 && (await posted(M1)) === 0, sent);
    const self = await firm(A, M1, 'POST', '/' + sent.body.action_id + '/approve', approval(sent.body));
    ok('1 the writer cannot approve their own: 403 ACTION_SELF_APPROVE', self.status === 403 && self.body.code === 'ACTION_SELF_APPROVE' && (await posted(M1)) === 0, self);
    const second = await firm(B, M1, 'POST', '/' + sent.body.action_id + '/approve', approval(sent.body));
    ok('1 a colleague approves: posted once, role delegated', second.status === 200 && second.body.action.state === 'accepted' && (await posted(M1)) === 1, second);
    await firm(B, M1, 'POST', '/' + sent.body.action_id + '/approve', approval(sent.body));
    ok('1 Approve pressed twice: still posted once', (await posted(M1)) === 1);
    ok('1 the number came only with the posting: none on the draft or on the waiting journal', !d1.body.entry_no && !d1.body.journal_no && !sent.body.entry_no && !(sent.body.entry && sent.body.entry.entry_no) && !!(second.body.entry && (second.body.entry.entry_no || second.body.entry.no)), { sent: sent.body, second: second.body });

    /* 2 the client approves itself: the firm cannot, the owner can */
    const d2 = await firm(A, M2, 'POST', '/drafts', typed('two'));
    const s2 = await firm(A, M2, 'POST', '/drafts/' + d2.body.draft_id + '/send', {});
    const no = await firm(B, M2, 'POST', '/' + s2.body.action_id + '/approve', approval(s2.body));
    ok('2 where the owner approves, a second person of the firm is refused ACTION_OWNER_ACCEPTS', no.status === 403 && no.body.code === 'ACTION_OWNER_ACCEPTS' && (await posted(M2)) === 0, no);
    const acc = await owner(M2, 'POST', '/' + s2.body.action_id + '/accept', approval(s2.body));
    ok('2 the owner accepts it: posted once', acc.status === 200 && (await posted(M2)) === 1, acc);

    /* 3 the owner writes: waits, the owner cannot accept it, the firm (which may post) approves */
    const d3 = await owner(M1, 'POST', '/drafts', typed('three'));
    const s3 = await owner(M1, 'POST', '/drafts/' + d3.body.draft_id + '/send', {});
    ok('3 an owner-written journal waits', s3.status === 201 && /^waiting/.test(s3.body.state) && s3.body.prepared.role === 'owner' && (await posted(M1)) === 1, s3);
    const own = await owner(M1, 'POST', '/' + s3.body.action_id + '/accept', approval(s3.body));
    ok('3 the owner cannot accept what the owner wrote', own.status === 403 && own.body.code === 'ACTION_SELF_APPROVE' && (await posted(M1)) === 1, own);
    const byFirm = await firm(B, M1, 'POST', '/' + s3.body.action_id + '/approve', approval(s3.body));
    ok('3 a person of the firm approves it: posted', byFirm.status === 200 && (await posted(M1)) === 2, byFirm);

    /* 3b the owner alone: no outside firm may post in M2 (it approves itself), so the owner's own journal posts by the owner */
    const alone = await owner(M2, 'POST', '/drafts', typed('alone'));
    ok('3b owner alone: a draft stays possible and posts nothing', alone.status === 201 && (await posted(M2)) === 1, alone);
    const went = await owner(M2, 'POST', '/drafts/' + alone.body.draft_id + '/send', {});
    ok('3b owner alone: sending it posts it by the owner, as before', went.status === 201 && went.body.state === 'accepted' && (await posted(M2)) === 2, went);

    /* 4 the list over all clients */
    const d4 = await firm(A, M2, 'POST', '/drafts', typed('four'));
    await firm(A, M2, 'POST', '/drafts/' + d4.body.draft_id + '/send', {});
    const all = await call(B, 'GET', '/api/books-grants/journals?limit=50');
    const rows = (all.body && all.body.rows) || [];
    ok('4 one list: four posted with their numbers, one waiting, both clients, no amount total', all.status === 200 && rows.filter((r) => r.state === 'posted' && r.journal_no).length === 4&& rows.filter((r) => r.state === 'waiting').length === 1 && new Set(rows.map((r) => r.client.entity_id)).size === 2 && all.body.total_minor === undefined && all.body.unreadable === 0, all);

    const waiting = rows.find((r) => r.state === 'waiting') || {};
    const side = (name) => (waiting.lines || []).filter((l) => l.side === name).reduce((sum, l) => sum + l.amount_minor, 0);
    ok('4 the waiting row shows every line with account and Dr or Cr, and the sums agree, before Approve can be pressed', (waiting.lines || []).length === 2 && waiting.lines.every((l) => l.code && l.name && (l.side === 'dr' || l.side === 'cr') && l.currency === 'INR') && side('dr') === 10000 && side('cr') === 10000 && waiting.total_minor === 10000 && rows.filter((r) => r.state !== 'waiting').every((r) => !r.lines), waiting);

    ok('4 the list says the caller did not write it, and counts it as waiting for them', waiting.mine === false && all.body.waiting_for_me === 1, [waiting.mine, all.body.waiting_for_me]);

    const d6 = await firm(A, M1, 'POST', '/drafts', typed('six'));
    const d7 = await firm(A, M1, 'POST', '/drafts', { narration: 'words only', lines: [] });
    const listed = ((await call(B, 'GET', '/api/books-grants/journals?state=draft&limit=50')).body || {}).rows || [];
    const of = (made) => listed.find((r) => r.draft_id === made.body.draft_id) || {};
    ok('4 a draft row carries the debit total of what is typed, and none when no amount is typed', of(d6).total_minor === 10000 && of(d6).currency === 'INR' && of(d7).total_minor === null && of(d7).currency === null, listed);
    await firm(A, M1, 'DELETE', '/drafts/' + d6.body.draft_id);
    await firm(A, M1, 'DELETE', '/drafts/' + d7.body.draft_id);

    /* 4c entries that came with a move-in are no manual journals: more of them than one client's page holds, posted AFTER the person's own */
    const MOVED = 150;
    await withEntity(M1.id, async (h) => {
      for (let n = 0; n < MOVED; n++) {
        await require(path.join(API, 'lib', 'books.js')).postEntry(h, M1.id, { type: 'manual', owner: true, date: day, currency: 'INR', narration: 'carried over ' + n, source_ref: 'movein-gl:test:' + RUN + n, lines: [{ account: cash, dr: 1, cr: 0 }, { account: sales, dr: 0, cr: 1 }] });
      }
    });
    const after = (await call(B, 'GET', '/api/books-grants/journals?limit=100')).body || {};
    ok('4c moved-in entries stay out, the four journals people wrote are still there, and each state is counted', after.rows.filter((r) => r.state === 'posted').length === 4 && !after.rows.some((r) => /^carried/.test(r.narration || '')) && after.counts.posted === 4 && after.counts.moved_in === MOVED && after.counts.waiting === 1, { counts: after.counts, rows: after.rows.length });
    ok('4c what waits stands on top', after.rows[0].state === 'waiting', after.rows.map((r) => r.state));
    const moved = (await call(B, 'GET', '/api/books-grants/journals?state=moved_in&limit=100')).body || {};
    ok('4c asked for, the moved-in ones come, the newest of them, and the client is named as cut', moved.rows.length === 100 && moved.rows.every((r) => r.state === 'moved_in') && moved.cut === 1, { n: moved.rows.length, cut: moved.cut });

    /* 4d a person with no sight of costs sees what they wrote, and is told that the rest is held back */
    const D = await person(P, 'd');
    await query('UPDATE identities SET can_see_costs = false WHERE identity_id = $1', [D.identity_id]);
    const mineDraft = await firm(D, M1, 'POST', '/drafts', typed('blind'));
    await firm(A, M1, 'POST', '/drafts', typed('not for D'));
    const blind = (await call(D, 'GET', '/api/books-grants/journals?limit=100')).body || {};
    ok('4d their own draft stands, nobody else\'s draft, waiting or posted journal', mineDraft.status === 201 && blind.held_back === 2 && blind.rows.length === 1 && blind.rows[0].draft_id === mineDraft.body.draft_id && blind.rows[0].total_minor === 10000 && blind.counts.posted === 0 && blind.counts.moved_in === 0, { made: mineDraft.status, blind });

    /* 4e a draft written by the product's own form (code, dr_minor) and one written with major dr / cr: the same 880.00 and both lines from both */
    const byForm = await firm(A, M1, 'POST', '/drafts', { narration: 'by the form', date: day, lines: [{ code: cash, dr_minor: 88000 }, { code: sales, cr_minor: 88000 }] });
    const byMajor = await firm(A, M1, 'POST', '/drafts', { narration: 'major dr cr', date: day, lines: [{ account: String(cash), dr: 880, cr: 0 }, { account: String(sales), dr: 0, cr: 880 }] });
    const both = ((await call(B, 'GET', '/api/books-grants/journals?state=draft&limit=50')).body || {}).rows || [];
    const got = [byForm, byMajor].map((made) => both.find((r) => r.draft_id === made.body.draft_id) || {});
    ok('4e both shapes: 880.00 on each side and two named lines', got.every((r) => r.total_minor === 88000 && r.credit_minor === 88000 && r.currency === 'INR' && (r.lines || []).length === 2 && r.lines.every((l) => l.code && l.name && l.amount_minor === 88000 && l.currency === 'INR') && r.lines.map((l) => l.side).join() === 'dr,cr'), got);
    const unsighted = (await call(D, 'GET', '/api/books-grants/journals?state=draft&limit=50')).body || {};
    ok('4e the person with no sight of figures gets neither draft, and no figure of either', unsighted.rows.every((r) => r.draft_id === mineDraft.body.draft_id) && !JSON.stringify(unsighted).includes('88000'), unsighted);
    const sentMajor = await firm(A, M1, 'POST', '/drafts/' + byMajor.body.draft_id + '/send', {});
    ok('4e sent, the major-shape draft waits with the same total', sentMajor.status === 201 && sentMajor.body.total_minor === 88000, sentMajor);

    /* 4f an entry the business wrote itself, with no journal action, is said to be by the client; a journal through an action names its writer instead */
    await withEntity(M1.id, (h) => require(path.join(API, 'lib', 'books.js')).postEntry(h, M1.id, { type: 'manual', owner: true, date: day, currency: 'INR', narration: 'typed by the business ' + RUN, by: M1.id, lines: [{ account: cash, dr: 1, cr: 0 }, { account: sales, dr: 0, cr: 1 }] }));
    const written = ((await call(B, 'GET', '/api/books-grants/journals?state=posted&limit=100')).body || {}).rows || [];
    const mineOwn = written.find((r) => r.narration === 'typed by the business ' + RUN) || {};
    ok('4f by the client where the business wrote it; never where a journal action names a writer', mineOwn.by_client === true && mineOwn.author_name === null && written.filter((r) => r.action_id).every((r) => r.by_client === false && r.author_name), written);

    /* 5 the walls of b979, in SQL */
    const d5 = await firm(A, M1, 'POST', '/drafts', typed('five'));
    ok('walls: another shop sees 0 drafts', (await one(M2, 'SELECT count(*)::int AS n FROM books_journal_draft WHERE draft_id = $1', [d5.body.draft_id])).n === 0);
    ok('walls: UPDATE and DELETE on books_action_step are still refused', (await refusedBySql(M1, 'UPDATE books_action_step SET reason = reason WHERE store = $1', [M1.id])) !== '' && (await refusedBySql(M1, 'DELETE FROM books_action_step WHERE store = $1', [M1.id])) !== '');
    ok('walls: the client scope cannot insert a reviewed step as owner', (await refusedBySql(M1, "INSERT INTO books_action_step (action_id, store, step, kind, body_hash, actor_identity_id, role) VALUES (gen_random_uuid(), $1, 'reviewed', 'journal', 'x', $1, 'owner')", [M1.id])) !== '');
    /* 6 one attempt, one draft: the answer was lost and Save as draft is pressed again (the firm's person, then the owner) */
    const writers = [['firm', (key, body) => call(A, 'POST', '/api/books-actions/drafts', { member: M2.id, key, body: Object.assign({ store_id: M2.id }, body) })], ['owner', (key, body) => call(ownerOf(M2), 'POST', '/api/books-actions/drafts', { key, body: Object.assign({ store_id: M2.id }, body) })]];
    for (const [who, keep] of writers) {
      const kept = async () => (await one(M2, 'SELECT count(*)::int AS n FROM books_journal_draft WHERE store = $1', [M2.id])).n;
      const before = await kept(), key = RUN + 'once-' + who;
      const first = await keep(key, typed('once ' + who)), again = await keep(key, typed('once ' + who));
      ok('6 ' + who + ': the same key twice keeps one draft and answers the same id', first.status === 201 && again.status === 201 && again.body.draft_id === first.body.draft_id && (await kept()) === before + 1, [first, again]);
      const other = await keep(key, typed('other ' + who));
      ok('6 ' + who + ': the same key with other words is IDEMPOTENCY_CONFLICT, nothing more kept', other.status === 422 && other.body.code === 'IDEMPOTENCY_CONFLICT' && (await kept()) === before + 1, other);
      const second = await keep(key + '-b', typed('once ' + who));
      ok('6 ' + who + ': another key keeps a second draft', second.status === 201 && second.body.draft_id !== first.body.draft_id && (await kept()) === before + 2, second);
      const none = await keep(null, typed('no key ' + who));
      ok('6 ' + who + ': no key is refused IDEMPOTENCY_KEY_REQUIRED, nothing kept', none.status === 422 && none.body.code === 'IDEMPOTENCY_KEY_REQUIRED' && (await kept()) === before + 2, none);
    }

    await call(ownerOf(M1), 'POST', '/api/books-grants/' + g1.body.grant_id + '/revoke', { body: {} });
    ok('walls: after the grant ends the firm cannot save', (await firm(A, M1, 'POST', '/drafts', typed('gone'))).status === 403 && (await refusedBySql(M1, "UPDATE books_journal_draft SET updated_at = now() WHERE draft_id = $1", [d5.body.draft_id])) !== '');
  } finally {
    server.close();
  }
  console.log('\n── ' + (pass + fail) + ' cases · ' + pass + ' pass · ' + fail + ' fail ──');
  process.exit(fail ? 1 : 0);
}
main().catch((error) => { console.log('  FAIL crashed ' + (error && error.stack)); process.exit(1); });
