'use strict';
/**
 * tests/bank-rules-post.realstack.cjs - requirement 7: rules that post by themselves, on a REAL Postgres as cb_app (RLS on), through the real routes and the real grant front.
 * HAND-COMPUTED  AU shop M (registered), firm P with an adviser_posts grant. One rule "paperco", money out, expense bank_charges, no tax; posting limit 100.00 (10000). D = 10 days ago.
 *   off: a line of 45.00 posts nothing and says nothing        on: the same line posts ONE entry of 4500, one run record
 *   again: 0 posted, POSTED_BEFORE · two calls at once on a new line of 46.00: exactly ONE entry
 *   200.00 OVER_LIMIT · "TFR" OWN_TRANSFER · "ATO" TAX_OFFICE · 30.00 typed by hand then on the statement SAME_AMOUNT
 *   the posted entry reversed, the line again: POSTED_BEFORE · the firm switches it on, access ends: SWITCHER · switched off: nothing
 *   never: money in switched on (422) · a staff person asks for posting (403) · two rules that differ post (TWO_RULES)
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-rules-post.realstack.cjs   (needs b980 and b982)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'rulespost_test_secret_at_least_32_chars_pad_';
process.env.BOOKS_BANK_CONDITIONS = '1';
process.env.BOOKS_BANK_AUTOPOST = '1';
const { shopDayAt } = require('./lib/shop-day.cjs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  let who;
  try { who = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  if (who.identity_type === 'actor' && /^[0-9a-f-]{36}$/i.test(String(who.identity_id))) {
    /* the columns the real auth puts on a person, the hat among them: the shop's in-house accountant is told by it */
    const row = (await query('SELECT hat, access_level, whole_entity, can_see_costs FROM identities WHERE identity_id = $1', [who.identity_id])).rows[0];
    Object.assign(who, { hat: row.hat || 'act', access_level: row.access_level, whole_entity: row.whole_entity === true, can_see_costs: row.can_see_costs === true });
  }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const EXPECTED = 28; /* the checks below, counted (the three refusing seats share one line of code): fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 800);
const RUN = 'rp' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const FP = (RUN.replace(/[^0-9a-f]/g, 'b') + 'b'.repeat(24)).slice(0, 24);
const ref = (n) => 'bank:' + FP + '-' + n;
const D = shopDayAt(-10, 'Australia/Sydney'); /* the helper takes a number of days and the shop's zone */
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Rules post ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
async function call(who, method, route, opts) {
  const o = opts || {};
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'rp-' + crypto.randomUUID() };
  if (o.member) Object.assign(headers, { 'x-books-for': o.member, 'x-books-role': o.role || 'adviser' });
  const res = await fetch(base + route, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  let body = null;
  try { body = await res.json(); } catch (_) { body = null; }
  return { status: res.status, body };
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const M = await business('m'), P = await business('p'), O = ownerOf(M);
    const asked = await net.requestConnect({ parentId: P.node.id, childId: M.node.id }, P.node);
    await net.approve({ edgeId: asked.id }, M.node);
    await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
    const on = await call(O, 'POST', '/api/books/enable', { body: {} });
    if (on.status !== 200) throw new Error('enable ' + said(on));
    await require('./lib/shop-day.cjs').beganLongAgo(M);
    const grant = await call(O, 'POST', '/api/books-grants', { body: { grantee: P.id, purpose: 'bank lines', consent: true, preset: 'adviser', posting: 'adviser_posts' } });
    if (grant.status !== 201) throw new Error('grant ' + said(grant));
    const bank = (await withEntity(M.id, (h) => h.query("SELECT code FROM ledger_account WHERE entity_id = $1 AND role = 'bank' AND is_group = false ORDER BY code LIMIT 1", [M.id]))).rows[0].code;

    const rules = (change) => call(O, 'POST', '/api/books/bank/rules', { body: { conditions: [change] } });
    const rule = (side, extra) => Object.assign({ act: 'save', id: crypto.randomUUID(), side, when: { match: 'all', text: [{ field: 'description', op: 'has', value: 'paperco' }] }, answer: { type: 'expense', class: 'bank_charges', paid_from: 'bank', tax_kind: 'gst_free' }, pack: 'AU@1.0.0' }, extra);
    const line = (n, amount, words) => ({ ref: ref(n), date: D, amount_minor: amount, side: 'out', description: words || 'PAPERCO MONTHLY' });
    const bodyOf = (lines) => ({ account: bank, currency: 'AUD', lines, statement_refs: lines.map((one) => one.ref) });
    const post = (lines, who) => call(who || O, 'POST', '/api/books/bank/rules/post', { body: bodyOf(lines) });
    const entries = async () => (await withEntity(M.id, (h) => h.query("SELECT j.entry_id, j.narration FROM journal_entry j JOIN bank_rule_run r ON r.entity_id = j.entity_id AND r.entry_id = j.entry_id WHERE j.entity_id = $1 AND j.reverses_entry_id IS NULL ORDER BY j.entry_no", [M.id]))).rows;
    const runs = async () => (await withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM bank_rule_run WHERE entity_id = $1', [M.id]))).rows[0].n;
    const waitOf = (r) => (r.body && r.body.waits || [])[0] ? r.body.waits[0].reason : null;

    const paper = rule('out');
    const saved = await rules(paper);
    if (saved.status !== 201) throw new Error('save ' + said(saved));
    const off = await post([line(1, 4500)]);
    ok('off by default: nothing posted, nothing said', off.status === 200 && off.body.posted.length === 0 && off.body.waits.length === 0 && (await entries()).length === 0, said(off));

    const income = rule('in', { answer: { type: 'income', class: 'sales', paid_to: 'bank' } });
    await rules(income);
    const moneyIn = await rules({ act: 'post_on', id: income.id, limit_minor: 10000 });
    ok('never: money in is switched on', moneyIn.status === 422, said(moneyIn));

    const sw = await rules({ act: 'post_on', id: paper.id, limit_minor: 10000 });
    const seen = await call(O, 'GET', '/api/books/bank/rules');
    const mine = (seen.body.conditions || []).find((one) => one.id === paper.id);
    ok('switched on: the rule says the limit and who', sw.status === 201 && sw.body.written === 1 && seen.body.posting === true && !!mine && !!mine.posts && mine.posts.limit_minor === 10000, said(sw) + said(seen));

    const first = await post([line(1, 4500)]);
    ok('the line posts once', first.status === 200 && first.body.posted.length === 1 && (await entries()).length === 1 && (await runs()) === 1, said(first));
    const again = await post([line(1, 4500)]);
    ok('the same line again: nothing, posted before', again.body.posted.length === 0 && waitOf(again) === 'RULE_WAIT_POSTED_BEFORE' && (await entries()).length === 1, said(again));

    const two = await Promise.all([post([line(2, 4600)]), post([line(2, 4600)])]);
    ok('two calls at once on one line: exactly one entry', two[0].body.posted.length + two[1].body.posted.length === 1 && (await entries()).length === 2 && (await runs()) === 2, said(two[0]) + said(two[1]));

    const over = await post([line(3, 20000)]);
    ok('over the limit waits', waitOf(over) === 'RULE_WAIT_OVER_LIMIT', said(over));
    const own = await post([line(4, 4700, 'PAPERCO TFR')]);
    ok('an own transfer waits', waitOf(own) === 'RULE_WAIT_OWN_TRANSFER', said(own));
    const tax = await post([line(5, 4800, 'ATO PAPERCO')]);
    ok('the tax office waits', waitOf(tax) === 'RULE_WAIT_TAX_OFFICE', said(tax));

    const typed = await call(O, 'POST', '/api/books/events', { body: { kind: 'expense', class: 'bank_charges', date: D, amount_minor: 3000, paid_from: 'bank', client_ref: 'typed-' + RUN } });
    const same = await post([line(6, 3000)]);
    ok('the same amount typed by hand: waits', typed.status === 200 && waitOf(same) === 'RULE_WAIT_SAME_AMOUNT' && (await entries()).length === 2, said(typed) + said(same));

    const gone = (await entries())[0];
    const undone = await call(O, 'POST', '/api/books/entries/' + gone.entry_id + '/reverse', { body: { reason: 'not mine' } });
    const back = await post([line(1, 4500)]);
    ok('undone by a person: the line stays with the person', undone.status === 200 && waitOf(back) === 'RULE_WAIT_POSTED_BEFORE' && back.body.posted.length === 0, said(undone) + said(back));

    const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, 'editor', true, true, 'act') RETURNING identity_id, display_name", [M.bridgeId + 'e', 'Person e ' + RUN, M.id, (M.bridgeId + 'e').toLowerCase()]);
    const staff = await post([line(7, 4900)], { identity_id: row.identity_id, identity_type: 'actor', parent_entity_id: M.id, bridge_id: M.bridgeId, display_name: row.display_name });
    /* BY HAND: 2 entries stand = line 1 (4500) and line 2 (4600), one each; the reversal of line 1 carries reverses_entry_id and is not counted, the reversed entry itself still is */
    ok('never: a staff person has rules post (403)', staff.status === 403 && (await entries()).length === 2, said(staff));

    const firm = (change) => call(ownerOf(P), 'POST', '/api/books/bank/rules', { member: M.id, body: { conditions: [change] } });
    await rules({ act: 'post_off', id: paper.id });
    const byFirm = await firm({ act: 'post_on', id: paper.id, limit_minor: 10000 });
    ok('the firm that may post switches it on', byFirm.status === 201 && byFirm.body.written === 1, said(byFirm));
    await call(O, 'POST', '/api/books-grants/' + grant.body.grant_id + '/revoke', { body: {} });
    const ended = await post([line(8, 5100)]);
    ok('that access ended: waits', waitOf(ended) === 'RULE_WAIT_SWITCHER' && ended.body.posted.length === 0, said(ended));

    await rules({ act: 'post_off', id: paper.id });
    const stopped = await post([line(9, 5200)]);
    ok('switched off: nothing posted, nothing said', stopped.body.posted.length === 0 && stopped.body.waits.length === 0, said(stopped));

    /* the seats, asked again at the switch and at every run. BY HAND: none of these lines is posted, so the entries stay as they are */
    const policy = require(path.join(API, 'lib', 'policy.js'));
    const stand = (await entries()).length;
    const none = async (r) => r.body.posted && r.body.posted.length === 0 && (await entries()).length === stand;
    const personOfShop = async (tag, whole) => {
      const { rows: [made] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, 'editor', $5, true, 'manager') RETURNING identity_id, display_name", [M.bridgeId + tag, 'Person ' + tag + ' ' + RUN, M.id, (M.bridgeId + tag).toLowerCase(), whole]);
      return { identity_id: made.identity_id, identity_type: 'actor', parent_entity_id: M.id, bridge_id: M.bridgeId, display_name: made.display_name };
    };
    const change = (who, what) => call(who, 'POST', '/api/books/bank/rules', { body: { conditions: [what] } });
    const onBy = (who) => change(who, { act: 'post_on', id: paper.id, limit_minor: 10000 });
    const becomes = (who, column, value) => query('UPDATE identities SET ' + column + ' = $1 WHERE identity_id = $2', [value, who.identity_id]);

    /* requirement 21: "a manager of one branch" is that only where there is a branch; in a business without one the manager holds the whole business, flag or not */
    const placed = await query("INSERT INTO cb_entity (bridge_id, name, mode, owner_scope, path, claimed) SELECT 'BR' || bridge_id, 'Branch', 'b2b', 'entity', path || 'br'::ltree, true FROM cb_entity WHERE bridge_id = $1", [M.bridgeId]);
    if (placed.rowCount !== 1) throw new Error('the branch under the shop was not placed: ' + placed.rowCount);
    const keeper = await personOfShop('k', true), branch = await personOfShop('br', false);
    const branchPosts = await post([line(20, 6100)], branch), branchSwitches = await onBy(branch);
    ok('never: a manager of one branch posts or switches (403)', branchPosts.status === 403 && branchSwitches.status === 403 && (await entries()).length === stand, said(branchPosts) + said(branchSwitches));

    const byKeeper = await onBy(keeper);
    await policy.set(M.id, { books_owner_approves: 'on' });
    const keeperPosts = await post([line(21, 6200)], keeper), keeperSwitches = await onBy(keeper);
    ok('never: a bookkeeper posts or switches where the owner approves first (403)', byKeeper.status === 201 && keeperPosts.status === 403 && keeperSwitches.status === 403 && (await entries()).length === stand, said(byKeeper) + said(keeperPosts) + said(keeperSwitches));
    const held = await post([line(22, 6300)]);
    ok('and a rule that bookkeeper switched on waits for the owner too', (await none(held)) && waitOf(held) === 'RULE_WAIT_SWITCHER', said(held));
    await policy.set(M.id, { books_owner_approves: 'off' });

    await becomes(keeper, 'access_level', 'viewer');
    const viewOnly = await post([line(23, 6400)]);
    ok('the person who switched it on became view only: waits', (await none(viewOnly)) && waitOf(viewOnly) === 'RULE_WAIT_SWITCHER', said(viewOnly));
    await becomes(keeper, 'access_level', 'editor');
    await becomes(keeper, 'whole_entity', false);
    const oneBranch = await post([line(24, 6500)]);
    ok('the person who switched it on now manages one branch: waits', (await none(oneBranch)) && waitOf(oneBranch) === 'RULE_WAIT_SWITCHER', said(oneBranch));

    await onBy(O);
    const bankId = (await withEntity(M.id, (h) => h.query('SELECT account_id FROM ledger_account WHERE entity_id = $1 AND code = $2', [M.id, bank]))).rows[0].account_id;
    let running;
    await withEntity(M.id, async (h) => {
      await require(path.join(API, 'lib', 'xact-lock.js')).lockKeys(h, M.id, ['bankrule|' + bankId]); /* the run waits here, after it has read the rules */
      running = post([line(25, 6600)]);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await rules({ act: 'post_off', id: paper.id });
    });
    const during = await running;
    ok('switched off while the run goes on: that line is not posted', (await none(during)) && waitOf(during) === 'RULE_WAIT_RULE_CHANGED', said(during));

    const history = (await withEntity(M.id, (h) => h.query("SELECT by, old, new FROM books_change_log WHERE entity_id = $1 AND table_name = 'bank_rule' AND row_id = $2 ORDER BY at, id", [M.id, paper.id]))).rows;
    ok('every switch is in the history with who', history.length >= 4 && history.every((row) => !!row.by) && history.some((row) => row.by === keeper.identity_id) && history.some((row) => row.new === 'off'), JSON.stringify(history));

    await rules({ act: 'post_on', id: paper.id, limit_minor: 10000 });
    const against = rule('out', { answer: { type: 'expense', class: 'rent', paid_from: 'bank' } });
    const refused = await rules(against);
    ok('a second rule that goes against the first is refused when saved, nothing kept', !!refused.body && refused.body.code === 'BANK_RULE_AGAINST_ANOTHER' && !(await call(O, 'GET', '/api/books/bank/rules')).body.conditions.some((one) => one.id === against.id), JSON.stringify([refused.status, refused.body]).slice(0, 400));
    await rules(Object.assign({ first: true }, against));
    const differ = await post([line(10, 5300)]);
    ok('never: two rules that differ post', waitOf(differ) === 'RULE_WAIT_TWO_RULES' && differ.body.posted.length === 0, said(differ));

    /* the person's order: a rule that only suggests stands first, the switched-on one below it, with another account */
    const rent = (await call(O, 'GET', '/api/books/bank/rules')).body.conditions.find((one) => one.id !== paper.id && one.side === 'out');
    await rules({ act: 'down', id: rent.id });
    await rules({ act: 'up', id: rent.id });
    const order = (await call(O, 'GET', '/api/books/bank/rules')).body.conditions;
    const placeOf = (id) => (order.find((one) => one.id === id) || {}).place;
    const stoodBefore = (await entries()).length;
    const suggested = await post([line(26, 7700)]);
    ok('never: a suggesting rule placed first is passed over: no entry, the line waits, the reason reads', placeOf(rent.id) < placeOf(paper.id) && !!rent && suggested.body.posted.length === 0 && (await entries()).length === stoodBefore && waitOf(suggested) === 'RULE_WAIT_TWO_RULES' && suggested.body.waits[0].why === 'Two rules answer differently: choose.', said(suggested) + JSON.stringify(order.map((one) => [one.id, one.place])));

    /* three seats that must refuse, each a new grant of the same firm; BY HAND the entries stay as they are before and after */
    const before = (await entries()).length;
    const refusedUnder = async (what, terms, role) => {
      const given = await call(O, 'POST', '/api/books-grants', { body: Object.assign({ grantee: P.id, purpose: 'bank lines', consent: true }, terms) });
      if (given.status !== 201) throw new Error('grant ' + what + ' ' + said(given));
      const asked2 = await call(ownerOf(P), 'POST', '/api/books/bank/rules/post', { member: M.id, role, body: bodyOf([line(11, 5400)]) });
      const switched = await call(ownerOf(P), 'POST', '/api/books/bank/rules', { member: M.id, role, body: { conditions: [{ act: 'post_on', id: paper.id, limit_minor: 10000 }] } });
      ok('never: ' + what + ' posts or switches (403)', asked2.status === 403 && switched.status === 403 && (await entries()).length === before, said(asked2) + said(switched));
      await call(O, 'POST', '/api/books-grants/' + given.body.grant_id + '/revoke', { body: {} });
    };
    await refusedUnder('a firm whose lines the owner approves first', { preset: 'adviser', posting: 'owner_approves' });
    await refusedUnder('a firm with a limit per entry', { preset: 'adviser', posting: 'adviser_posts', posting_cap_minor: 100000, posting_cap_currency: 'AUD' });
    await refusedUnder('an auditor', { preset: 'auditor' }, 'auditor');
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
