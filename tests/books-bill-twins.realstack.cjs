'use strict';
/**
 * tests/books-bill-twins.realstack.cjs - two supplier bills under one number stay two rows, marked -01 and -02. On a REAL Postgres as cb_app through the real routes; needs b996.
 * HAND FIGURES  made-up, a shop not registered for GST. Bills CB-120 of 120.00 twice on one day: two rows of 120.00, -01 and -02, 240.00 owed. A third: -03, 360.00. The first reversed: 240.00; a new one is -04, 360.00.
 *               Another supplier's CB-120, and one supplier's CB-7 of 80.00 and then 90.00 on another day: no "Seems duplicated". Two of 120.00 with 50.00 paid on -01, -01 reversed: 70.00 owed, the 50.00 on -02.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/books-bill-twins.realstack.cjs
 * CARD      14-accounting/books-posting
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'billtwins_test_secret_at_least_32_chars_pad';
const { shopDayAt } = require('./lib/shop-day.cjs');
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

const net = require(path.join(API, 'src', 'services', 'network'));
const Setup = require(path.join(API, 'lib', 'country-setup.js'));
const EXPECTED = 12; /* the checks below, counted; fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + JSON.stringify(info).slice(0, 900) : '')); } };
const RUN = 'bt' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const DAY = shopDayAt(-5, 'Australia/Sydney');

async function call(method, route, body) {
  const res = await fetch(base + route, { method, headers: { 'content-type': 'application/json', 'idempotency-key': 'bt-' + crypto.randomUUID() }, body: body === undefined ? undefined : JSON.stringify(body) });
  let answer = null;
  try { answer = await res.json(); } catch (_) { answer = null; }
  return { status: res.status, body: answer || {} };
}
async function identityOf(tag, name) {
  const bridge = 'CB' + RUN + tag;
  const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id", [bridge, name, bridge.toLowerCase()]);
  return { id: row.identity_id, bridge };
}
async function posted(body) {
  const answer = await call('POST', '/api/books/events', Object.assign({ date: DAY, client_ref: RUN + crypto.randomUUID() }, body));
  if (answer.status !== 200) throw new Error(body.event + ' ' + JSON.stringify([answer.status, answer.body]).slice(0, 600));
  return answer.body;
}
/** the supplier's bills as the party page lists them, in mark order: { label, words, owed, ref, no } */
async function rowsOf(party) {
  const answer = (await call('GET', '/api/books/party/' + party + '/bills?side=supplier&state=all&tab=all&limit=50')).body;
  return (answer.bills || answer.rows || [])
    .map((bill) => ({ label: bill.duplicate ? bill.duplicate.label : null, words: bill.duplicate ? bill.duplicate.words : null, owed: Number(bill.owed_minor || 0), ref: bill.ref, no: bill.bill_no }))
    .sort((a, b) => String(a.label).localeCompare(String(b.label)));
}
const owed = (rows) => rows.reduce((total, one) => total + one.owed, 0);
const labels = (rows) => rows.map((one) => one.label).join();

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const shop = await identityOf('m', 'Twin bills ' + RUN);
    owner = { identity_id: shop.id, bridge_id: shop.bridge, identity_type: 'entity', parent_entity_id: null, display_name: 'Twin bills ' + RUN };
    await net.nodeOf(shop.id, { ensure: true });
    await withEntity(shop.id, (h) => Setup.save(h, shop.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false }, source: { tax: 'typed' } }, shop.id));
    const on = await call('POST', '/api/books/enable', {});
    if (on.status !== 200) throw new Error('enable ' + JSON.stringify(on));
    const supplier = async (tag) => {
      const made = await identityOf(tag, 'Supplier ' + tag + ' ' + RUN);
      await withEntity(shop.id, (h) => h.query('INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, $3)', [shop.id, made.id, 'Supplier ' + tag]));
      return made.id;
    };
    const klass = (await call('GET', '/api/books/events')).body.picks.expense_class[0];
    const lines = (price) => [{ name: 'Supplies', qty: 1, unit_price: price, gst_rate: 0 }];
    const body = (party, number, price, extra) => Object.assign({ event: 'supplier_bill', supplier: party, class: klass.role || klass.code, price_includes_tax: 'true', lines: lines(price), doc_no: number }, extra);

    const one = await supplier('a');
    const first = await posted(body(one, 'CB-120', 120));
    ok('the first bill says nothing about duplicates', !/Seems duplicated/.test(String(first.note || '')), first);
    const look = await call('POST', '/api/books/preview', Object.assign({ date: DAY }, body(one, 'cb 120', 120)));
    ok('before saving the second, it is said', (look.body.flags || []).some((flag) => /Seems duplicated/.test(flag)), look.body);
    const second = await posted(body(one, 'CB-120', 120));
    ok('the second is saved, never refused, and says it', /Seems duplicated.*CB-120-01 and CB-120-02/.test(String(second.note || '')), second);
    let rows = await rowsOf(one);
    ok('two rows of 120.00, marked -01 and -02, 240.00 owed, the printed number unchanged', rows.length === 2 && labels(rows) === 'CB-120-01,CB-120-02' && rows.every((r) => r.words === 'Seems duplicated' && r.no === 'CB-120') && owed(rows) === 24000, rows);

    const pay = await call('POST', '/api/books/payments/preview', { party_id: one, direction: 'out', amount_minor: 12000, currency: 'AUD', allocate: 'oldest_first' });
    ok('before paying, it is said', (pay.body.warnings || []).some((w) => w.code === 'seems_duplicated'), pay.body);

    const note = await call('POST', '/api/books/events', { event: 'purchase_return', date: DAY, client_ref: RUN + 'note', supplier: one, against_ref: 'CB-120', reason: 'sent back', lines: lines(20) });
    ok('a debit note naming the plain number is asked which, with both', note.status === 409 && /CB-120-01/.test(JSON.stringify(note.body)) && /CB-120-02/.test(JSON.stringify(note.body)), note);

    await posted(body(one, 'CB-120', 120));
    rows = await rowsOf(one);
    ok('a third is -03', labels(rows) === 'CB-120-01,CB-120-02,CB-120-03' && owed(rows) === 36000, rows);
    const undone = await call('POST', '/api/books/entries/' + first.entry_id + '/reverse', { reason: 'typed twice' });
    await posted(body(one, 'CB-120', 120));
    rows = await rowsOf(one);
    ok('the first reversed: its money leaves, and a new one is -04', undone.status < 300 && owed(rows) === 36000 && rows.some((r) => r.label === 'CB-120-04'), { undone, rows });

    const other = await supplier('b');
    const theirs = await posted(body(other, 'CB-120', 120));
    ok('another supplier with the same number is no duplicate', !/Seems duplicated/.test(String(theirs.note || '')), theirs);

    const monthly = await supplier('c');
    await posted(body(monthly, 'CB-7', 80, { date: shopDayAt(-40, 'Australia/Sydney') }));
    const next = await posted(body(monthly, 'CB-7', 90));
    ok('another day and another amount: no "Seems duplicated"', !/Seems duplicated/.test(String(next.note || '')), next);
    rows = await rowsOf(monthly);
    ok('and still two rows, marked apart', labels(rows) === 'CB-7-01,CB-7-02' && owed(rows) === 17000, rows);

    const paid = await supplier('d');
    const mistake = await posted(body(paid, 'CB-9', 120));
    await posted(body(paid, 'CB-9', 120));
    const mine = (await rowsOf(paid))[0];
    const paidOut = await call('POST', '/api/books/payments', { party_id: paid, direction: 'out', amount_minor: 5000, mode: 'cash', received_at: DAY, client_ref: RUN + 'pay', allocations: [{ against_ref: mine.ref, amount_minor: 5000 }], acknowledge: ['seems_duplicated'] });
    const back = await call('POST', '/api/books/entries/' + mistake.entry_id + '/reverse', { reason: 'typed twice' });
    rows = await rowsOf(paid);
    ok('the paid one of a pair reversed: the 50.00 goes to the other, 70.00 owed, and it is said', paidOut.status === 200 && /CB-9-02/.test(String(back.body.words || '')) && owed(rows) === 7000, { paidOut, back, rows });
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((error) => { console.log('FAIL threw: ' + (error.stack || error.message)); process.exit(1); });
