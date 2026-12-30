'use strict';
/**
 * tests/movein-second-file.realstack.cjs: open bills of one side and date are moved in once. A second file for the same date that holds OTHER bills adds nothing and SAYS so
 * (preview count 0 = what the import posts); the same file again is the same answer as before; after the moved-in entry is reversed, one file with all the bills goes in whole. The same for a trial balance of one date.
 * The real routes and writer on a real Postgres as cb_app. Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/movein-second-file.realstack.cjs
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'moveinsecond_test_secret_at_least_32_chars';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
let owner = null;
const fakeAuth = (req, res, next) => { req.identity = owner; return next(); };
fakeAuth.entityOf = (req) => req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + JSON.stringify(info).slice(0, 700) : '')); } };
const RUN = 'ms' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = require('./lib/shop-day.cjs').shopToday('Australia/Sydney');
let base = '';
async function call(method, route, body) {
  const res = await fetch(base + route, { method, headers: { 'content-type': 'application/json', 'idempotency-key': 'ms-' + crypto.randomUUID() }, body: body === undefined ? undefined : JSON.stringify(body) });
  let answer = null;
  try { answer = await res.json(); } catch (_) { answer = null; }
  return { status: res.status, body: answer || {} };
}
const csvOf = (header, rows) => [header].concat(rows).map((cells) => cells.join(',')).join('\n') + '\n';
async function moveIn(route, kind, csv, extra) {
  const file = Object.assign({ kind, source: 'xero', csv }, extra);
  const read = await call('POST', '/api/books/move-in/preflight', file);
  const decisions = (read.body.guess || []).filter((one) => one.field).map((one) => ({ incoming: one.incoming, field: one.field }));
  return call('POST', '/api/books/move-in/' + route, Object.assign({ decisions, source_country: 'AU', as_at: day }, route === 'import' ? { confirm: true } : {}, file));
}
const bills = (rows) => csvOf(['ContactName', 'InvoiceNumber', 'InvoiceAmountDue', 'DueDate'], rows);
const sendBills = (route, rows) => moveIn(route, 'open_bills', bills(rows), { side: 'receivable' });
/** [entries in the books, the Customers ledger's balance, what the open bills add up to] in minor units */
const books = () => withEntity(owner.identity_id, async (handle) => {
  const one = async (sql) => Number((await handle.query(sql, [owner.identity_id])).rows[0].n || 0);
  const control = "SELECT account_id FROM ledger_account WHERE entity_id = $1 AND role = 'debtors'";
  return [
    await one('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1'),
    await one('SELECT sum(dr_minor - cr_minor)::bigint AS n FROM journal_line WHERE entity_id = $1 AND account_id IN (' + control + ')'),
    await one('SELECT sum(amount_minor)::bigint AS n FROM party_item WHERE entity_id = $1 AND account_id IN (' + control + ')')
  ];
});
const sameList = (one, two) => JSON.stringify(one) === JSON.stringify(two);

const FIRST = [['Alpha', 'INV-1', '100.00', ''], ['Beta', 'INV-2', '200.00', ''], ['Alpha', '', '50.00', '']];
const OTHER = [['Alpha', 'INV-3', '300.00', ''], ['Beta', 'INV-4', '400.00', '']];

/** a new Australian shop with its books on; every call after this is that shop's owner */
async function newShop(tag) {
  const bridge = 'CB' + RUN + tag;
  const { rows: [who] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridge, 'MoveIn ' + RUN + tag, bridge.toLowerCase()]);
  owner = { identity_id: who.identity_id, bridge_id: bridge, identity_type: 'entity', parent_entity_id: null, display_name: who.display_name };
  await withEntity(owner.identity_id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, owner.identity_id, { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } }, owner.identity_id));
  return call('POST', '/api/books/enable', {});
}

/** [entries in the books, a ledger's debit less credit] in minor units */
const ledger = (code) => withEntity(owner.identity_id, async (handle) => {
  const { rows: [one] } = await handle.query(`SELECT (SELECT count(*) FROM journal_entry WHERE entity_id = $1)::int AS entries,
    (SELECT coalesce(sum(l.dr_minor - l.cr_minor), 0) FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id WHERE l.entity_id = $1 AND a.code = $2)::bigint AS net`, [owner.identity_id, code]);
  return [Number(one.entries), Number(one.net)];
});
const sendTb = (route, rows) => moveIn(route, 'trial_balance', csvOf(['Account Code', 'Account', 'Debit', 'Credit'], rows));
const tbRows = (cash, parked, capital) => [['1400', 'Cash on hand', cash, ''], ['2900', 'Suspense', parked, ''], ['3000', "Owner's capital / Share capital", '', capital]];

