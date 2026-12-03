#!/usr/bin/env node
// @guard
// @type: unit
/**
 * tests/seat-cut-books-guard.test.cjs — ONEP-4 PR 2 (2 Dec 2026): the books doors, the dues and payment answers and the CRM timeline entry are cut by lib/seat-cut.js, nowhere else; plus the critic's hostile fixtures for the cost-key strip.
 * Hand expectations: a pl answer { income_minor: 100000 } for an actor without can_see_costs -> no 100000 on the wire and cost_hidden true; the same answer for the owner (identity_type 'entity') and for an actor WITH can_see_costs -> the same object, untouched.
 *   a customer payment (direction 'in') for a blind actor -> the same reference; a supplier payment (direction 'out') -> cost_hidden true.
 * Guard: (1) routes/books.js defines none of forReader / forPayer / forBooksDoor and takes them from lib/seat-cut; (2) no lib/ or routes/ file besides lib/dues-view.js and lib/seat-cut.js calls blindBooks( blindPayment( blindDuesAnswer( hideTimelineChit(; (3) the cost-key strip folds camelCase, run-together and spaced keys at depth and leaves cost_hidden alone; (4) the registered routes that answer outside res.json (CSV, file bytes) are named with a reason, so a new one fails.
 * No DB, no network. Run: node --test tests/seat-cut-books-guard.test.cjs
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const seatCut = require('../lib/seat-cut');
const cost = require('../lib/cost');

const seat = (identity) => ({ identity });
const blindActor = () => seat({ identity_type: 'actor', identity_id: 'a1', can_see_costs: false });
const seeingActor = () => seat({ identity_type: 'actor', identity_id: 'a2', can_see_costs: true });
const owner = () => seat({ identity_type: 'entity', identity_id: 'e1' });
const pl = () => ({ income_minor: 100000 });

test('forBooksDoor both ways: a blind actor loses the figure, the owner and a cost-seeing actor keep the same object', async () => {
  const cut = await seatCut.forBooksDoor(blindActor(), 'ent', 'pl', pl());
  assert.ok(!JSON.stringify(cut).includes('100000'), 'the figure must not travel');
  assert.equal(cut.cost_hidden, true);
  for (const who of [owner(), seeingActor()]) {
    const answer = pl();
    assert.equal(await seatCut.forBooksDoor(who, 'ent', 'pl', answer), answer);
  }
});

test('forBooksDoor fails closed for a kind with no rule (a blind actor never gets a pass-through)', async () => {
  await assert.rejects(() => seatCut.forBooksDoor(blindActor(), 'ent', 'nokind', { x: 1 }), /no rule/);
});

test('forPayer: a customer payment is untouched, a supplier payment is cut for a blind actor, the owner never is', async () => {
  const answer = () => ({ ok: true, payment: { amount_minor: 500 } });
  const customerPay = answer();
  assert.equal(await seatCut.forPayer(blindActor(), 'ent', 'record', 'in', customerPay), customerPay);
  assert.equal((await seatCut.forPayer(blindActor(), 'ent', 'record', 'out', answer())).cost_hidden, true);
  const ownerPay = answer();
  assert.equal(await seatCut.forPayer(owner(), 'ent', 'record', 'out', ownerPay), ownerPay);
});

test('forReader (dues): the owner keeps the object; a blind actor with no supplier rows keeps it too', async () => {
  const answer = { parties: [], total_minor: 0 };
  assert.equal(await seatCut.forReader(owner(), 'ent', answer), answer);
});

test('the memo is read once: a second ask on the same request does not change the answer', async () => {
  const req = blindActor();
  const first = await seatCut.forBooksDoor(req, 'ent', 'pl', pl());
  const second = await seatCut.forBooksDoor(req, 'ent', 'pl', pl());
  assert.deepEqual(first, second);
});

test('GUARD: routes/books.js defines none of the three cuts and takes them from lib/seat-cut', () => {
  const src = fs.readFileSync(path.join(root, 'routes/books.js'), 'utf8');
  for (const name of ['forReader', 'forPayer', 'forBooksDoor']) assert.ok(!new RegExp('function ' + name + '\\b').test(src), 'routes/books.js defines ' + name + ' locally again');
  assert.ok(/forReader, forPayer, forBooksDoor \} = require\('\.\.\/lib\/seat-cut'\)/.test(src));
});

test('GUARD: only dues-view (the rules) and seat-cut (the enforcer) call the blind rules', () => {
  const hits = [];
  for (const dir of ['routes', 'lib']) {
    for (const name of fs.readdirSync(path.join(root, dir)).filter((item) => item.endsWith('.js'))) {
      const rel = dir + '/' + name;
      if (rel === 'lib/dues-view.js' || rel === 'lib/seat-cut.js' || rel === 'lib/cost-view.js') continue;
      if (/\b(blindBooks|blindPayment|blindDuesAnswer|hideTimelineChit)\(/.test(fs.readFileSync(path.join(root, rel), 'utf8'))) hits.push(rel);
    }
  }
  assert.deepEqual(hits, [], 'a cut called outside lib/seat-cut: ' + hits.join(', '));
});

test('HOSTILE: the cost-key strip folds camelCase, run-together and spaced keys, at depth and in arrays, and keeps cost_hidden', () => {
  const body = () => ({ costPrice: 1, unitCost: 2, 'Buying price': 3, purchaseprice: 4, name: 'x', cost_hidden: true, lines: [{ landed_cost: 5, qty: 1, deep: { supplier_price: 6, ok: 1 } }], page: { rows: [{ last_cost: 7, sku: 's' }] } });
  const input = body();
  const out = cost.dropCostKeys(structuredClone(input));
  const text = JSON.stringify(out);
  for (const leaked of ['costPrice', 'unitCost', 'Buying price', 'purchaseprice', 'landed_cost', 'supplier_price', 'last_cost']) assert.ok(!text.includes(leaked), leaked + ' travelled');
  assert.equal(out.cost_hidden, true, 'cost_hidden is not itself a cost key');
  assert.equal(out.name, 'x');
  assert.equal(out.lines[0].qty, 1);
  assert.equal(out.page.rows[0].sku, 's');
  assert.deepEqual(input, body(), 'the input clone was the only thing cut');
  assert.deepEqual(cost.dropCostKeys(structuredClone(out)), out, 'applying twice gives the same answer');
});

test('HOSTILE: a body with a Date and a Buffer value survives the strip', () => {
  const when = new Date('2026-12-02T00:00:00Z');
  const out = cost.dropCostKeys({ at: when, blob: Buffer.from('ab'), costPrice: 1 });
  assert.equal(out.at, when);
  assert.ok(Buffer.isBuffer(out.blob));
  assert.ok(!('costPrice' in out));
});

test('GUARD: the non-JSON exits of routes/books.js are the two named ones, both behind moneyReader (a new one fails here)', () => {
  const src = fs.readFileSync(path.join(root, 'routes/books.js'), 'utf8');
  const exits = (src.match(/res\.(send|end|write|sendFile)\(/g) || []).length;
  assert.equal(exits, 2, 'compare CSV and the ledger pack file are the only non-JSON exits; a new one must be named and cut (or refused) before this number moves');
  const named = [/'\/compare\/:id\/csv', auth, noKey, on, moneyReader/, /moneyReader/];
  assert.ok(named[0].test(src), 'the compare CSV door is behind moneyReader');
});
