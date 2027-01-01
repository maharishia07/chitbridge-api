'use strict';
/**
 * tests/bank-rules-post-tax.realstack.cjs - the entry a rule writes, its tax, its limits and the rule that has posted, on a REAL Postgres as cb_app, through the real routes.
 * HAND-COMPUTED  AU, registered, 10% inside the price. Each line: Dr the expense (net), Dr the input tax ledger (tax), Cr the bank (the line).
 *   55.00 = 50.00 + 5.00 · 82.50 = 75.00 + 7.50 · 82.51 = 75.01 + 7.50 · 55.55 = 50.50 + 5.05 · 0.05 = 0.05, no tax line · GST-free 44.00 and input-taxed 33.00: the whole line.
 *   Month total: a rule "monthco" up to 100.00 this month: 60.00 posts, 40.01 waits (100.01), 40.00 posts (100.00).
 *   Registration began after the line: waits. Said not registered, no tax on the books: 22.00 whole; with tax on the books: waits. Nobody said: waits.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-rules-post-tax.realstack.cjs   (needs b980 and b982)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'rulestax_test_secret_at_least_32_chars_pad_';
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
  try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const Setup = require(path.join(API, 'lib', 'country-setup.js'));
const EXPECTED = 25; /* the checks below, counted: 7 entries, correct, invoice, 3 statement, second account, paper,switch-on, month, 2 deletes, 2 undo, 5 registration; fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 800);
const RUN = 'rt' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const D = shopDayAt(-10, 'Australia/Sydney');
const AFTER_D = shopDayAt(-5, 'Australia/Sydney');

async function call(who, method, route, body, more) {
  const headers = Object.assign({ 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'rt-' + crypto.randomUUID() }, more);
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let answered = null;
  try { answered = await res.json(); } catch (_) { answered = null; }
  return { status: res.status, body: answered };
}
/** an AU shop with its books on → the calls made as its owner */
async function shop(tag, tax) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Rules tax ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  const id = identity.identity_id, who = { identity_id: id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
  await net.nodeOf(id, { ensure: true });
  const say = (answer, more) => withEntity(id, (h) => Setup.save(h, id, Object.assign({ country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: answer, source: { tax: 'typed' } }, more), id));
  if (tax) await say(tax);
  const on = await call(who, 'POST', '/api/books/enable', {});
  if (on.status !== 200) throw new Error('enable ' + said(on));
  await require('./lib/shop-day.cjs').beganLongAgo(id);
  const bank = (await withEntity(id, (h) => h.query("SELECT code FROM ledger_account WHERE entity_id = $1 AND role = 'bank' AND is_group = false ORDER BY code LIMIT 1", [id]))).rows[0].code;
  const fp = (RUN + tag).replace(/[^0-9a-f]/g, 'c').padEnd(24, 'c').slice(0, 24);
  let n = 0;
  const change = (what) => call(who, 'POST', '/api/books/bank/rules', { conditions: [what] });
  /** a saved money-out rule for one word → its id */
  const rule = async (word, taxKind, extra) => {
    const id_ = crypto.randomUUID();
    const answer = Object.assign({ type: 'expense', class: 'bank_charges', paid_from: 'bank' }, taxKind ? { tax_kind: taxKind } : {});
    const saved = await change({ act: 'save', id: id_, side: 'out', when: Object.assign({ match: 'all', text: [{ field: 'description', op: 'has', value: word }] }, extra), answer, pack: 'AU@1.0.0' });
    if (saved.status !== 201) throw new Error('save ' + word + ' ' + said(saved));
    return id_;
  };
  const switchOn = (ruleId) => change({ act: 'post_on', id: ruleId, limit_minor: 100000 });
  const line = (amount, word) => ({ ref: 'bank:' + fp + '-' + ++n, date: D, amount_minor: amount, side: 'out', description: word.toUpperCase() });
  const post = (one, more) => call(who, 'POST', '/api/books/bank/rules/post', Object.assign({ account: bank, currency: 'AUD', lines: [one], statement_refs: [one.ref] }, more));
  return { id, who, bank, say, change, rule, switchOn, line, post };
}
const waitOf = (r) => ((r.body && r.body.waits) || [])[0] ? r.body.waits[0].reason : null;
const postedOf = (r) => ((r.body && r.body.posted) || [])[0];
/** the entry's lines as [ledger role, dr, cr], by role */
async function linesOf(shopId, entryId) {
  const { rows } = await withEntity(shopId, (h) => h.query('SELECT la.role, li.dr_minor::int AS dr, li.cr_minor::int AS cr FROM journal_line li JOIN ledger_account la ON la.entity_id = li.entity_id AND la.account_id = li.account_id WHERE li.entity_id = $1 AND li.entry_id = $2', [shopId, entryId]));
  return JSON.stringify(rows.map((r) => [r.role, r.dr, r.cr]).sort());
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-correct.js')));
  app.use('/api/books-grants',require(path.join(API, 'routes', 'books-grants.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const INPUT = require(path.join(API, 'lib', 'country')).packFor('AU').taxLedgers.gst.input;
  const want = (net_, tax) => JSON.stringify([['bank', 0, net_ + tax], ['bank_charges', net_, 0]].concat(tax ? [[INPUT, tax, 0]] : []).sort());
  try {
    const registered = { registered: true, number: '12345679016', scheme: 'regular' };
    const M = await shop('m', registered);
    const taxable = await M.rule('alphaco', 'taxable'), free = await M.rule('freeco', 'gst_free'), bankFee = await M.rule('feeco', 'input_taxed');
    for (const id of [taxable, free, bankFee]) { const on = await M.switchOn(id); if (on.status !== 201) throw new Error('switch ' + said(on)); }
    const posted = async (word, amount, net_, tax, more) => {
      const got = await M.post(M.line(amount, word), more);
      const entry = postedOf(got);
      const there = entry ? await linesOf(M.id, entry.entry_id) : null;
      ok((amount / 100).toFixed(2) + ' ' + word + ': ' + (net_ / 100).toFixed(2) + ' + ' + (tax / 100).toFixed(2), there === want(net_, tax), said(got) + there);
      return entry;
    };
    const first = await posted('alphaco', 5500, 5000, 500);
    await posted('alphaco', 8250, 7500, 750);
    const over82 = await posted('alphaco', 8251, 7501, 750);
    /* a free-hand line on the same money, the same day: the books say no while the invoice is not confirmed, and nothing changes */
    const moveTo = [{ account: 'bank_charges', dr_minor: 8251, cr_minor: 0 }, { account: M.bank, dr_minor: 0, cr_minor: 8251 }];
    const corrected = over82 ? await call(M.who, 'POST', '/api/books/entries/' + over82.entry_id + '/correct', { reason: 'other account', client_ref: 'cor-' + RUN, lines: moveTo }) : null;
    ok('Correct is refused on the entry that waits for its tax invoice', !!corrected && corrected.status >= 400 && /waiting for the supplier/.test(JSON.stringify(corrected.body)) && (await linesOf(M.id, over82.entry_id)) === want(7501, 750), corrected && said(corrected));
    await posted('alphaco', 5555, 5050, 505);
    await posted('alphaco', 5, 5, 0);
    await posted('freeco', 4400, 4400, 0);
    await posted('feeco', 3300, 3300, 0);

    const waiting = await call(M.who, 'GET', '/api/books/attention?from=' + D + '&to=' + D);
    ok('only the 82.51 line asks for its tax invoice', waiting.status === 200 && waiting.body.no_tax_invoice === 1, said(waiting));

    const fileOf = async (biz) => (await withEntity(biz.id, (h) => h.query("INSERT INTO bank_statement_file (entity_id, account_id, period_from, period_to, currency, sha256, attachment_id, name, size, mime, source) SELECT $1, account_id, $2::date, $2::date, 'AUD', $3, gen_random_uuid(), 'statement.csv', 10, 'text/csv', 'owner' FROM ledger_account WHERE entity_id = $1 AND code = $4 RETURNING id::text AS id", [biz.id, D, crypto.randomBytes(32).toString('hex'), biz.bank]))).rows[0].id;
    const carried = async (got) => (postedOf(got) ? ((await withEntity(M.id, (h) => h.query('SELECT file_id::text AS file_id FROM journal_entry WHERE entity_id = $1 AND entry_id = $2', [M.id, postedOf(got).entry_id]))).rows[0] || {}).file_id : null);
    const fileId = await fileOf(M);
    const tied = await M.post(M.line(6600, 'alphaco'), { statement_file_id: fileId });
    ok('the owner\'s entry carries the statement it came from', (await carried(tied)) === fileId, said(tied));

    const P = await shop('p', registered);
    const asked = await net.requestConnect({ parentId: (await net.nodeOf(P.id)).id, childId: (await net.nodeOf(M.id)).id }, await net.nodeOf(P.id));
    await net.approve({ edgeId: asked.id }, await net.nodeOf(M.id));
    const grant = await call(M.who, 'POST', '/api/books-grants', { grantee: P.id, purpose: 'bank lines', consent: true, preset: 'adviser', posting: 'adviser_posts' });
    if (grant.status !== 201) throw new Error('grant ' + said(grant));
    const firmLine = M.line(6700, 'alphaco');
    const byFirm = await call(P.who, 'POST', '/api/books/bank/rules/post', { account: M.bank, currency: 'AUD', lines: [firmLine], statement_refs: [firmLine.ref], statement_file_id: fileId }, { 'x-books-for': M.id, 'x-books-role': 'adviser' });
    ok('the firm\'s entry carries it too', (await carried(byFirm)) === fileId, said(byFirm));

    const foreign = await M.post(M.line(6800, 'alphaco'), { statement_file_id: await fileOf(P) });
    ok('a statement of another book is refused and nothing is posted', foreign.status === 422 && !postedOf(foreign), said(foreign));

    const main_ = (await withEntity(M.id, (h) => h.query('SELECT parent_id FROM ledger_account WHERE entity_id = $1 AND code = $2', [M.id, M.bank]))).rows[0];
    const added = await call(M.who, 'POST', '/api/books/accounts', { name: 'Second bank ' + RUN, parent_id: main_.parent_id });
    if (added.status >= 300) throw new Error('account ' + said(added));
    const second = added.body.account.code;
    const onSecond = M.line(6900, 'alphaco');
    const there = await call(M.who, 'POST', '/api/books/bank/rules/post', { account: second, currency: 'AUD', lines: [onSecond], statement_refs: [onSecond.ref] });
    const credited = postedOf(there) ? (await withEntity(M.id, (h) => h.query('SELECT la.code FROM journal_line li JOIN ledger_account la ON la.entity_id = li.entity_id AND la.account_id = li.account_id WHERE li.entity_id = $1 AND li.entry_id = $2 AND li.cr_minor > 0', [M.id, postedOf(there).entry_id]))).rows.map((r) => r.code) : [];
    ok('a second bank account: the entry is credited to it', JSON.stringify(credited) === JSON.stringify([second]), said(there) + JSON.stringify(credited));

    /* a paper chosen on the + Entry sheet goes with the entry (POST /events `attachment`) */
    const withPaper = await call(M.who, 'POST', '/api/books/events', { kind: 'expense', class: 'bank_charges', date: D, amount_minor: 1234, paid_from: 'bank', client_ref: 'paper-' + RUN, attachment: { name: 'receipt.pdf', data: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 made-up receipt').toString('base64') } });
    const papers = withPaper.status === 200 ? (await withEntity(M.id, (h) => h.query('SELECT name FROM cb_attachment WHERE entity_id = $1 AND entry_id = $2', [M.id, withPaper.body.entry_id]))).rows : [];
    ok('the paper sent with an entry is kept on it', papers.length === 1 && papers[0].name === 'receipt.pdf', said(withPaper) + JSON.stringify(papers));

    const noKind = await M.rule('noneco', null);
    const refusedOn = await M.switchOn(noKind);
    ok('registered: a rule with no tax kind is not switched on', refusedOn.status === 422, said(refusedOn));

    const month = await M.rule('monthco', 'gst_free', { month_total_to_minor: 10000 });
    await M.switchOn(month);
    const one = await M.post(M.line(6000, 'monthco')), two = await M.post(M.line(4001, 'monthco')), three = await M.post(M.line(4000, 'monthco'));
    ok('month total: 60.00 posts, 100.01 waits, 100.00 posts', !!postedOf(one) && waitOf(two) === 'RULE_WAIT_OVER_MONTH' && !!postedOf(three), said(one) + said(two) + said(three));

    const forgot = await M.change({ act: 'forget', id: taxable });
    const list = await call(M.who, 'GET', '/api/books/bank/rules');
    ok('a rule that has posted is not deleted', forgot.status === 422 && forgot.body.code === 'BANK_RULE_HAS_POSTED' && list.body.conditions.some((r) => r.id === taxable), said(forgot));
    const unused = await M.change({ act: 'forget', id: noKind });
    ok('a rule that never posted is deleted', unused.status === 201 && !unused.body.conditions.some((r) => r.id === noKind), said(unused));

    const undone = await call(M.who, 'POST', '/api/books/entries/' + first.entry_id + '/reverse', { reason: 'not mine' });
    const net0 = undone.status === 200 ? (await withEntity(M.id, (h) => h.query('SELECT la.role, sum(li.dr_minor - li.cr_minor)::int AS net FROM journal_line li JOIN journal_entry je ON je.entity_id = li.entity_id AND je.entry_id = li.entry_id JOIN ledger_account la ON la.entity_id = li.entity_id AND la.account_id = li.account_id WHERE li.entity_id = $1 AND (je.entry_id = $2 OR je.reverses_entry_id = $2) GROUP BY la.role', [M.id, first.entry_id]))).rows : [];
    ok('Undo takes the whole entry back, tax too', net0.length === 3 && net0.every((r) => r.net === 0), said(undone) + JSON.stringify(net0));
    const again = await M.post({ ref: 'bank:' + (RUN + 'm').replace(/[^0-9a-f]/g, 'c').padEnd(24, 'c').slice(0, 24) + '-1', date: D, amount_minor: 5500, side: 'out', description: 'ALPHACO' });
    ok('the undone line is not posted by a rule again', waitOf(again) === 'RULE_WAIT_POSTED_BEFORE', said(again));

    /* a rule switched on while the shop was not registered, then the shop registers */
    const N = await shop('n', { registered: false });
    const plain = await N.rule('noneco', null);
    await N.switchOn(plain);
    const whole = await N.post(N.line(2200, 'noneco'));
    const wholeLines = postedOf(whole) ? await linesOf(N.id, postedOf(whole).entry_id) : null;
    ok('not registered: the whole 22.00 is the expense', wholeLines === want(2200, 0), said(whole) + wholeLines);
    await N.say(registered);
    const nowNo = await N.post(N.line(2300, 'noneco'));
    ok('registered now, the rule names no tax kind: waits', waitOf(nowNo) === 'RULE_WAIT_NO_TAX_KIND', said(nowNo));

    const late = await shop('r', Object.assign({ registered_on: AFTER_D }, registered));
    const lateRule = await late.rule('alphaco', 'taxable');
    await late.switchOn(lateRule);
    const before = await late.post(late.line(5500, 'alphaco'));
    ok('a line before the registration began waits', waitOf(before) === 'RULE_WAIT_GST', said(before));

    await M.say({ registered: false }, { confirm_deregister: true });
    const stopped = await M.post(M.line(7700, 'alphaco'));
    ok('not registered now, tax already on the books: waits', waitOf(stopped) === 'RULE_WAIT_GST', said(stopped));

    /* nobody has said whether the shop is registered: its books do not open at all, so nothing can post (the line's own wait for it is in tests/bank-rules-post-tax.test.cjs) */
    const unopened = await shop('k', null).then(() => 'opened', (e) => e.message);
    ok('nobody has said whether the shop is registered: the books do not open', /COUNTRY_SETUP_PENDING/.test(unopened), unopened);
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
