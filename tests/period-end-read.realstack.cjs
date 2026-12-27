'use strict';
/**
 * tests/period-end-read.realstack.cjs - GET /api/books/period-end on a REAL Postgres as cb_app (RLS on), through the real routes and the real store.
 * OWNER     cb-accounting
 * RISK      money (a read)
 * HAND (AU, monthly BAS, FY 2026-27, books from 1 Jul 2026): a supplier bill of 300.00 on 5 Oct, 200.00 of it paid from the bank on 7 Oct.
 *   before any lock: July waits; October is later, holds 2 entries or more, bank no_statement, BAS late since 21 Nov 26, nothing to clear up; no amount anywhere.
 *   after July to October are locked by hand: October is locked but not done (its BAS is still late), says closed without a bank statement and who locked it; July waits, November is later.
 * Sign-in is a stand-in as tests/bank-line-ref-once.realstack.cjs, whose harness this follows. Throwaway database only; on a SIT box, never on a laptop.
 * CARD      14-accounting/README
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'periodend_test_secret_at_least_32_chars_pad';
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
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const EXPECTED = 14; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info === undefined ? '' : '\n         ' + JSON.stringify(info).slice(0, 700))); } };
const RUN = 'pe' + (Date.now() % 1e10).toString(36).padStart(6, '0');
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Period end ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'pe-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}

async function main() {
  const M = await business('m');
  const S = await business('s');
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'monthly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const own = ownerOf(M);
  const read = () => call(own, 'GET', '/api/books/period-end?fy=2026-27');
  const monthOf = (got, key) => ((got.body && got.body.months) || []).find((item) => item.month === key) || {};
  try {
    await withEntity(M.id, (h) => h.query('INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, $3)', [M.id, S.id, 'Supplier S']));
    const on = await call(own, 'POST', '/api/books/enable', { start_date: '2026-07-01' });
    ok('setup: books on', on.status === 200, on.body);
    const bill = await call(own, 'POST', '/api/books/events', { kind: 'expense', class: 'rent', supplier: S.id, date: '2026-10-05', amount_minor: 30000, narration: 'Supplier bill', client_ref: 'bill-' + RUN });
    const billRef = await withEntity(M.id, (h) => h.query("SELECT ref FROM party_item WHERE entity_id = $1 AND entry_id = $2 AND ref_kind <> 'allocation' ORDER BY item_id LIMIT 1", [M.id, bill.body && bill.body.entry_id])).then((r) => (r.rows[0] || {}).ref);
    const paid = await call(own, 'POST', '/api/books/payments', { party_id: S.id, direction: 'out', amount_minor: 20000, mode: 'bank', received_at: '2026-10-07', reference: 'pe-' + RUN, client_ref: 'pe-' + RUN, allocations: [{ against_ref: billRef, amount_minor: 20000 }] });
    ok('setup: a bill and its payment from the bank', bill.status === 200 && paid.status === 200, [bill.status, bill.body, paid.status, paid.body]);

    const first = await read();
    ok('200 and the months of the year from July', first.status === 200 && monthOf(first, '2026-07').month === '2026-07' && first.body.fiscal_year === '2026-27', first);
    const october = monthOf(first, '2026-10');
    ok('every fact was read: bank, clear up and the return are not null', !!october.bank && !!october.clear_up && !!october.tax, october);
    ok('October: entries, no statement, nothing to clear up', october.entries >= 2 && october.bank.state === 'no_statement' && october.clear_up.count === 0, october);
    ok('October: BAS late since 21 Nov 26', october.tax.state === 'late' && october.tax.words === 'late, was due 21 Nov 26', october.tax);
    ok('July waits, October is later', monthOf(first, '2026-07').state === 'waiting' && october.state === 'later', [monthOf(first, '2026-07').state, october.state]);
    ok('no amount leaves', !/_minor/.test(JSON.stringify(first.body)));

    const locks = [];
    for (const period of [1, 2, 3, 4]) locks.push((await call(own, 'POST', '/api/books/periods/2026-27/' + period + '/lock', {})).status);
    ok('July to October lock', locks.join() === '200,200,200,200', locks);
    const after = await read();
    const shut = monthOf(after, '2026-10');
    /* ACC-648: a month locked by hand is not a closed return, so a late BAS keeps the month from being done */
    ok('October is locked and not done: BAS still late; closed without a bank statement, by name', shut.state === 'later' && shut.tax.state === 'late' && shut.lock.state === 'locked' && !!shut.lock.closed_without_statement && !!shut.lock.by && /^Closed without a bank statement, \d\d \w{3} \d\d$/.test((shut.note || {}).words || ''), shut);
    ok('July waits, November is later', monthOf(after, '2026-07').state === 'waiting' && monthOf(after, '2026-11').state === 'later', [monthOf(after, '2026-07').state, monthOf(after, '2026-11')]);
    /* July to October were locked by hand before any BAS was lodged: the close door refuses November, so its step says so and opens July instead */
    const held = (monthOf(after, '2026-11').steps || []).find((item) => item.key === 'tax') || {};
    ok('November\'s BAS step names July and the newest month to open first', held.blocked_why === 'July 2026 was locked before its BAS was lodged. Open October 2026 first, then each month back to July 2026, to lodge it.' && !!held.action && held.action.view === 'lock' && held.action.params.month === '2026-10', held);
    const Books = require(path.join(API, 'lib', 'books'));
    const setting = await withEntity(M.id, (h) => Books.settingOf(h, M.id));
    const table = require(path.join(API, 'lib', 'books-period')).periodsOfYear(Books.packOf(setting), '2026-27', 'monthly').periods;
    /* the period list is asked monthly or it is the quarterly one */
    const lodge = (start) => call(own, 'POST', '/api/books/gst/close', { fy: '2026-27', period: table.find((item) => item.start === start).period, frequency: 'monthly' });
    const refused = await lodge('2026-11-01');
    ok('and the close door does refuse it', refused.status === 409, refused);
    const opened = [];
    for (const period of [4, 3, 2, 1]) opened.push((await call(own, 'POST', '/api/books/periods/2026-27/' + period + '/unlock', { reason: 'lodge the BAS first' })).status);
    ok('July to October open again', opened.join() === '200,200,200,200', opened);
    const lodged = [];
    for (const start of ['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01']) lodged.push((await lodge(start)).status);
    ok('July to November BAS lodged, oldest first', lodged.join() === '200,200,200,200,200', lodged);
    /* closing a monthly BAS locks its month: the lock step then answers done, without the Lock button having been pressed */
    const nov = monthOf(await read(), '2026-11');
    const lockStep = (nov.steps || []).find((item) => item.key === 'lock');
    ok('after the close November is locked: done, or its lock step says done', nov.lock.state === 'locked' && (nov.state === 'done' || (lockStep && lockStep.state === 'done')) && nov.tax.state === 'closed', nov);
    const wrong = await call(own, 'GET', '/api/books/period-end?fy=2019-20');
    ok('a year the books do not hold: no months, no error', wrong.status === 200 && wrong.body.months.length === 0, wrong);
  } finally {
    server.close();
  }
  if (pass + fail < EXPECTED) { console.log('  FAIL only ' + (pass + fail) + ' of ' + EXPECTED + ' checks ran'); fail++; }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error('FAIL ' + ((e && e.stack) || e)); process.exit(1); });
