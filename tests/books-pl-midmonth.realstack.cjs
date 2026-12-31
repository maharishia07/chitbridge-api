'use strict';
/**
 * tests/books-pl-midmonth.realstack.cjs — a P&L or a statement read to (or from) a day whose month has entries, but none up to that day, is answered and not refused. Real Postgres through the real routes/books.js (only the sign-in is a stand-in).
 * Run on a THROWAWAY migrated database, as the app role: DATABASE_URL=postgres://cb_app:x@127.0.0.1/postgres node tests/books-pl-midmonth.realstack.cjs
 * One AU shop (July year), no tax, all days fixed and past. HAND: a sale of 50.00 on 20 Oct 2025, a sale of 100.00 on 10 Nov 2025, rent 40.00 on 25 Nov 2025. Nothing else.
 *   1 Jul to 1 Nov = 50.00 · to 10 Nov = 150.00 · to 30 Nov = 110.00 · 5 Nov to 30 Nov = 60.00 · 15 Oct to 30 Nov = 110.00 (October's sale is after the 15th and must stay in)
 */
if (!process.env.DATABASE_URL) { console.log('skipped: needs DATABASE_URL (cb_app on a throwaway migrated database)'); process.exit(0); }
if (!/mis2-pg|127\.0\.0\.1|localhost/.test(process.env.DATABASE_URL) || /sit-au/.test(process.env.DATABASE_URL)) { console.error('REFUSED: only the throwaway mis2-pg or a local database'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'books_pl_midmonth_secret_at_least_32_chars_pad';
const path = require('path'), express = require('express');
const API = path.join(__dirname, '..');
const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = (req, res, next) => { if (req.identity) return next(); try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); } return next(); };
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const net = require(path.join(API, 'src', 'services', 'network'));
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 600) : '')); } };
async function call(who, route) {
  const res = await fetch(base + route, { headers: { 'x-test-as': JSON.stringify(who) } });
  let body = null; try { body = await res.json(); } catch (_) { body = null; }
  return { status: res.status, body: body || {} };
}
const said = (reply) => JSON.stringify([reply.status, reply.body]).slice(0, 500);