/** the trial balance of one date is moved in once, like the open bills: a second file with other figures is said, not dropped */
async function trialBalance() {
  const on = await newShop('t');
  ok('second shop: the ledger is on', on.status === 200, on);
  const first = await sendTb('import', tbRows('100.00', '10.00', '110.00'));
  const after = await ledger('1400');
  ok('the first trial balance: 3 figures, 100.00 on cash', first.status === 200 && first.body.added === 3 && after[1] === 10000, [first, after]);
  const entry = (first.body.entry || {});
  const again = await sendTb('import', tbRows('100.00', '10.00', '110.00'));
  ok('the same trial balance again, with its Suspense line: a success answer, nothing posted twice', again.status === 200 && again.body.added === 0 && !(again.body.rows || []).length && sameList(await ledger('1400'), after), again);

  const other = tbRows('250.00', '10.00', '260.00');
  const seen = await sendTb('preview', other);
  const said = (seen.body.notes || []).join(' ');
  ok('another trial balance for the same date: the preview adds 0', seen.status === 200 && (seen.body.counts || {}).add === 0, seen);
  ok('…and says why, naming the entry and the count', said.includes('is already in (' + entry.entry_no + ')') && said.includes('This file has 2 other figures. They were not added.'), said);
  const sent = await sendTb('import', other);
  ok('the import says the same and posts nothing', sent.status === 200 && sent.body.added === 0 && (sent.body.notes || []).join(' ').includes('2 other figures') && sameList(await ledger('1400'), after), [sent, await ledger('1400')]);

  const undone = await call('POST', '/api/books/entries/' + entry.entry_id + '/reverse', { reason: 'the right trial balance' });
  ok('the moved-in trial balance is reversed', undone.status >= 200 && undone.status < 300, undone);
  const right = await sendTb('import', other);
  const end = await ledger('1400');
  ok('then the right one goes in: 250.00 on cash', right.status === 200 && right.body.added === 3 && end[1] === 25000, [right, end]);
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const on = await newShop('o');
    ok('the ledger is on', on.status === 200, on);
    const people = await moveIn('import', 'contacts', csvOf(['ContactName'], [['Alpha'], ['Beta']]));
    ok('two customers moved in', people.status === 200 && people.body.added === 2, people);

    const first = await sendBills('import', FIRST);
    const after = await books();
    ok('the first file: 3 bills, 350.00 on Customers and in the open bills', first.status === 200 && first.body.added === 3 && after[1] === 35000 && after[2] === 35000, [first, after]);
    const entry = (first.body.entry || {});

    const again = await sendBills('import', FIRST);
    ok('the same file again: a success answer, nothing posted twice', again.status === 200 && again.body.added === 0 && sameList(await books(), after), again);
    const cut = await sendBills('import', FIRST.slice(0, 2));
    ok('a part of the same file again: a success answer, nothing posted twice', cut.status === 200 && cut.body.added === 0 && sameList(await books(), after), cut);

    const seen = await sendBills('preview', OTHER);
    const said = (seen.body.notes || []).join(' ');
    ok('another file for the same date: the preview adds 0', seen.status === 200 && (seen.body.counts || {}).add === 0, seen);
    ok('…and says why, naming the entry and the count', said.includes('are already in (' + entry.entry_no + ')') && said.includes('This file has 2 other bills. They were not added.'), said);
    const other = await sendBills('import', OTHER);
    ok('the import says the same and posts nothing', other.status === 200 && other.body.added === 0 && (other.body.notes || []).join(' ').includes('2 other bills') && sameList(await books(), after), [other, await books()]);

    const mixed = await sendBills('import', [FIRST[0], OTHER[0]]);
    ok('one bill already in and one other: 1 other bill, nothing posted', mixed.status === 200 && mixed.body.added === 0 && (mixed.body.notes || []).join(' ').includes('This file has 1 other bill. It was not added.') && sameList(await books(), after), mixed);

    const undone = await call('POST', '/api/books/entries/' + entry.entry_id + '/reverse', { reason: 'one file with all the bills' });
    ok('the moved-in entry is reversed', undone.status >= 200 && undone.status < 300, undone);
    const whole = await sendBills('import', FIRST.concat(OTHER));
    const end = await books();
    ok('then one file with all the bills: 5 added, 1,050.00 on Customers and in the open bills', whole.status === 200 && whole.body.added === 5 && end[1] === 105000 && end[2] === 105000, [whole, end]);
    await trialBalance();
  } finally { server.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((error) => { console.log('FAIL threw: ' + (error.stack || error.message)); process.exit(1); });
