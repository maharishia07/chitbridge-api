'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/bank-line-readd.realstack.cjs - bank P1 (b947): add a bank line, Undo line (reverse), add it again, on a REAL Postgres as cb_app (RLS on) with every migration applied (b947 included).
 * HAND FIGURES (AUD, minor units; made-up shop): a rent expense 12000 from bank line ev:expense:bank:FP-1.
 *   1 first post: ONE live entry under the reference, generation 0.
 *   2 the same press again (lost answer) -> duplicate true, the SAME entry, still ONE entry.
 *   3 the entry is reversed (POST /entries/:id/reverse); the line is added again -> a FRESH entry (another id and number), NOT duplicate, the SAME source_ref, source_gen 1; ONE live entry of two.
 *   4 the same press again -> duplicate true, the FRESH entry (never the reversed one); still ONE live entry.
 *   5 reversed again, added a third time -> generation 2, ONE live entry of three.
 *   6 a non-bank reference whose entry was reversed does NOT post again: duplicate true, reversed true (a cancelled bill never comes back).
 *   7 two presses at the SAME moment after a reversal -> ONE new entry (one wins, the other is told the winner): four rows under the reference, ONE live.
 * Throwaway database only; run on a booked SIT box, never the laptop. CARD 16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exitCode = 3; return; }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bankline_test_secret_at_least_32_chars_pad';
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

const EXPECTED = 13; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const RUN = 'ra' + (Date.now() % 1e10).toString(36).padStart(6, '0');
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'ra-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
const day = shopToday();
const FP = (RUN.replace(/[^0-9a-f]/g, 'a') + 'a'.repeat(24)).slice(0, 24);

async function main() {
  const net = require(path.join(API, 'src', 'services', 'network'));
  const bridgeId = 'CB' + RUN;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Readd ' + RUN, bridgeId.toLowerCase()]);
  await net.nodeOf(identity.identity_id, { ensure: true });
  const E = identity.identity_id;
  await withEntity(E, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, E, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, E));
  const own = { identity_id: E, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const REF = 'bank:' + FP + '-1', SRC = 'ev:expense:' + REF;
  const rows = () => withEntity(E, (h) => h.query('SELECT entry_id, entry_no, source_gen, (SELECT count(*) FROM journal_entry r WHERE r.entity_id = j.entity_id AND r.reverses_entry_id = j.entry_id)::int AS back FROM journal_entry j WHERE j.entity_id = $1 AND j.source_ref = $2 ORDER BY created_at', [E, SRC])).then((r) => r.rows);
  const live = async () => (await rows()).filter((r) => !r.back);
  const post = (ref, minor) => call(own, 'POST', '/api/books/events', { kind: 'expense', class: 'rent', date: day, amount_minor: minor, paid_from: 'bank', narration: 'Rent from the bank', client_ref: ref });
  const add = () => post(REF, 12000);
  const reverse = (id, why) => call(own, 'POST', '/api/books/entries/' + id + '/reverse', { reason: why });
  try {
    ok('0 the ledger is on', (await call(own, 'POST', '/api/books/enable', {})).status === 200);
    const first = await add();
    ok('1 first post: 200, an entry, not a duplicate', first.status === 200 && first.body && first.body.entry_id && !first.body.duplicate, JSON.stringify([first.status, first.body]));
    ok('1 ONE entry under the reference, generation 0', (await rows()).length === 1 && (await rows())[0].source_gen === 0);
    const same = await add();
    ok('2 the same press again: duplicate true, the SAME entry', same.status === 200 && same.body.duplicate === true && same.body.entry_id === first.body.entry_id, JSON.stringify(same.body));
    const rev = await reverse(first.body.entry_id, 'Undo line, test');
    ok('3 the entry reverses: 200', rev.status === 200, JSON.stringify([rev.status, rev.body]));
    const second = await add();
    ok('3 added again: a FRESH entry (another id and number), not a duplicate', second.status === 200 && second.body.entry_id && second.body.entry_id !== first.body.entry_id && second.body.entry_no !== first.body.entry_no && !second.body.duplicate && !second.body.reversed, JSON.stringify([second.status, second.body]));
    const after = await rows();
    ok('3 the SAME source_ref, generation 1, ONE live entry of two', after.length === 2 && after[1].source_gen === 1 && (await live()).length === 1 && (await live())[0].entry_id === second.body.entry_id, JSON.stringify(after));
    const again = await add();
    ok('4 the same press again: duplicate true, the FRESH entry (never the reversed one)', again.status === 200 && again.body.duplicate === true && again.body.entry_id === second.body.entry_id && !again.body.reversed, JSON.stringify(again.body));
    const rev2 = await reverse(second.body.entry_id, 'Undo line again, test');
    const third = await add();
    ok('5 reversed again, added a third time: generation 2, ONE live entry of three', rev2.status === 200 && third.status === 200 && !third.body.duplicate && (await rows()).length === 3 && (await rows())[2].source_gen === 2 && (await live()).length === 1, JSON.stringify([rev2.status, third.status, third.body]));
    const bill = await post('bill-' + RUN, 5000);
    const billRev = await reverse(bill.body.entry_id, 'test');
    const billAgain = await post('bill-' + RUN, 5000);
    ok('6 a non-bank reference whose entry was reversed does NOT post again: duplicate true, reversed true', billRev.status === 200 && billAgain.body.duplicate === true && /since been reversed/.test(String(billAgain.body.note)) && billAgain.body.entry_id === bill.body.entry_id, JSON.stringify([billAgain.status, billAgain.body]));
    const rev3 = await reverse(third.body.entry_id, 'Undo line three, test');
    const both = await Promise.all([add(), add()]);
    const ids = new Set(both.map((r) => r.body && r.body.entry_id));
    ok('7 two presses at once after a reversal: both 200, ONE entry id, four rows, ONE live', rev3.status === 200 && both.every((r) => r.status === 200) && ids.size === 1 && (await rows()).length === 4 && (await live()).length === 1, JSON.stringify([both.map((r) => [r.status, r.body && r.body.duplicate]), (await rows()).length]));
    const dup = await withEntity(E, (h) => h.query('SELECT count(*)::int AS n FROM (SELECT 1 FROM journal_entry WHERE entity_id = $1 AND source_ref IS NOT NULL GROUP BY source_ref, source_gen HAVING count(*) > 1) x', [E]));
    ok('8 no reference holds two entries of one generation', dup.rows[0].n === 0);
    const idx = await query("SELECT indexdef FROM pg_indexes WHERE indexname = 'journal_entry_src_uq'");
    ok('8 the index is (entity_id, source_ref, source_gen), still named journal_entry_src_uq', idx.rows.length === 1 && /source_gen/.test(idx.rows[0].indexdef), JSON.stringify(idx.rows));
  } finally { server.close(); }
}
main().then(() => {
  ok('the run counted every check', pass + fail >= EXPECTED, pass + '/' + fail);
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail || pass < EXPECTED ? 1 : 0);
}, (failure) => { console.error(failure); process.exit(1); });
