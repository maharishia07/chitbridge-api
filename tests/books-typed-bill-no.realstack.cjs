'use strict';
/**
 * tests/books-typed-bill-no.realstack.cjs - the number typed on a bill or invoice, on every read that shows it, on a REAL Postgres as cb_app through the real routes.
 * HAND FIGURES  made-up: supplier bills and sales invoices of A$120.00 in a shop not registered for GST; the numbers CB-120 and INV-77 are typed.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/books-typed-bill-no.realstack.cjs
 * CARD      14-accounting/books-posting
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'billno_test_secret_at_least_32_chars_pad_';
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
const EXPECTED = 17; /* the checks below, counted; fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 600);
const RUN = 'bn' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const D = shopDayAt(-5, 'Australia/Sydney');

async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bn-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let answered = null;
  try { answered = await res.json(); } catch (_) { answered = null; }
  return { status: res.status, body: answered };
}
async function identityOf(tag, name) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id", [bridgeId, name, bridgeId.toLowerCase()]);
  return { id: row.identity_id, bridgeId };
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const shop = await identityOf('m', 'Bill number ' + RUN);
    const id = shop.id, who = { identity_id: id, bridge_id: shop.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: 'Bill number ' + RUN };
    await net.nodeOf(id, { ensure: true });
    await withEntity(id, (h) => Setup.save(h, id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false }, source: { tax: 'typed' } }, id));
    const on = await call(who, 'POST', '/api/books/enable', {});
    if (on.status !== 200) throw new Error('enable ' + said(on));
    await require('./lib/shop-day.cjs').beganLongAgo(id);
    const supplier = async (tag) => {
      const made = await identityOf(tag, 'Supplier ' + tag + ' ' + RUN);
      await withEntity(id, (h) => h.query('INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, $3)', [id, made.id, 'Supplier ' + tag]));
      return made.id;
    };
    const A = await supplier('a'), B = await supplier('b');
    const customer = (await withEntity(id, (h) => require(path.join(API, 'lib', 'local-identity')).addCustomer(h, id, { name: 'Customer ' + RUN }))).local.identity_id;
    const klass = (await call(who, 'GET', '/api/books/events')).body.picks.expense_class[0];
    const line = [{ name: 'Supplies', qty: 1, unit_price: 120, gst_rate: 0 }];
    const bill = (party, ref, number) => call(who, 'POST', '/api/books/events', Object.assign({ event: 'supplier_bill', supplier: party, class: klass.role || klass.code, date: D, price_includes_tax: 'true', lines: line, client_ref: RUN + ref }, number ? { doc_no: number } : {}));
    const invoice = (ref, number) => call(who, 'POST', '/api/books/events', Object.assign({ event: 'sale_invoice', customer, date: D, price_includes_tax: 'true', lines: line, client_ref: RUN + ref }, number ? { doc_no: number } : {}));
    const posted = async (what, pending) => { const r = await pending; if (r.status !== 200) throw new Error(what + ' ' + said(r)); return r.body; };

    await posted('typed bill', bill(A, 'a1', 'CB-120'));
    const bare = await posted('bill with no number', bill(A, 'a2'));
    await posted('the other supplier, same number', bill(B, 'b1', 'CB-120'));
    await posted('typed invoice', invoice('s1', 'INV-77'));
    await posted('invoice with no number', invoice('s2'));

    const stored = (await withEntity(id, (h) => h.query("SELECT party_id, ref, amount_minor FROM party_item WHERE entity_id = $1 AND ref = against_ref ORDER BY ref", [id]))).rows;
    console.log('  stored refs: ' + JSON.stringify(stored.map((r) => r.ref)));
    ok('the typed number is kept on the bill itself', stored.some((r) => String(r.party_id) === A && r.ref === 'CB-120'), JSON.stringify(stored));

    const partyBills = async (party, side) => ((await call(who, 'GET', '/api/books/party/' + party + '/bills?side=' + side + '&state=all&tab=all&limit=50')).body || {});
    const numbersOf = (answer) => (answer.bills || answer.rows || []).map((b) => b.bill_no);
    const ofA = await partyBills(A, 'supplier'), ofB = await partyBills(B, 'supplier'), ofC = await partyBills(customer, 'customer');
    console.log('  party bills A ' + JSON.stringify(numbersOf(ofA)) + ' B ' + JSON.stringify(numbersOf(ofB)) + ' customer ' + JSON.stringify(numbersOf(ofC)) + ' keys ' + Object.keys(ofA));
    ok("the supplier's bills show CB-120", numbersOf(ofA).includes('CB-120'), JSON.stringify(ofA));
    ok('a bill with no number shows its entry number', numbersOf(ofA).includes(bare.entry_no), JSON.stringify([bare.entry_no, numbersOf(ofA)]));
    ok('the other supplier shows CB-120, with no id after it', JSON.stringify(numbersOf(ofB)) === JSON.stringify(['CB-120']), JSON.stringify(numbersOf(ofB)));
    ok("the customer's bills show INV-77", numbersOf(ofC).includes('INV-77'), JSON.stringify(ofC));

    const dues = (await call(who, 'GET', '/api/books/dues?side=supplier&finance=1')).body || {};
    const duesText = JSON.stringify(dues);
    const inDues = [...duesText.matchAll(/"bill_no":("[^"]*"|null)/g)].map((m) => JSON.parse(m[1]));
    console.log('  dues supplier bill_no ' + JSON.stringify(inDues) + ' · party row keys ' + Object.keys((dues.parties || [])[0] || {}));
    ok('Dues (finance) shows CB-120 twice, plain', inDues.filter((n) => n === 'CB-120').length === 2, duesText);
    const plain = (await call(who, 'GET', '/api/books/dues?side=supplier')).body || {};
    console.log('  dues supplier (the Bills list read) party row ' + JSON.stringify((plain.parties || [])[0]));

    const rail = (await call(who, 'GET', '/api/books/bank/rail')).body || {};
    const open = ((rail.books || {}).open_items || []).map((o) => [o.ref.replace(/[0-9a-f-]{36}/, '<id>'), o.bill_no, o.side]);
    console.log('  bank open items ' + JSON.stringify(open));
    const numberIn = (side, number) => open.filter((o) => o[2] === side && o[1] === number).length;
    ok("the bank page's choices carry CB-120 for both suppliers", numberIn('supplier', 'CB-120') === 2, JSON.stringify(open));
    ok("the bank page's choices carry INV-77", numberIn('customer', 'INV-77') === 1, JSON.stringify(open));
    ok("the bank page's choices carry the entry number of a bill with no number", numberIn('supplier', bare.entry_no) === 1, JSON.stringify([bare.entry_no, open]));

    const customers = (await call(who, 'GET', '/api/books/dues?side=customer&finance=1')).body || {};
    console.log('  dues customers bill_nos ' + JSON.stringify((customers.parties || []).map((p) => p.bill_nos || null)));
    const found = (await call(who, 'GET', '/api/books/dues?side=customer&list=1')).body || {};
    console.log('  customers searched by number ' + JSON.stringify((found.parties || []).map((p) => p.bill_nos || null)));
    ok('the customer list carries INV-77 for its search', (found.parties || []).some((p) => (p.bill_nos || []).includes('INV-77')), JSON.stringify(found).slice(0, 700));

    /* the Bills list asks for the numbers of the open bills (bill_nos=1) */
    const rowOf = async (asker, query, party) => { const r = await call(asker, 'GET', '/api/books/dues' + query); return { status: r.status, row: ((r.body || {}).parties || []).find((p) => String(p.party_id) === party) || null, text: JSON.stringify(r.body) }; };
    const listA = await rowOf(who, '?side=supplier&bill_nos=1', A), listB = await rowOf(who, '?side=supplier&bill_nos=1', B), listC = await rowOf(who, '?side=customer&bill_nos=1', customer);
    console.log('  bill_nos A ' + JSON.stringify(listA.row && listA.row.bill_nos) + ' B ' + JSON.stringify(listB.row && listB.row.bill_nos) + ' C ' + JSON.stringify(listC.row && listC.row.bill_nos));
    ok("the supplier's row carries the numbers of both open bills", !!listA.row && [...(listA.row.bill_nos || [])].sort().join() === ['CB-120', bare.entry_no].sort().join(), listA.text);
    ok('the second supplier and the customer carry theirs', !!listB.row && JSON.stringify(listB.row.bill_nos) === '["CB-120"]' && !!listC.row && (listC.row.bill_nos || []).includes('INV-77'), listB.text);
    ok('a read that does not ask gets none', !(await rowOf(who, '?side=supplier', A)).row.bill_nos);
    const seat = { identity_id: (await identityOf('s', 'Seat ' + RUN)).id, identity_type: 'actor', parent_entity_id: id, bridge_id: shop.bridgeId, display_name: 'Seat', access_level: 'editor', hat: 'manager', whole_entity: true, can_see_costs: false }; /* the shop's own accountant without sight of costs (as books-cost-cut's reader): may read the books' money, not supplier costs */
    const blind = await rowOf(seat, '?side=supplier&bill_nos=1', A);
    console.log('  a seat with no sight of costs: ' + blind.status + ' row ' + JSON.stringify(blind.row && { bill_nos: blind.row.bill_nos, balance_minor: blind.row.balance_minor }));
    ok('a seat that may not see costs gets no supplier number', !blind.text.includes('CB-120') && blind.row && blind.row.bill_nos === null, blind.text.slice(0, 500));
    await posted('pay the second supplier', call(who, 'POST', '/api/books/payments', { party_id: B, direction: 'out', amount_minor: 12000, mode: 'bank', received_at: D, reference: RUN + 'pay', client_ref: RUN + 'pay', allocate: 'oldest_first' }));
    const paid = await rowOf(who, '?side=supplier&bill_nos=1', B);
    ok('a bill that is paid gives its number no longer', !paid.row || !(paid.row.bill_nos || []).length, paid.text.slice(0, 500));

    /* a dispute or a debit note names a bill by the number on its paper: the second supplier's too */
    const named = await withEntity(id, async (h) => {
      const account = (await h.query("SELECT account_id FROM ledger_account WHERE entity_id = $1 AND role = 'creditors' AND is_group = false LIMIT 1", [id])).rows[0].account_id;
      return require(path.join(API, 'lib', 'books-bill-ref')).namedRef(h, id, await require(path.join(API, 'lib', 'books')).partyItems(h, id, B, account), 'cb-120');
    });
    ok("the second supplier's bill is found by its number", String(named).startsWith('CB-120'), JSON.stringify(named));

    /* the same supplier, the same number again: what happens TODAY is recorded, nothing is judged or changed */
    const again = await bill(A, 'a3', 'CB-120');
    const after = await partyBills(A, 'supplier');
    console.log('  SAME SUPPLIER SAME NUMBER AGAIN → ' + again.status + ' ' + JSON.stringify((again.body || {}).code || null) + ' · bills ' + JSON.stringify((after.bills || after.rows || []).map((b) => [b.bill_no, b.amount_minor, b.owed_minor])));
    ok('the second CB-120 answered', again.status === 200 || again.status === 409 || again.status === 422, said(again));
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
