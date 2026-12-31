'use strict';
/**
 * tests/bank-closing-doors.realstack.cjs — A1 (31 Dec): the firm's client list and the client's Bank page say the SAME bank closing, to the cent, on a REAL Postgres as cb_app (RLS on).
 * One shop per case; its statements and signed month are inserted as rows, then both doors are asked: door 1 = books-practice-bank (statementSql + clientView), door 2 = bank-statement-page.list.
 *   A two statements of 31 Dec, 5.10 and 124.60 · B the same closing twice · C one without a closing · D the later start beats the later addition · F 30 Nov 500.00, 31 Dec none but signed 900.00
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-closing-doors.realstack.cjs   (a SIT box's throwaway database only; the guard below refuses anything else)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !/^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'closingdoors_test_secret_at_least_32_chars';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');
const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = (req, res, next) => { req.identity = JSON.parse(String(req.headers['x-test-as'])); next(); };
fakeAuth.entityOf = (req) => req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const Practice = require(path.join(API, 'lib', 'books-practice-bank'));
const Page = require(path.join(API, 'lib', 'bank-statement-page'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 600) : '')); } };
const RUN = 'cd' + (Date.now() % 1e9).toString(36);
const TODAY = '2027-01-05', MONTHS = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
let base = '';
const call = async (who, method, route, body) => {
  const res = await fetch(base + route, { method, headers: { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};

/** a new AU shop with its books on, and its bank ledger */
async function shop(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id", [bridgeId, 'Doors ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  const owner = { identity_id: row.identity_id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: 'Doors ' + tag };
  await withEntity(owner.identity_id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, owner.identity_id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false }, source: { tax: 'typed' } }, owner.identity_id));
  const on = await call(owner, 'POST', '/api/books/enable', {});
  const read = (await call(owner, 'GET', '/api/books/accounts')).body;
  const bank = (read.accounts || []).find((one) => one.role === 'bank');
  ok(tag + ': the books are on and a bank ledger exists', on.status === 200 && !!bank, JSON.stringify([on.status, on.body]));
  return { id: owner.identity_id, bank };
}

/** one kept statement (closing in cents, or null); `signed` = the month also signed at that figure */
async function statement(s, from, to, closing, signed) {
  const sha = crypto.randomBytes(32).toString('hex');
  await withEntity(s.id, async (h) => {
    await h.query("INSERT INTO bank_statement_file (entity_id, account_id, period_from, period_to, currency, sha256, attachment_id, name, size, mime, source, closing_minor) VALUES ($1, $2, $3, $4, 'AUD', $5, gen_random_uuid(), $6, 1, 'text/csv', 'owner', $7)", [s.id, s.bank.account_id, from, to, sha, to + '.csv', closing]);
    if (signed != null) await h.query("INSERT INTO bank_rec_log (entity_id, account_id, kind, file_hash, period_from, period_to, opening_minor, closing_bank_minor, closing_books_minor, difference_minor, currency, tied, made_by) VALUES ($1, $2, 'statement', $3, $4, $5, 0, $6, $6, 0, 'AUD', true, $1)", [s.id, s.bank.account_id, sha, from, to, signed]);
  });
}

/** door 1: the firm's client list, one client */
async function listDoor(s) {
  return withEntity(s.id, async (h) => {
    const sql = Practice.statementSql({ log: true, evidence: true, closing: true, counts: true });
    const row = (await h.query(sql, [s.id, '2026-07-01', '2026-12-31', TODAY])).rows[0];
    return Practice.clientView(row, MONTHS, TODAY).accounts.find((one) => one.account_id === s.bank.account_id);
  });
}
/** door 2: the Bank page; what it shows is the newest day that carries a counting figure (web bank-flow.js bflEnds) */
async function pageDoor(s) {
  const box = await withEntity(s.id, (h) => Page.list(h, s.id, { accounts: [s.bank], chart: [s.bank], months: MONTHS, limit: 25 }));
  const newest = box.kept.filter((file) => file.account_id === s.bank.account_id && file.counting_minor != null).sort((a, b) => String(b.period_to).localeCompare(String(a.period_to)))[0] || {};
  return { minor: newest.counting_minor == null ? null : newest.counting_minor, day: newest.period_to || null, words: newest.same_day ? newest.same_day.words : null };
}

const DEC = ['2026-12-01', '2026-12-31'], NOV = ['2026-11-01', '2026-11-30'];
const CASES = [
  ['A', [[...DEC, 510], [...DEC, 12460]], 12460, true],
  ['B', [[...DEC, 510], [...DEC, 510]], 510, false],
  ['C', [[...DEC, 510], [...DEC, null]], 510, false],
  ['D', [[...DEC, 510], ['2026-12-15', '2026-12-31', 12460], [...DEC, 777]], 12460, true],
  ['F', [[...NOV, 50000], [...DEC, null, 90000]], 90000, false]
];

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  for (const [tag, files, want, disagree] of CASES) {
    const s = await shop(tag);
    for (const one of files) await statement(s, ...one);
    const list = await listDoor(s), page = await pageDoor(s);
    ok(tag + ' the client list says ' + want + ' cents at 31 Dec', list && list.bank_minor === want && list.statement_to === '2026-12-31', JSON.stringify(list));
    ok(tag + ' the Bank page says the same figure and day as the list', page.minor === list.bank_minor && page.day === list.statement_to, JSON.stringify([page, list.bank_minor, list.statement_to]));
    ok(tag + ' both say the same sentence about the day' + (disagree ? '' : ' (none)'), page.words === (list.same_day ? list.same_day.words : null) && !!page.words === disagree, JSON.stringify([page.words, list.same_day]));
  }
  server.close();
}
main().then(() => { console.log('\n  ' + pass + ' passed, ' + fail + ' failed (closing doors)'); process.exit(fail ? 1 : 0); }).catch((error) => { console.error(error); process.exit(1); });