(async () => {
  const RUN = 'mid' + (Date.now() % 1e9).toString(36).padStart(6, '0');
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id`, ['CB' + RUN, 'Mid month rig ' + RUN, 'u' + RUN]);
  const SHOP = identity.identity_id, owner = { identity_id: SHOP, bridge_id: 'CB' + RUN, identity_type: 'entity', parent_entity_id: null, display_name: 'rig' };
  await net.nodeOf(SHOP, { ensure: true });
  await withEntity(SHOP, (c) => require(path.join(API, 'lib', 'country-setup.js')).save(c, SHOP, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }));
  const app = express(); app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const B = require(path.join(API, 'lib', 'books'));
  try {
    const on = await fetch(base + '/api/books/enable', { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-as': JSON.stringify(owner) }, body: '{}' });
    ok('the rig shop switches its ledger on', on.status === 200, await on.text());
    const moved = await require(path.join(API, 'lib', 'books-backfill')).lowerForMoveIn(SHOP, '2025-07-01', SHOP);
    ok('the rig shop\'s books start moves back to 1 July 2025', moved.moved === true, JSON.stringify(moved));
    for (const [day, amount] of [['2025-10-20', 50], ['2025-11-10', 100]]) await B.postEntry(null, SHOP, { type: 'walkin_day', ref: 'S' + day, date: day, currency: 'AUD', modes: { cash: amount }, by_rate: [{ rate: 0, taxable: amount, gst: 0 }] });
    const leaf = (((await call(owner, '/api/books/accounts')).body).accounts || []).filter((account) => !account.is_group);
    const rent = leaf.find((account) => account.name === 'Rent'), cash = leaf.find((account) => /^cash/i.test(account.name || ''));
    const posted = await fetch(base + '/api/books/entries', { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-as': JSON.stringify(owner) }, body: JSON.stringify({ date: '2025-11-25', narration: 'Rent', client_ref: 'R1', lines: [{ account: String(rent.code), dr_minor: 4000 }, { account: String(cash.code), cr_minor: 4000 }] }) });
    ok('rent of 25 November posts', posted.status === 200, await posted.text());

    for (const [from, to, hand] of [['2025-07-01', '2025-11-01', 5000], ['2025-07-01', '2025-11-10', 15000], ['2025-07-01', '2025-11-30', 11000], ['2025-11-05', '2025-11-30', 6000], ['2025-10-15', '2025-11-30', 11000], ['2025-11-05', '2025-11-08', 0]]) {
      const reply = await call(owner, '/api/books/pl?from=' + from + '&to=' + to + '&compare=none');
      ok('profit and loss ' + from + ' to ' + to + ' reads ' + hand, reply.status === 200 && reply.body.profit_minor === hand, said(reply));
    }
    const beside = await call(owner, '/api/books/pl?from=2026-07-01&to=2026-11-01');
    const was = beside.body.compare || {};
    ok('last year stands beside this year though nothing was posted on 1 November 2025: 50.00', beside.status === 200 && was.from === '2025-07-01' && was.to === '2025-11-01' && was.profit_minor === 5000, said(beside));

    const months = await withEntity(SHOP, (handle) => B.profitAndLossMonths(handle, SHOP, [{ from: '2025-07-01', to: '2025-11-01' }, { from: '2025-11-05', to: '2025-11-30' }])).then((list) => list.map((item) => item.profit_minor), (error) => error.message);
    ok('the side by side read of the same spans: 50.00 and 60.00', JSON.stringify(months) === '[5000,6000]', JSON.stringify(months));

    /* a customer with nothing in the month: the statement from mid-November to mid-November is empty, not refused */
    const nobody = '00000000-0000-4000-8000-000000000001';
    const statement = await withEntity(SHOP, (handle) => B.partyStatement(handle, SHOP, nobody, 'debtors', '2025-11-05', '2025-11-08')).then((read) => [read.opening_minor, read.rows.length, read.closing_minor], (error) => error.message);
    ok('a statement from 5 to 8 November, nothing of theirs that month: opening 0, no rows, closing 0', JSON.stringify(statement) === '[0,0,0]', JSON.stringify(statement));

    /* a customer who has a history (posted last, so the figures above stand). HAND: they owe 50.00 from 20 Oct, 100.00 more on 10 Nov, 30.00 more on 5 Dec */
    const customer = (await withEntity(SHOP, (h) => require(path.join(API, 'lib', 'local-identity')).addCustomer(h, SHOP, { name: 'Customer ' + RUN }))).local.identity_id;
    const byRole = (role) => String(leaf.find((account) => account.role === role).code);
    const statuses = [];
    for (const [day, minor] of [['2025-10-20', 5000], ['2025-11-10', 10000], ['2025-12-05', 3000]]) {
      const owed = await fetch(base + '/api/books/entries', { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-as': JSON.stringify(owner) }, body: JSON.stringify({ date: day, narration: 'On account', client_ref: 'C' + day, lines: [{ account: byRole('debtors'), dr_minor: minor, party: customer }, { account: byRole('sales'), cr_minor: minor }] }) });
      statuses.push(owed.status);
    }
    ok('the customer\'s three amounts post', statuses.join() === '200,200,200', statuses.join());
    const theirs = async (from, to) => withEntity(SHOP, (handle) => B.partyStatement(handle, SHOP, customer, 'debtors', from, to)).then((read) => [read.opening_minor, read.rows.length, read.closing_minor], (error) => error.message);
    const across = await theirs('2025-11-05', '2025-12-10');
    ok('their statement from 5 November to 10 December: opening 50.00, two rows, closing 180.00', JSON.stringify(across) === '[5000,2,18000]', JSON.stringify(across));
    const quiet = await theirs('2025-11-05', '2025-11-08');
    ok('their statement from 5 to 8 November: opening 50.00, no rows, closing 50.00', JSON.stringify(quiet) === '[5000,0,5000]', JSON.stringify(quiet));
  } finally { server.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exit(1); });
