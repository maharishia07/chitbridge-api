'use strict';
/**
 * tests/books-account-rename.realstack.cjs - POST /accounts/:id/rename on a REAL Postgres as cb_app (RLS on), through the real routes.
 * HAND-COMPUTED  AU shop. L and N are its first two expense ledgers, B its bank. One entry: Dr L 100.00 · Cr B 100.00.
 *   L renamed to "Office rnet", then to "Office rent": number, group, role and the entry unchanged (L still 100.00); GET /accounts says was "Office rnet", today
 *   the same name again: changed false, no line in the change log
 *   empty name: refused · N's name in other letters' case: refused, naming N's number · a group: refused · the shop's accountant: 403
 *   the pack re-laid over the chart: L keeps "Office rent", N takes the pack's name
 *   P&L, trial balance, balance sheet and the books export say the new names of L and B, every other byte of the three reports as before; no rename = the chart untouched
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/books-account-rename.realstack.cjs
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.CB_TRIPS = '1';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'accountrename_test_secret_at_least_32_chars';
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
const EXPECTED = 16; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 800);
const RUN = 'ar' + (Date.now() % 1e10).toString(36).padStart(6, '0');

async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'ar-' + crypto.randomUUID() };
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
    const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Account rename ' + RUN, bridgeId.toLowerCase()]);
    const M = { id: identity.identity_id };
    await net.nodeOf(M.id, { ensure: true });
    const O = { identity_id: M.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
    await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
    const on = await call(O, 'POST', '/api/books/enable', {});
    if (on.status !== 200) throw new Error('enable ' + said(on));
    await require('./lib/shop-day.cjs').beganLongAgo(M);
    const Store = require(path.join(API, 'lib', 'books-store.js'));
    const chart = () => withEntity(M.id, (h) => Store.accounts(h, M.id));
    const first = await chart();
    const [L, N] = first.filter((a) => a.nature === 'expense' && !a.is_group && a.active !== false);
    const B = first.find((a) => a.role === 'bank' && !a.is_group);
    const made = await call(O, 'POST', '/api/books/entries', { date: shopDayAt(-10, 'Australia/Sydney'), narration: 'rent', client_ref: RUN, lines: [{ account: L.code, dr_minor: 10000 }, { account: B.code, cr_minor: 10000 }] });
    if (!made.body || !made.body.entry_id) throw new Error('entry ' + said(made));
    const facts = (a) => JSON.stringify([a.code, a.parent_id, a.role, a.nature, a.is_group]);
    const logged = async () => (await withEntity(M.id, (h) => h.query("SELECT count(*)::int AS n FROM books_change_log WHERE entity_id = $1 AND table_name = 'ledger_account' AND field = 'name'", [M.id]))).rows[0].n;
    const balance = async () => Number((await withEntity(M.id, (h) => h.query('SELECT COALESCE(SUM(dr_minor - cr_minor), 0)::text AS n FROM journal_line WHERE entity_id = $1 AND account_id = $2', [M.id, L.account_id]))).rows[0].n);
    const rename = (ledger, name, who) => call(who || O, 'POST', '/api/books/accounts/' + ledger.account_id + '/rename', { name });
    const nameOf = async (ledger) => (await chart()).find((a) => a.account_id === ledger.account_id);

    /* THE REPORTS AND THE EXPORT, before any rename */
    const D = shopDayAt(-10, 'Australia/Sydney');
    const reports = async () => ({
      'P&L': await call(O, 'GET', '/api/books/pl?from=' + D + '&to=' + D),
      'trial balance': await call(O, 'GET', '/api/books/trial-balance'),
      'balance sheet': await call(O, 'GET', '/api/books/bs?asOf=' + D),
    });
    const Books = require(path.join(API, 'lib', 'books.js'));
    const Rename = require(path.join(API, 'lib', 'books-account-rename.js'));
    const untouched = await withEntity(M.id, async (h) => { const rows = await Store.accounts(h, M.id); return (await Rename.marked(h, M.id, Books.packOf(await Books.settingOf(h, M.id)), rows)) === rows; });
    ok('a shop without a rename: the chart is handed on as it is', untouched);
    const before = await reports();

    await rename(L, 'Office rnet');
    const fixed = await rename(L, '  Office rent ');
    const now = await nameOf(L);
    ok('renamed: the name only', fixed.status === 200 && fixed.body.changed === true && fixed.body.old_name === 'Office rnet' && now.name === 'Office rent' && facts(now) === facts(L) && (await balance()) === 10000, said(fixed) + JSON.stringify(now));
    await rename(B, 'Main cheque account');
    const after = await reports();
    const asBefore = (text) => text.split('Office rent').join(L.name).split('Main cheque account').join(B.name);
    for (const [what, newName] of [['P&L', 'Office rent'], ['trial balance', 'Office rent'], ['balance sheet', 'Main cheque account']]) {
      const said1 = JSON.stringify(after[what].body);
      ok(what + ': the new name, and nothing else differs', after[what].status === 200 && said1.includes('"' + newName + '"') && asBefore(said1) === JSON.stringify(before[what].body), said(after[what]));
    }
    const Pack = require(path.join(API, 'lib', 'books-pack.js'));
    const exported = await Pack.build(M.id, { kind: 'exit', by: M.id });
    const inside = String((exported.zip || (await Pack.download(M.id, exported.pack_id)).bytes || Buffer.alloc(0)).toString('utf8')); /* a stored pack is read back */
    ok('the export of the books carries the new names', inside.includes('Office rent') && inside.includes('Main cheque account'), JSON.stringify({ files: (exported.manifest.files || []).map((f) => f.file), rent: inside.includes('Office rent'), cheque: inside.includes('Main cheque account'), oldL: [L.name, inside.includes(L.name)], oldB: [B.name, inside.includes(B.name)], lines: inside.split('\n').filter((l) => l.includes(String(L.code))).slice(0, 4) }));
    const read = await call(O, 'GET', '/api/books/accounts');
    const row = (read.body.accounts || []).find((a) => a.account_id === L.account_id);
    ok('the chart says the name before and its day', !!row && !!row.was && row.was.name === 'Office rnet' && row.was.on === shopDayAt(0, 'Australia/Sydney'), JSON.stringify(row));
    const lines = await logged();
    const again = await rename(L, 'Office rent');
    ok('the same name: nothing changed', again.status === 200 && again.body.changed === false && (await logged()) === lines, said(again));
    const empty = await rename(L, '   ');
    ok('an empty name: refused', empty.status >= 400 && empty.status < 500 && (await nameOf(L)).name === 'Office rent', said(empty));
    const doubled = await rename(L, N.name.toUpperCase());
    ok('another ledger\'s name, other case: refused and named', doubled.status >= 400 && doubled.status < 500 && JSON.stringify(doubled.body).includes(String(N.code)) && (await nameOf(L)).name === 'Office rent', said(doubled));
    const group = first.find((a) => a.is_group);
    const onGroup = await rename(group, 'Another group name');
    ok('a group: refused', onGroup.status >= 400 && onGroup.status < 500 && (await nameOf(group)).name === group.name, said(onGroup));
    const { rows: [person] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, 'editor', true, true, 'manager') RETURNING identity_id, display_name", [bridgeId + 'k', 'Person k ' + RUN, M.id, (bridgeId + 'k').toLowerCase()]);
    const seat = await rename(L, 'Rent', { identity_id: person.identity_id, identity_type: 'actor', parent_entity_id: M.id, bridge_id: bridgeId, display_name: person.display_name });
    ok('the accountant: 403, owner only', seat.status === 403 && (await nameOf(L)).name === 'Office rent', said(seat));
    const { rows: [clerk] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, 'editor', true, true, 'act') RETURNING identity_id, display_name", [bridgeId + 't', 'Person t ' + RUN, M.id, (bridgeId + 't').toLowerCase()]);
    const table = [];
    for (const who of [O, ...[person, clerk].map((p) => ({ identity_id: p.identity_id, identity_type: 'actor', parent_entity_id: M.id, bridge_id: bridgeId, display_name: p.display_name }))]) {
      const list = await call(who, 'GET', '/api/books/accounts');
      const press = await rename(L, 'Office rent', who); /* the name it has: nothing to write */
      table.push([list.body && list.body.can_rename, press.status !== 403]);
    }
    ok('can_rename agrees with the route: the owner alone', JSON.stringify(table) === '[[true,true],[false,false],[false,false]]', JSON.stringify(table));

    /* a second receivables ledger beside Debtors is counted into what is owed BY ITS NAME (books-unnamed-owed): that name stays */
    const debtors = first.find((a) => a.role === 'debtors' && !a.is_group);
    const added = await call(O, 'POST', '/api/books/accounts', { name: 'Accounts Receivables', parent_code: first.find((a) => a.account_id === debtors.parent_id).code });
    const sibling = (await chart()).find((a) => a.code === ((added.body || {}).account || {}).code);
    if (!sibling) throw new Error('sibling ledger ' + said(added));
    const counted = await rename(sibling, 'Old matters');
    ok('a ledger counted by its name: refused with why, the name stays', counted.status >= 400 && counted.status < 500 && JSON.stringify(counted.body).includes('because of its name') && (await nameOf(sibling)).name === 'Accounts Receivables', said(counted));

    const codeOf = new Map(first.map((a) => [a.account_id, a.code]));
    const packRow = (a, name) => ({ code: a.code, name, is_group: false, nature: a.nature, role: a.role, parent_code: codeOf.get(a.parent_id), tally_group: a.tally_group, sch3_line: a.sch3_line, saft_grouping: a.saft_grouping });
    await withEntity(M.id, (h) => Store.rechart(h, M.id, [packRow(L, 'Pack word one'), packRow(N, 'Pack word two')], { pack_code: 'AU' }));
    ok('re-laid: the name the owner gave stays', (await nameOf(L)).name === 'Office rent', JSON.stringify(await nameOf(L)));
    ok('re-laid: an untouched ledger takes the pack\'s name', (await nameOf(N)).name === 'Pack word two', JSON.stringify(await nameOf(N)));
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { fail++; console.log('  FAIL expected ' + EXPECTED + ' checks, ran ' + (pass + fail - 1)); }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((err) => { console.error(err); process.exit(1); });
