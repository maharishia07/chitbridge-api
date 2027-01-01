'use strict';
/**
 * tests/books-entry-correct.realstack.cjs - POST /entries/:id/correct on a REAL Postgres as cb_app (RLS on), through the real routes and the real grant front.
 * HAND-COMPUTED  AU shop. X and Y are its first two expense ledgers, B its bank. D = 10 days ago.
 *   wrong entry: Dr X 100.00 · Cr B 100.00. Corrected to Dr Y 80.00 · Cr B 80.00
 *     -> two new entries (the reversal and the new one); net over all three: X 0, Y +8000, B -8000; the new one names the old, the reversal names the new
 *   the same press again: the same two numbers, duplicate, nothing new · the same client_ref with 90.00: 409 EVENT_REF_REUSED, nothing new
 *   lines that do not balance: refused, the old entry NOT reversed · a second correction of a corrected entry: 409 ALREADY_REVERSED, nothing new
 *   no reason: refused · no client_ref: refused
 *   the owner asks to approve entries: the shop's accountant gets 403, nothing new · a staff person: 403
 *   a bank month signed off over D: 409 ENTRY_MONTH_SIGNED_OFF, nothing new
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/books-entry-correct.realstack.cjs
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.CB_TRIPS = '1';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'entrycorrect_test_secret_at_least_32_chars_';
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
    const row = (await query('SELECT hat, access_level, whole_entity, can_see_costs FROM identities WHERE identity_id = $1', [who.identity_id])).rows[0];
    Object.assign(who, { hat: row.hat || 'act', access_level: row.access_level, whole_entity: row.whole_entity === true, can_see_costs: row.can_see_costs === true });
  }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const EXPECTED = 18; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 800);
const RUN = 'ec' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const D = shopDayAt(-10, 'Australia/Sydney');

async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'ec-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (res.ok && /\/(correct|rename)$/.test(route)) console.log('TRIPS ' + route.split('/').pop() + ' ' + res.headers.get('x-db-trips')); /* the measured round trips of an answer that did its work (round-trips.budget.json) */
  let answer = null;
  try { answer = await res.json(); } catch (_) { answer = null; }
  return { status: res.status, body: answer };
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use(require(path.join(API, 'lib', 'trips')).middleware());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-correct.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const bridgeId = 'CB' + RUN;
    const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Entry correct ' + RUN, bridgeId.toLowerCase()]);
    const M = { id: identity.identity_id };
    await net.nodeOf(M.id, { ensure: true });
    const O = { identity_id: M.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
    await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
    const on = await call(O, 'POST', '/api/books/enable', {});
    if (on.status !== 200) throw new Error('enable ' + said(on));
    await require('./lib/shop-day.cjs').beganLongAgo(M);
    const codes = async (where) => (await withEntity(M.id, (h) => h.query('SELECT code FROM ledger_account WHERE entity_id = $1 AND is_group = false AND ' + where + ' ORDER BY code LIMIT 2', [M.id]))).rows.map((row) => row.code);
    const [X, Y] = await codes("nature = 'expense'");
    const [B] = await codes("role = 'bank'");
    const journal = (ledger, minor, other) => [{ account: ledger, dr_minor: minor }, { account: B, cr_minor: other === undefined ? minor : other }];
    const wrong = async (tag) => {
      const made = await call(O, 'POST', '/api/books/entries', { date: D, narration: 'wrong ' + tag, client_ref: RUN + tag, lines: journal(X, 10000) });
      if (!made.body || !made.body.entry_id) throw new Error('entry ' + said(made));
      return made.body;
    };
    const count = async () => (await withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1', [M.id]))).rows[0].n;
    const reversedOf = async (id) => (await withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND reverses_entry_id = $2', [M.id, id]))).rows[0].n;
    const netOf = async (ids, code) => Number((await withEntity(M.id, (h) => h.query('SELECT COALESCE(SUM(l.dr_minor - l.cr_minor), 0)::text AS n FROM journal_line l JOIN ledger_account a ON a.entity_id = l.entity_id AND a.account_id = l.account_id WHERE l.entity_id = $1 AND l.entry_id = ANY($2::uuid[]) AND a.code = $3', [M.id, ids, code]))).rows[0].n);
    const correct = (entry, body, who) => call(who || O, 'POST', '/api/books/entries/' + entry.entry_id + '/correct', body);

    const first = await wrong('a');
    const asked = { reason: 'wrong ledger', client_ref: 'c1-' + RUN, narration: 'repairs', lines: journal(Y, 8000) };
    const before = await count();
    const done = await correct(first, asked);
    ok('corrected: both numbers, two entries more', done.status === 200 && !!done.body.reversal_no && !!done.body.entry_no && (await count()) === before + 2, said(done));
    const ids = [first.entry_id, done.body.entry_id, done.body.reversal_id];
    const nets = [await netOf(ids, X), await netOf(ids, Y), await netOf(ids, B)];
    ok('net of the three: X 0, Y 8000, bank -8000', nets[0] === 0 && nets[1] === 8000 && nets[2] === -8000, JSON.stringify(nets));
    const words = (await withEntity(M.id, (h) => h.query('SELECT entry_id, narration FROM journal_entry WHERE entity_id = $1 AND entry_id = ANY($2::uuid[])', [M.id, ids]))).rows;
    const narrationOf = (id) => String((words.find((row) => row.entry_id === id) || {}).narration);
    ok('the new entry names the old one and its reversal', narrationOf(done.body.entry_id).includes(first.entry_no) && narrationOf(done.body.entry_id).includes(done.body.reversal_no), JSON.stringify(words));

    const again = await correct(first, asked);
    ok('the same press again: the same numbers, nothing new', again.status === 200 && again.body.duplicate === true && again.body.entry_no === done.body.entry_no && again.body.reversal_no === done.body.reversal_no && (await count()) === before + 2, said(again));
    const other = await correct(first, Object.assign({}, asked, { lines: journal(Y, 9000) }));
    ok('the same client_ref, another amount: 409, nothing new', other.status === 409 && other.body.code === 'EVENT_REF_REUSED' && (await count()) === before + 2, said(other));
    const twice = await correct(first, Object.assign({}, asked, { client_ref: 'c2-' + RUN }));
    ok('corrected once only: 409 ALREADY_REVERSED, nothing new', twice.status === 409 && twice.body.code === 'ALREADY_REVERSED' && (await count()) === before + 2, said(twice));

    const second = await wrong('b');
    const afterSecond = await count();
    const uneven = await correct(second, { reason: 'r', client_ref: 'c3-' + RUN, lines: journal(Y, 8000, 7000) });
    ok('lines that do not balance: refused, the old entry stands', uneven.status >= 400 && uneven.status < 500 && (await count()) === afterSecond && (await reversedOf(second.entry_id)) === 0, said(uneven));
    const noReason = await correct(second, { client_ref: 'c4-' + RUN, lines: journal(Y, 8000) });
    ok('no reason: refused', noReason.status >= 400 && noReason.status < 500 && (await count()) === afterSecond, said(noReason));
    const noRef = await correct(second, { reason: 'r', lines: journal(Y, 8000) });
    ok('no client_ref: refused', noRef.status >= 400 && noRef.status < 500 && (await count()) === afterSecond, said(noRef));

    const person = async (tag, hat, whole = true) => {
      const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, 'editor', $6, true, $5) RETURNING identity_id, display_name", [bridgeId + tag, 'Person ' + tag + ' ' + RUN, M.id, (bridgeId + tag).toLowerCase(), hat, whole]);
      return { identity_id: row.identity_id, identity_type: 'actor', parent_entity_id: M.id, bridge_id: bridgeId, display_name: row.display_name };
    };
    const body = { reason: 'r', client_ref: 'c5-' + RUN, lines: journal(Y, 8000) };
    const staff = await correct(second, body, await person('s', 'act'));
    ok('a staff person: 403, nothing new', staff.status === 403 && (await count()) === afterSecond, said(staff));
    const policy = require(path.join(API, 'lib', 'policy.js'));
    await policy.set(M.id, { books_owner_approves: 'on' });
    const waits = await correct(second, body, await person('k', 'manager')); /* the shop's accountant is a manager who edits and holds the whole business */
    ok('the owner approves entries: the accountant gets 403, nothing new', waits.status === 403 && waits.body.code === 'OWNER_ONLY' && (await count()) === afterSecond && (await reversedOf(second.entry_id)) === 0, said(waits));
    await policy.set(M.id, { books_owner_approves: 'off' });

    /* THE PAGES' FIELD AND THE ROUTE. A press with a blank reason writes nothing: 403 = the route's gate or hold stops this person, any other refusal = it lets them through */
    const seats = [['owner', O], ['accountant', await person('m', 'manager')], ['manager of a part', await person('p', 'manager', false)], ['staff', await person('t', 'act')]];
    const asSeen = async () => {
      const table = [];
      for (const [name, who] of seats) {
        const day = await call(who, 'GET', '/api/books/daybook?from=' + D + '&to=' + D);
        const led = await call(who, 'GET', '/api/books/ledger/' + Y + '?from=' + D + '&to=' + D);
        const press = await correct(second, { reason: ' ', client_ref: 'f-' + crypto.randomUUID(), lines: journal(Y, 8000) }, who); /* every field is sent: a missing one is the contract's 422 before the hold is asked */
        const said2 = [day, led].map((r) => (r.status === 200 ? r.body.can_correct : r.status));
        table.push([name, said2[0], said2[1], press.status !== 403]);
      }
      return table;
    };
    const agrees = (table, may) => table.every(([, day, led, through], i) => through === may[i] && [day, led].every((v) => (v === 403 ? may[i] === false : v === may[i])));
    const free = await asSeen();
    ok('can_correct agrees with the route: owner and accountant yes, the other two no', agrees(free, [true, true, false, false]) && (await count()) === afterSecond, JSON.stringify(free));
    await policy.set(M.id, { books_owner_approves: 'on' });
    const held2 = await asSeen();
    await policy.set(M.id, { books_owner_approves: 'off' });
    ok('can_correct agrees with the route when the owner approves entries: the owner alone', agrees(held2, [true, false, false, false]) && (await count()) === afterSecond, JSON.stringify(held2));

    /* A BANK LINE. Phone bill 121.00 from the bank, tax invoice held: Dr 6040 110.00 · Dr 2210 11.00 · Cr B 121.00. Corrected to 6070: 6040 0.00 · 6070 110.00 · 2210 11.00 · B -121.00 over the three, and the line points to the new entry */
    const lineRef = (n) => 'bank:' + crypto.createHash('sha256').update(RUN).digest('hex').slice(0, 24) + '-' + n;
    const fromLine = async (n) => {
      const made = await call(O, 'POST', '/api/books/events', { kind: 'expense', class: '6040', date: D, amount_minor: 11000 /* before tax: 121.00 leaves the bank */, paid_from: 'bank', input_tax_minor: 1100, tax_invoice: 'held', client_ref: lineRef(n) });
      if (!made.body || !made.body.entry_id) throw new Error('bank expense ' + said(made));
      return made.body;
    };
    const phone = (total) => [{ account: '6070', dr_minor: total - 1100 }, { account: '2210', dr_minor: 1100 }, { account: B, cr_minor: total }];
    const bankId = (await withEntity(M.id, (h) => h.query('SELECT account_id FROM ledger_account WHERE entity_id = $1 AND code = $2', [M.id, B]))).rows[0].account_id;
    const lineOf = (n) => withEntity(M.id, (h) => require(path.join(API, 'lib', 'bank-line-in-books.js')).lineInBooks(h, M.id, { ref: lineRef(n), account_id: bankId, side: 'out', amount_minor: 12100, date: D, days: 3, statement_refs: [lineRef(n)] }));
    const billed = await fromLine(1);
    const moved = await correct(billed, { reason: 'wrong ledger', client_ref: 'b1-' + RUN, lines: phone(12100) });
    const trio = [billed.entry_id, moved.body && moved.body.entry_id, moved.body && moved.body.reversal_id];
    const figures = moved.status === 200 ? [await netOf(trio, '6040'), await netOf(trio, '6070'), await netOf(trio, '2210'), await netOf(trio, B)] : [];
    ok('bank line corrected: 6040 0, 6070 11000, 2210 1100, bank -12100', JSON.stringify(figures) === '[0,11000,1100,-12100]', JSON.stringify(figures) + ' old lines ' +JSON.stringify((await withEntity(M.id, (h) => h.query('SELECT a.code, l.dr_minor::text AS dr, l.cr_minor::text AS cr, e.posting_date::text AS day FROM journal_line l JOIN ledger_account a ON a.entity_id = l.entity_id AND a.account_id = l.account_id JOIN journal_entry e ON e.entity_id = l.entity_id AND e.entry_id = l.entry_id WHERE l.entity_id = $1 AND l.entry_id = $2', [M.id, billed.entry_id]))).rows) + ' new bank ' + B + ' day ' + D);
    const held = await lineOf(1);
    ok('the line is still answered and points to the new entry', !!held && held.why === 'posted_before' && held.entry_id === moved.body.entry_id && held.reversed === false, JSON.stringify(held));
    const billed2 = await fromLine(2);
    const unchanged = await count();
    const less = await correct(billed2, { reason: 'r', client_ref: 'b2-' + RUN, lines: phone(12000) });
    ok('another amount on a bank line: 409, nothing changed', less.status === 409 && less.body.code === 'ENTRY_BANK_LINE_CHANGES' && (await count()) === unchanged && (await reversedOf(billed2.entry_id)) === 0, said(less));

    const net2 = await netOf((await withEntity(M.id, (h) => h.query('SELECT entry_id FROM journal_entry WHERE entity_id = $1', [M.id]))).rows.map((row) => row.entry_id), B);
    const sign = await call(O, 'POST', '/api/books/bank/statements', { account: B, period_from: D, period_to: D, opening_minor: 0, closing_bank_minor: net2, closing_books_minor: net2, difference_minor: 0, exceptions_minor: 0, unmatched_lines: 0, currency: 'AUD', file_hash: crypto.randomBytes(8).toString('hex') });
    ok('the day signs off', sign.status === 201, said(sign));
    const signedCount = await count();
    const late = await correct(second, { reason: 'r', client_ref: 'c6-' + RUN, lines: journal(Y, 8000) });
    ok('signed off: 409 ENTRY_MONTH_SIGNED_OFF, nothing stands', late.status === 409 && late.body.code === 'ENTRY_MONTH_SIGNED_OFF' && (await count()) === signedCount && (await reversedOf(second.entry_id)) === 0, said(late));
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { fail++; console.log('  FAIL expected ' + EXPECTED + ' checks, ran ' + (pass + fail - 1)); }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((err) => { console.error(err); process.exit(1); });
