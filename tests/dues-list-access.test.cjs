// @guard
/**
 * dues-list-access.test.cjs — the Dues and Payables list read (GET /dues?list=1): who is refused, and what a failed read answers.
 *
 * OWNS      the proof that lib/dues-list-read and lib/pay-list-read are behind the money gate (403, no figure, no name, no count) and fail closed
 *           (a read that throws answers an error, never an empty list or a 0).
 * CALLED BY scripts/guards.cjs · CI. No database, no network: routes/books.js over tests/support/books-harness.cjs (the in-memory books and the engines).
 * FLOW      a shop with one customer and one supplier bill ──▶ the owner's 200 (the control) ──▶ a seat without the right: 403 ──▶ a read broken: an error answer
 * CARD      16-finance/collections
 * OWNER     cb-finance
 * RISK      money
 *
 * Run: node tests/dues-list-access.test.cjs
 */
'use strict';
const http = require('http');
const path = require('path');
const H = require('./support/books-harness.cjs');

const SHOP = '11111111-1111-4111-8111-111111111111';
const RAVI = '77777777-7777-4777-8777-777777777777';
const ANAND = '88888888-8888-4888-8888-888888888888';
const OWNER_SEAT = { identity_id: SHOP, identity_type: 'entity', display_name: 'Shop' };
const NO_COST_SEAT = { identity_id: 'A7', identity_type: 'actor', parent_entity_id: SHOP, access_level: 'editor', whole_entity: true };
let pass = 0;
let fail = 0;
const ok = (name, condition, why) => {
  if (condition) pass++;
  else fail++;
  console.log('  ' + (condition ? 'ok    ' : 'FAIL  ') + name + (condition ? '' : '   ' + String(why).slice(0, 300)));
};

/** what an answer must not carry when nothing may be shown: any list, tile, count, name or money figure of the two shops' parties */
const carriesData = (body) => /parties|band_totals|pay_list|_minor|"total"|Ravi|Anand/.test(JSON.stringify(body));

/** one request to the mounted router → { status, body } */
const ask = (port, method, route, body) =>
  new Promise((done) => {
    const request = http.request({ host: '127.0.0.1', port, path: '/api/books' + route, method, headers: Object.assign({ 'Content-Type': 'application/json' }, body && body.client_ref ? { 'Idempotency-Key': body.client_ref } : {}) }, (response) => {
      let raw = '';
      response.on('data', (chunk) => (raw += chunk));
      response.on('end', () => done({ status: response.statusCode, body: raw ? JSON.parse(raw) : {} }));
    });
    request.end(method === 'POST' ? JSON.stringify(body || {}) : undefined);
  });

/** the books with one sale to Ravi and one bill from Anand, and the router listening */
async function openShop() {
  const who = { current: OWNER_SEAT };
  const auth = Object.assign((req, res, next) => { req.identity = who.current; if (who.grant) req.acting_for_grant = true; next(); },{ entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id, requireScope: () => (req, res, next) => next() });
  const books = H.load({ auth });
  books.T.parties.push({ owner: SHOP, party_id: RAVI, party_no: 'P-00007', name: 'Ravi', customer: true, credit_days: 15, credit_limit_minor: null });
  books.T.parties.push({ owner: SHOP, party_id: ANAND, party_no: 'P-00003', name: 'Anand Mills', supplier: true, credit_days: 30 });
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const server = app.listen(0);
  const port = server.address().port;
  require(path.join(H.API, 'lib', 'shop-clock')).set('2026-10-30T06:00:00Z');
  await ask(port, 'POST', '/enable');
  const bill = (type, date, party, amount, ref) =>
    books.B.postEntry(books.db, SHOP, { type, date, currency: 'INR', party, source_chit_id: 'c0000000-0000-4000-8000-00000000000' + ref, source_ref: 'chit:' + ref, by_rate: [{ rate: 0, taxable: amount, cgst: 0, sgst: 0, igst: 0 }], paid: {}, round_off: 0 });
  await bill('sale_bill', '2026-10-09', RAVI, 1180, 'e');
  await bill('purchase_bill', '2026-09-01', ANAND, 42425, 'b');
  return { who, server, books, bill, get: (route) => ask(port, 'GET', route), post: (route, body) => ask(port, 'POST', route, body) };
}

/** the pay list's page word is a whole number of 0 or more; anything else is refused in words, never a wrong page */
async function badPages(shop) {
  for (const word of ['-5', 'abc', '1.5']) {
    const answer = await shop.get('/dues?list=1&side=supplier&pay_after=' + word);
    ok('pay_after=' + word + ' is refused, no row shown', answer.status >= 400 && answer.status < 500 && !carriesData(answer.body), answer.status + ' ' + JSON.stringify(answer.body));
  }
}

