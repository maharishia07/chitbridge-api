'use strict';
/**
 * tests/bank-line-in-books.realstack.cjs - lib/bank-line-in-books.js on a REAL Postgres as cb_app (RLS on); entries posted through the real routes.
 * HAND-COMPUTED (AUD minor units, D = the statement line's day, 20 days ago so every date is inside an open period)
 *   T  an expense 4950 typed by hand 9 days before D     -> window 45: same_payment · window 3: null
 *   X  a fee 1000 posted from line x on D                -> asked with x: posted_before · another line y that knows x as its own statement: null · y without it: held_by_line (one money leg)
 *   C  a transfer 20000 bank -> cash posted from line c  -> the cash side asked with line d: same_payment (the other leg is free) · taken: null
 *   x reversed                                           -> asked with x: still posted_before, reversed
 *   E1-E4 a statement of 25 equal lines, 24 posted from their lines on D, the 25th paid by hand (same day · 9 days before) -> same_payment, the hand entry; a reversed one is nothing
 *   O  25 entries of 1300 from another statement's lines 10 days before D, one of 1300 typed 20 days before D             -> the typed one (a posted line reaches 3 days only)
 *   P  500 equal entries of its own statement and nothing by hand -> null, and the time of one look is printed
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-line-in-books.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'lineinbooks_test_secret_at_least_32_chars_pad';
const { shopDayAt } = require('./lib/shop-day.cjs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => { try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); } return next(); };
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const EXPECTED = 17; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info === undefined ? '' : '\n         ' + JSON.stringify(info).slice(0, 700))); } };
const RUN = 'lb' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const FP = (RUN.replace(/[^0-9a-f]/g, 'a') + 'a'.repeat(24)).slice(0, 24);
const ref = (n) => 'bank:' + FP + '-' + n;
const dayBack = (days) => shopDayAt(-days, 'Australia/Sydney'); /* the helper takes a number of days and the shop's zone */

