'use strict';
/**
 * tests/bank-rules-autopost.realstack.cjs - rules that post by themselves, 31 Dec 2026, on a REAL Postgres as cb_app (RLS on), through the real routes.
 * HAND-COMPUTED  AU shop M (registered for GST), firm P with an adviser_posts grant. D = 10 days ago.
 *   money in: rent_received, gst, month total 500.00, limit 200.00. 110.00 posts: income 100.00 and tax 10.00; a REFUND line waits; 450.00 more is over the month
 *   a rule with names paperco / acme posts "word" names only; the line says which name took it
 *   save with post_limit_minor: switched on in the same save; a refused switch saves nothing
 *   taking a name out keeps posting; adding one without post_limit_minor switches it off
 *   a group with post_to_minor 30.00: 45.00 in that group waits, the other group posts
 *   the firm switches on, then loses the cost figures: the line waits and the rule says it is waiting
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-rules-autopost.realstack.cjs   (needs b980 and b982)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'autopost_test_secret_at_least_32_chars_pad_';
process.env.BOOKS_BANK_CONDITIONS = '1';
process.env.BOOKS_BANK_AUTOPOST = '1';
const { shopDayAt } = require('./lib/shop-day.cjs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = (req, res, next) => {
  if (req.identity) return next();
  try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const EXPECTED = 21; /*the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 800);
const RUN = 'ap' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const FP = (RUN.replace(/[^0-9a-f]/g, 'c') + 'c'.repeat(24)).slice(0, 24);
const ref = (n) => 'bank:' + FP + '-' + n;
const D = shopDayAt(-10, 'Australia/Sydney');
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Autopost ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
async function call(who, method, route, opts) {
  const o = opts || {};
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'ap-' + crypto.randomUUID() };
  if (o.member) Object.assign(headers, { 'x-books-for': o.member, 'x-books-role': 'adviser' });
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
    const words = (values, more) => Object.assign({ match: 'all', text: [{ field: 'description', op: 'word', values }] }, more);
    const rule = (side, when, answer, more) => Object.assign({ act: 'save', id: crypto.randomUUID(), side, when, answer, pack: 'AU@1.0.0' }, more);
    const expense = { type: 'expense', class: 'bank_charges', paid_from: 'bank', tax_kind: 'gst_free' };
    const income = { type: 'other_income', class: 'rent_received', paid_to: 'bank', tax_kind: 'taxable' };
    const line = (n, amount, description, side) => ({ ref: ref(n), date: D, amount_minor: amount, side: side || 'out', description });
    const post = (one) => call(O, 'POST', '/api/books/bank/rules/post', { body: { account: bank, currency: 'AUD', lines: [one], statement_refs: [one.ref] } });
    const stored = async (id) => ((await call(O, 'GET', '/api/books/bank/rules')).body.conditions || []).find((one) => one.id === id);
    const waitOf = (r) => ((r.body && r.body.waits || [])[0] || {}).reason || null;
    const entryLines = async (entry) => (await withEntity(M.id, (h) => h.query('SELECT l.dr_minor / 100.0 AS debit, l.cr_minor / 100.0 AS credit, a.role FROM journal_line l JOIN ledger_account a ON a.entity_id = l.entity_id AND a.account_id = l.account_id WHERE l.entity_id = $1 AND l.entry_id = $2', [M.id, entry]))).rows;

    /* money in */
    const rent = rule('in', words(['tenant'], { month_total_to_minor: 50000 }), income, { post_limit_minor: 20000 });
    const saved = await rules(rent);
    ok('saved and switched on in one save', saved.status === 201 && ((await stored(rent.id)).posts || {}).limit_minor === 20000, said(saved));
    const first = await post(line(1, 11000, 'TENANT UNIT 4', 'in'));
    const made = first.body && (first.body.posted || [])[0];
    const sides = made ? await entryLines(made.entry_id) : [];
    const creditOf = (role) => sides.filter((one) => one.role === role).reduce((all, one) => all + Number(one.credit), 0);
    ok('110.00 in posts as income 100.00 and the tax 10.00', !!made && made.took === 'tenant' && creditOf('rent_received') === 100 && sides.reduce((all, one) => all + Number(one.credit), 0) === 110, said(first) + JSON.stringify(sides));
    const refund = await post(line(2, 1100, 'TENANT REFUND', 'in'));
    ok('a refund is not taken as income', waitOf(refund) === 'RULE_WAIT_NOT_INCOME' && refund.body.waits[0].took === 'tenant', said(refund));
    const over = await post(line(3, 19700, 'TENANT UNIT 5', 'in'));
    const month = await post(line(4, 19800, 'TENANT UNIT 6', 'in'));
    const past = await post(line(5, 10900, 'TENANT UNIT 7', 'in'));
    ok('the month total holds: 110 + 197 + 198 = 505, over 500',over.body.posted.length === 1 && waitOf(month) === 'RULE_WAIT_OVER_MONTH' && past.body.posted.length === 1, said(over) + said(month) + said(past));

    /* many names, one rule */
    const names = rule('out', words(['paperco', 'acme']), expense, { post_limit_minor: 10000 });
    await rules(names);
    const acme = await post(line(6, 4500, 'EFTPOS ACME 0031'));
    ok('a name of the rule posts, and the line says which', acme.body.posted.length === 1 && acme.body.posted[0].took === 'acme', said(acme));
    const inside = await post(line(7, 4600, 'ACMEX STORE'));
    ok('a word inside another word is not taken', inside.body.posted.length === 0 && inside.body.waits.length === 0, said(inside));
    const fewer = await rules(Object.assign({}, names, { when: words(['acme']), post_limit_minor: undefined }));
    ok('a name taken out keeps posting', fewer.status === 201 && !!(await stored(names.id)).posts, said(fewer));
    const more = await rules(Object.assign({}, names, { when: words(['acme', 'zenith']), post_limit_minor: undefined }));
    ok('a name added with no limit in the save switches posting off', more.status === 201 && !(await stored(names.id)).posts, said(more));
    const again = await rules(Object.assign({}, names, { when: words(['acme', 'zenith', 'beta']), post_limit_minor: 10000 }));
    ok('a name added with its limit in the save keeps posting', again.status === 201 && ((await stored(names.id)).posts || {}).limit_minor === 10000, said(again));
    const bad = await rules(Object.assign({}, names, { when: words(['card']), post_limit_minor: 10000 }));
    const kept = await stored(names.id);
    ok('a refused switch saves nothing', bad.status === 422 && kept.when.text[0].values.length === 3 && !!kept.posts, said(bad) + JSON.stringify(kept));

    /* a lower limit on one group */
    const groups = rule('out', words(['harbour'], { any_of: [{ text: [{ field: 'description', op: 'word', value: 'marina' }], post_to_minor: 3000 }] }), expense, { post_limit_minor: 10000 });
    const two = await rules(groups);
    const low = await post(line(8, 4700, 'MARINA FEE'));
    const high = await post(line(9, 4800, 'HARBOUR FEE'));
    ok('the group with 30.00 waits at 47.00, the other posts 48.00', two.status === 201 && waitOf(low) === 'RULE_WAIT_OVER_LIMIT' && high.body.posted.length === 1, said(two) + said(low) + said(high));

    /* the entry carries the bank line's words */
    const narration = (await withEntity(M.id, (h) => h.query('SELECT narration FROM journal_entry WHERE entity_id = $1 AND entry_id = $2', [M.id, high.body.posted[0] && high.body.posted[0].entry_id]))).rows[0];
    ok('the entry says which bank line it was', !!narration && /^Bank statement \d{4}-\d{2}-\d{2}: HARBOUR FEE$/.test(narration.narration), JSON.stringify(narration));

    /* switched off and on again */
    await rules({ act: 'off', id: groups.id });
    const whileOff = await post(line(11, 5100, 'HARBOUR FEE 3'));
    const onAgain = await rules({ act: 'on', id: groups.id });
    ok('off posts nothing; on again posts by itself as before', whileOff.body.posted.length === 0 && onAgain.status === 201 && !onAgain.body.note && ((await stored(groups.id)).posts || {}).limit_minor === 10000, said(whileOff) + said(onAgain));

    /* a tax kind the country does not name */
    const odd = rule('out', words(['oddco']), Object.assign({}, expense, { tax_kind: 'gst_10' }));
    const oddSaved = await rules(odd);
    ok('an unknown tax kind is refused at save', oddSaved.status === 422 && !(await stored(odd.id)), said(oddSaved));

    /* what the entry says of its rule is the posting's own: the limit changed to 100.00 (a rule that posted is kept: it cannot be forgotten), it still says 200.00 (20000) */
    const kept20 = rule('out', words(['kestrel']), expense, { post_limit_minor: 20000 });
    await rules(kept20);
    const by = (await post(line(13, 5300, 'KESTREL FEE'))).body.posted[0];
    const lower = await rules(Object.assign({}, kept20, { post_limit_minor: 10000 }));
    const gone = await rules({ act: 'forget', id: kept20.id });
    const read = [{ entry_id: by && by.entry_id }];
    await withEntity(M.id, (h) => require(path.join(API, 'lib', 'books-narration.js')).markByRule(h, M.id, read));
    ok('limit changed to 100.00, delete refused as for every rule that posted: the entry still says up to 200.00', lower.status === 201 && gone.status === 422 && gone.body.code === 'BANK_RULE_HAS_POSTED' && !!read[0].by_rule && read[0].by_rule.limit_minor === 20000, said(lower) + said(gone) + JSON.stringify(read));

    /* a seat that may only look */
    const person = async (tag, level) => {
      const { rows: [made] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, $5, true, true, 'manager') RETURNING identity_id, display_name", [M.bridgeId + tag, 'Person ' + tag + ' ' + RUN, M.id, (M.bridgeId + tag).toLowerCase(), level]);
      return { identity_id: made.identity_id, identity_type: 'actor', parent_entity_id: M.id, bridge_id: M.bridgeId, display_name: made.display_name, access_level: level, whole_entity: true, can_see_costs: true, hat: 'manager' };
    };
    const viewer = await person('v', 'viewer'), keeper = await person('k', 'editor');
    const looked = await call(viewer, 'POST', '/api/books/bank/rules/post', { body: { account: bank, currency: 'AUD', lines: [line(12, 5200, 'HARBOUR FEE 4')], statement_refs: [ref(12)] } });
    ok('a view-only person has nothing posted (403)', looked.status === 403, said(looked));

    /* switched on again by somebody who may not have rules post */
    await require(path.join(API, 'lib', 'policy.js')).set(M.id, { books_owner_approves: 'on' });
    await rules({ act: 'off', id: groups.id });
    const byKeeper = await call(keeper, 'POST', '/api/books/bank/rules', { body: { conditions: [{ act: 'on', id: groups.id }] } });
    ok('on again by a bookkeeper whose entries wait: the rule only suggests, and says so', byKeeper.status === 201 && /only suggests/.test(String(byKeeper.body.note)) && !(await stored(groups.id)).posts, said(byKeeper));
    await require(path.join(API, 'lib', 'policy.js')).set(M.id, { books_owner_approves: 'off' });
    await rules({ act: 'post_on', id: groups.id, limit_minor: 10000 });

    /* a line inside a signed range: a shop with no entries signs off the day, then a line of that day is read */
    const N = await business('n'), owner = ownerOf(N);
    await withEntity(N.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, N.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false }, source: { tax: 'typed' } }, N.id));
    await call(owner, 'POST', '/api/books/enable', { body: {} });
    /* ARM: this shop has no entry, so its books begin on the switch-on day; on the 1st to 10th of a month D would lie in the month before them and could not be signed off */
    await require('./lib/shop-day.cjs').beganLongAgo(N, { at: D + 'T02:00:00Z' });
    require(path.join(API, 'lib', 'books-hooks')).forget(N.id);
    const nBank = (await withEntity(N.id, (h) => h.query("SELECT code FROM ledger_account WHERE entity_id = $1 AND role = 'bank' AND is_group = false ORDER BY code LIMIT 1", [N.id]))).rows[0].code;
    const wharf = rule('out', words(['wharf']), expense, { post_limit_minor: 10000 });
    const nSaved = await call(owner, 'POST', '/api/books/bank/rules', { body: { conditions: [wharf] } });
    const sign = await call(owner, 'POST', '/api/books/bank/statements', { body: { account: nBank, period_from: D, period_to: D, opening_minor: 0, closing_bank_minor: 0, closing_books_minor: 0, difference_minor: 0, exceptions_minor: 0, unmatched_lines: 0, currency: 'AUD', file_hash: crypto.randomBytes(8).toString('hex') } });
    const inside2 = await call(owner, 'POST', '/api/books/bank/rules/post', { body: { account: nBank, currency: 'AUD', lines: [line(13, 4400, 'WHARF FEE')], statement_refs: [ref(13)] } });
    ok('a line inside a signed range waits', nSaved.status === 201 && sign.status < 300 && inside2.body.posted.length === 0 && waitOf(inside2) === 'RULE_WAIT_SIGNED_OFF', said(nSaved) + said(sign) + said(inside2));

    /* the firm, and the cost figures */
    const byFirm = await call(ownerOf(P), 'POST', '/api/books/bank/rules', { member: M.id, body: { conditions: [{ act: 'post_on', id: groups.id, limit_minor: 10000 }] } });
    ok('the firm that may post switches it on', byFirm.status === 201 && byFirm.body.written === 1, said(byFirm));
    const blind = await call(O, 'PATCH', '/api/books-grants/' + grant.body.grant_id, { body: { can_see_costs: false } });
    const stopped = await post(line(10, 4900, 'HARBOUR FEE 2'));
    ok('the firm lost the cost figures: the line waits', blind.status === 200 && stopped.body.posted.length === 0 && waitOf(stopped) === 'RULE_WAIT_SWITCHER', said(blind) + said(stopped));
    const row = await stored(groups.id);
    ok('and the rule says it is waiting', !!row.posts && /^Waiting/.test(String(row.posts.waiting || '')), JSON.stringify(row));
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