/** a customer with 500.00 of bills (200.00 late, 300.00 not due) who has 400.00 paid ahead: the books set the advance against the oldest bills first */
async function paidAhead(shop) {
  const MEENA = '99999999-9999-4999-8999-999999999999';
  shop.books.T.parties.push({ owner: SHOP, party_id: MEENA, party_no: 'P-00009', name: 'Meena', customer: true, credit_days: 15, credit_limit_minor: null });
  await shop.bill('sale_bill', '2026-09-01', MEENA, 200, 'c');
  await shop.bill('sale_bill', '2026-10-25', MEENA, 300, 'd');
  const paid = await shop.post('/payments', { party_id: MEENA, direction: 'in', amount_minor: 40000, mode: 'cash', allocate: 'none', received_at: '2026-10-28', client_ref: 'ahead-1' });
  const list = await shop.get('/dues?list=1&finance=1&side=customer');
  const row = (list.body.parties || []).find((party) => party.party_id === MEENA) || {};
  const said = JSON.stringify([paid.status, row.balance_minor, row.late_minor, row.not_due_minor, row.follow_up]);
  console.log('  note  paid ahead row [payment, balance, late, not due, follow_up]: ' + said + ' ' + JSON.stringify(paid.body));
  /* the books set money paid ahead against the oldest open bills first, so the 200.00 late bill is covered and 100.00 of the later one is still owed */
  ok('paid ahead: balance 100.00, nothing late, 100.00 not due, never below zero', paid.status < 300 && row.balance_minor === 10000 && row.late_minor === 0 && row.not_due_minor === 10000, said);
}

/** a seat without the right to see money is refused on both pages, with nothing of the list in the answer */
async function refusedSeat(shop) {
  shop.who.current = NO_COST_SEAT;
  for (const side of ['customer', 'supplier']) {
    const answer = await shop.get('/dues?list=1&side=' + side);
    ok(side + ' list: a seat without the right is refused 403, no figure, no name, no count', answer.status === 403 && !carriesData(answer.body), answer.status + ' ' + JSON.stringify(answer.body));
  }
  shop.who.current = OWNER_SEAT;
}

/** the owner is told the last contact, the promise and the next step; a firm reading through a grant is not told them at all (the auditor seat: onep6-g3-parity) */
async function followUpSeats(shop) {
  const keys = ['last_contact', 'promise', 'next_step'];
  const own = await shop.get('/dues?list=1&side=customer');
  ok('owner: the row carries last contact, promise and next step', keys.every((key) => key in own.body.parties[0]), JSON.stringify(own.body.parties));
  shop.who.grant = true;
  const firm = await shop.get('/dues?list=1&side=customer');
  ok('a firm with a grant: the list is answered, the three keys are not in it', firm.status === 200 && firm.body.parties.length === 1 && keys.every((key) => !(key in firm.body.parties[0])), firm.status + ' ' + JSON.stringify(firm.body));
  shop.who.grant = false;
}

/** a band asked without list=1 cuts nothing, so it is refused on both routes: "select all" would otherwise take every match */
async function bandNeedsList(shop) {
  for (const route of ['/dues?side=customer&band=over60', '/dues/ids?side=customer&band=over60']) {
    const answer = await shop.get(route);
    ok(route.split('?')[0] + ': band without list=1 is refused 400 in words', answer.status === 400 && /band needs list=1/.test(JSON.stringify(answer.body)) && !carriesData(answer.body), answer.status + ' ' + JSON.stringify(answer.body));
  }
}

/** break one read, ask, put it back: the answer must be an error with nothing of the list, never an empty one */
async function brokenRead(shop, label, moduleUnder, name, route) {
  const usual = moduleUnder[name];
  moduleUnder[name] = async () => {
    throw new Error('the database is down');
  };
  try {
    const answer = await shop.get(route);
    ok(label + ': a failed read is an error answer, fail closed (no empty list, no 0)', answer.status >= 500 && !carriesData(answer.body), answer.status + ' ' + JSON.stringify(answer.body));
  } finally {
    moduleUnder[name] = usual;
  }
}

/** the control first (the owner is answered), then the refusals, then the broken reads */
async function main() {
  const shop = await openShop();
  try {
    const customers = await shop.get('/dues?list=1&side=customer');
    ok('control: the owner gets the Dues list with its tiles', customers.status === 200 && !!customers.body.band_totals && customers.body.parties.length === 1, customers.status + ' ' + JSON.stringify(customers.body));
    const suppliers = await shop.get('/dues?list=1&side=supplier');
    ok('control: the owner gets the Payables bill rows', suppliers.status === 200 && !!suppliers.body.pay_list && suppliers.body.pay_list.rows.length === 1, suppliers.status + ' ' + JSON.stringify(suppliers.body));
    /* required only now: the harness replaces the books modules when it loads, and these two must be the route's own copies */
    ok('control: the two modules are the ones the route reads', typeof require('../lib/dues-list-read').forRoute === 'function' && typeof require('../lib/pay-list-read').read === 'function', 'not loaded');
    await followUpSeats(shop);
    await refusedSeat(shop);
    await brokenRead(shop, 'dues list, promises', require('../lib/books-cashflow-promises'), 'read', '/dues?list=1&side=customer');
    await brokenRead(shop, 'payables list, the cash figure', require('../lib/books-cashflow'), 'read', '/dues?list=1&side=supplier');
    await badPages(shop);
    await bandNeedsList(shop);
    await paidAhead(shop);
  } finally {
    shop.server.close();
  }
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