async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'lb-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
async function shopOf() {
  const bridgeId = 'CB' + RUN;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Line in books ' + RUN, bridgeId.toLowerCase()]);
  const biz = { id: identity.identity_id };
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, biz.id));
  biz.own = { identity_id: biz.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
  const on = await call(biz.own, 'POST', '/api/books/enable', {});
  if (on.status !== 200) throw new Error('enable ' + JSON.stringify(on));
  return biz;
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const { lineInBooks } = require(path.join(API, 'lib', 'bank-line-in-books.js'));
  try {
    const M = await shopOf();
    const D = dayBack(20);
    const post = async (body) => {
      const done = await call(M.own, 'POST', '/api/books/events', body);
      if (done.status !== 200) throw new Error('post ' + JSON.stringify(done));
      return done.body;
    };
    await post({ kind: 'expense', class: 'bank_charges', date: dayBack(29), amount_minor: 4950, narration: 'Paper by cheque', paid_from: 'bank' });
    await post({ kind: 'expense', class: 'bank_charges', date: D, amount_minor: 1000, narration: 'Account fee', paid_from: 'bank', client_ref: ref(1) });
    await post({ kind: 'contra', date: D, amount_minor: 20000, narration: 'To cash', from: 'bank', to: 'cash', client_ref: ref(2) });
    const chart = (await withEntity(M.id, (h) => h.query("SELECT account_id::text AS id, role FROM ledger_account WHERE entity_id = $1 AND role IN ('bank', 'cash')", [M.id]))).rows;
    const account = (role) => chart.find((row) => row.role === role).id;
    const look = (line) => withEntity(M.id, (h) => lineInBooks(h, M.id, Object.assign({ ref: ref(9), account_id: account('bank'), side: 'out', date: D, days: { typed: 45, line: 3 } }, line)));

    const typed = await look({ amount_minor: 4950 });
    ok('T an entry typed 9 days before is the same payment, with its id and kind', typed && typed.why === 'same_payment' && !!typed.entry_id && !!typed.kind && typed.claimed_by === null, typed);
    ok('T and is not, over 3 days', (await look({ amount_minor: 4950, days: 3 })) === null);
    const own = await look({ ref: ref(1), amount_minor: 1000 });
    ok('X the line that posted it: posted_before', own && own.why === 'posted_before' && own.reversed === false, own);
    ok('X another line of the same statement: null (two equal fees are two payments)', (await look({ amount_minor: 1000, statement_refs: [ref(1), ref(9)] })) === null);
    const held = await look({ amount_minor: 1000 });
    ok('X a line that does not know it: held_by_line, naming the line, never offered', held && held.why === 'held_by_line' && held.claimed_by === ref(1), held);
    const leg = await look({ account_id: account('cash'), side: 'in', amount_minor: 20000 });
    ok('C the other side of a transfer is offered: same_payment', leg && leg.why === 'same_payment' && leg.claimed_by === ref(2), leg);
    ok('C once offered in this run it is not offered again', (await look({ account_id: account('cash'), side: 'in', amount_minor: 20000, taken: [leg && leg.entry_id] })) === null);
    ok('the wrong side is no match', (await look({ side: 'in', amount_minor: 4950 })) === null);

    const reversed = await call(M.own, 'POST', '/api/books/entries/' + own.entry_id + '/reverse', { reason: 'wrong' });
    const after = await look({ ref: ref(1), amount_minor: 1000 });
    ok('x reversed: the same line is still posted_before, marked reversed', reversed.status === 200 && after && after.why === 'posted_before' && after.reversed === true, [reversed.status, after]);
    /* many equal amounts: the look must leave this statement's own lines out BEFORE it takes the nearest 20 */
    const spend = (amount_minor, date, narration, client_ref) => post(Object.assign({ kind: 'expense', class: 'bank_charges', date, amount_minor, narration, paid_from: 'bank' }, client_ref ? { client_ref } : {}));
    /* 25 equal lines of one statement, the first 24 posted from their lines on D; the 25th was paid by hand */
    const statementOf = async (base, amount_minor) => {
      const refs = Array.from({ length: 25 }, (_, at) => ref(base + at));
      const posted = [];
      for (const one of refs.slice(0, 24)) posted.push(await spend(amount_minor, D, 'Equal fee', one));
      return { refs, posted, last: () => look({ ref: refs[24], amount_minor, statement_refs: refs }) };
    };
    const reverse = (entry) => call(M.own, 'POST', '/api/books/entries/' + entry.entry_id + '/reverse', { reason: 'wrong' });

    const sameDay = await statementOf(101, 1100);
    const byHand = await spend(1100, D, 'Equal fee paid by hand');
    const found = await sameDay.last();
    ok('E1 24 of 25 equal lines posted, one paid by hand the same day: the hand entry is found', !!found && found.why === 'same_payment' && found.entry_id === byHand.entry_id, found);
    const otherDay = await statementOf(201, 1150);
    const byHandEarlier = await spend(1150, dayBack(29), 'Equal fee paid by hand earlier');
    const foundEarlier = await otherDay.last();
    ok('E2 the same, paid by hand 9 days before: the hand entry is found', !!foundEarlier && foundEarlier.why === 'same_payment' && foundEarlier.entry_id === byHandEarlier.entry_id, foundEarlier);
    const undone = await statementOf(301, 1200);
    const wrong = await spend(1200, D, 'Paid by hand, then taken back');
    const back = await reverse(wrong);
    ok('E3 the hand entry reversed: nothing stands for the 25th line', back.status === 200 && (await undone.last()) === null, back.status);
    await reverse(undone.posted[0]);
    const again = await look({ ref: undone.refs[0], amount_minor: 1200, statement_refs: undone.refs });
    ok('E4 one of the 24 reversed: its own line is still posted_before, reversed', !!again && again.why === 'posted_before' && again.reversed === true, again);

    for (let at = 0; at < 25; at++) await spend(1300, dayBack(30), 'Older statement fee', ref(401 + at));
    const typedOld = await spend(1300, dayBack(40), 'Typed long ago');
    const older = await look({ ref: ref(9), amount_minor: 1300 });
    ok('O entries of another statement outside their 3 days do not hide a typed one', !!older && older.why === 'same_payment' && older.entry_id === typedOld.entry_id, older);

    const many = Array.from({ length: 500 }, (_, at) => ref(1001 + at));
    for (const one of many) await spend(1700, D, 'Many equal', one);
    const askMany = () => look({ ref: ref(9000), amount_minor: 1700, statement_refs: many.concat(ref(9000)) });
    ok('P 500 equal entries of its own statement and nothing by hand: null', (await askMany()) === null);
    const from = process.hrtime.bigint();
    for (let at = 0; at < 20; at++) await askMany();
    console.log('  time of one look with 500 equal entries near the day: ' + (Number(process.hrtime.bigint() - from) / 20e6).toFixed(1) + ' ms');

    /* one rule in two places (JS bankRefIn, SQL bankRefSql): the database reads every form as the code does */
    const { bankRefIn, bankRefSql } = require(path.join(API, 'lib', 'bank-source-ref.js'));
    const sources = [null, '', 'pay:7f', 'chit:7f', 'manual:' + ref(1), 'contra:' + ref(2), 'ev:expense:' + ref(3), 'ev:expense:bank:9f8e7d:3', 'manual:bank:9f8e7d:3', 'manual:bank:short-1', 'other:' + ref(4)];
    const payRefs = [null, '', 'abc', ref(5), 'bank:9f8e7d:3', 'bank:junk'];
    sources.push('emi:loan-1:' + ref(6).replace('bank:', 'bank~'), 'emi:loan-1:2031-05'); /* FIN-259: a loan instalment booked from a bank line, and one that was not */
    const forms = sources.flatMap((source) => payRefs.map((payRef) => [source, payRef]));
    const read = (await query(`SELECT ${bankRefSql('f.s', 'f.p')} AS found FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS f(s, p, at) ORDER BY f.at`, [forms.map((one) => one[0]), forms.map((one) => one[1])])).rows;
    const apart = forms.filter((one, at) => read[at].found !== bankRefIn(one[0], one[1]));
    ok('R the line an entry came from reads the same in the database as in the code, for all ' + forms.length + ' forms', read.length === forms.length && apart.length === 0, apart);

    let refused = null;
    await look({ amount_minor: 1000, days: null }).catch((failure) => { refused = failure.message; });
    ok('no days given: refused, nothing assumed', /days/.test(String(refused)), refused);
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
