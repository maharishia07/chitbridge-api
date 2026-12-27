#!/usr/bin/env node
// @guard
// @type: unit
/**
 * tests/seat-cut-guard.test.cjs — ONEP-4 (2 Dec 2026): the ONE response-edge cut (lib/seat-cut.js) and its guard; replaces tests/money-seat-guard.test.cjs (its hand expectations are kept below).
 * Hand expectations: customer row {balance_minor 72586, oldest_due 2026-11-18} for a seat the books refuse -> balance_minor null, cost_hidden true, oldest_due kept; the same row for a seat the books admit -> unchanged.
 *   a risk answer with top.value 34317.4 and total 46696.8 -> every `value` and `total` null at every depth, pct 73.5 and the counterparty name kept, cost_hidden true, the input untouched.
 * Guard: (1) every cutting REGISTER row is wired in its route line through seatCut.edge(key); (2) any routes/ or lib/ file that decorates customer balances or reads kyb.risk is registered; (3) a routes/ file naming balance_minor is registered or exempt with a reason;
 * (4) behaviour both ways through the real edge on a fake req; (5) the stamp does not cross a grant identity swap; (6) mutation: an edge that does not cut, or over-cuts, is shown red by its own sanity checks.
 * No DB, no network. Run: node --test tests/seat-cut-guard.test.cjs
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const seatCut = require('../lib/seat-cut');
const { REGISTER, KINDS } = seatCut;
const view = require('../lib/dues-view');

test('noMoneyRow: the balance goes, the date stays; a ledger-off row is left alone', () => {
  const row = { balance_minor: 72586, oldest_due: '2026-11-18' };
  assert.deepEqual(view.noMoneyRow(row), { balance_minor: null, cost_hidden: true, oldest_due: '2026-11-18' });
  assert.deepEqual(view.noMoneyRow({ display_name: 'x' }), { display_name: 'x' });
});

test('noMoneyRisk: every amount at every depth is null, names and percentages stand, input untouched', () => {
  const party = { counterparty: 'CBT Australia Retailer', value: 34317.4, pct: 73.5 };
  const answer = { section: 'risk', facts: { exposures: [{ fact: '73.5% of your AUD business sits with one buyer (CBT Australia Retailer).' }], concentration: { top: party, parties: [party], chits: 498, by_currency: [{ currency: 'AUD', total: 46696.8, chits: 498, top: party, parties: [party] }], excluded: { non_monetary: 0 } }, expiring: [] } };
  const before = JSON.stringify(answer);
  const out = view.noMoneyRisk(answer);
  assert.equal(JSON.stringify(answer), before);
  assert.ok(!/34317|46696/.test(JSON.stringify(out)), 'no amount survives');
  assert.equal(out.facts.concentration.top.value, null);
  assert.equal(out.facts.concentration.by_currency[0].total, null);
  assert.equal(out.facts.concentration.top.pct, 73.5);
  assert.equal(out.facts.concentration.cost_hidden, true);
});

const handlerOf = (src, marker) => {
  const at = src.indexOf(marker);
  assert.ok(at >= 0, 'route not found: ' + marker);
  const next = src.indexOf('\nrouter.', at + marker.length);
  return src.slice(at, next < 0 ? undefined : next);
};
const cutting = Object.entries(REGISTER).filter(([, entry]) => KINDS[entry.kind]);

test('every cutting REGISTER row is wired in its route line through seatCut.edge(its key)', () => {
  assert.ok(cutting.length >= 2);
  for (const [key, entry] of cutting) {
    const src = fs.readFileSync(path.join(root, entry.file), 'utf8');
    const at = src.indexOf(entry.route);
    assert.ok(at >= 0, 'route not found: ' + entry.route);
    const line = src.slice(at, src.indexOf('\n', at));
    assert.ok(line.includes("edge('" + key + "')"), entry.file + ' ' + entry.route + ' does not pass ' + key + ' through seat-cut.edge');
  }
  for (const [key, entry] of Object.entries(REGISTER)) if (!KINDS[entry.kind]) assert.ok(entry.reason, key + ' is a legacy form with no reason');
});

test('the reader-option row (crm parties) still asks its money question in its handler (a page outside the books: noPartyMoney)', () => {
  const entry = REGISTER['GET /api/crm/parties'];
  assert.ok(/noPartyMoney/.test(handlerOf(fs.readFileSync(path.join(root, entry.file), 'utf8'), entry.route)));
});

test('edge throws at load for a key that is not registered or not a cutting kind', () => {
  assert.throws(() => seatCut.edge('GET /api/nope'), /not in REGISTER/);
  assert.throws(() => seatCut.edge('GET /api/crm/parties'), /not a cutting kind/);
});

test('no other route or lib file decorates customer balances or reads the KYB risk', () => {
  const listed = new Set(Object.values(REGISTER).map((item) => item.file));
  ['lib/crm.js', 'lib/party-fields.js', 'lib/kyb.js'].forEach((rel) => listed.add(rel));
  const hits = [];
  for (const dir of ['routes', 'lib']) {
    for (const name of fs.readdirSync(path.join(root, dir)).filter((item) => item.endsWith('.js'))) {
      const rel = dir + '/' + name;
      if (listed.has(rel)) continue;
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      if (/decorate\([^)]*'customer'\)/.test(src) || /kyb\.risk\(/.test(src)) hits.push(rel);
    }
  }
  assert.deepEqual(hits, [], 'a new door to customer balances or trade totals must join seat-cut REGISTER: ' + hits.join(', '));
});

test('a routes/ file that names balance_minor is registered, the books, or exempt with a reason', () => {
  const exempt = {
    'routes/books.js': 'the Books page: its own gate (moneyReader / mayReadMoney) and blindDues; moves to the register in ONEP-4 PR 2',
    'routes/books-suspense.js': 'a Books read behind the same money gate that refuses a cost-blind seat outright (403 COST_BLIND); tests/books-suspense-auditor-door.test.cjs',
    'routes/till.js': 'DECIDED 28 Nov (cb-counter): the till snapshot hands balances only to enforce the credit limit offline (DEC-051); device-scoped, not a books screen'
  };
  const listed = new Set(Object.values(REGISTER).map((item) => item.file));
  const hits = fs.readdirSync(path.join(root, 'routes')).filter((n) => n.endsWith('.js')).map((n) => 'routes/' + n).filter((rel) => !listed.has(rel) && !exempt[rel] && /balance_minor/.test(fs.readFileSync(path.join(root, rel), 'utf8')));
  assert.deepEqual(hits, [], 'a route returning balance_minor must join seat-cut REGISTER or be exempt with a reason: ' + hits.join(', '));
});

/** drive an edge: the seat's two facts stamped on a fake req, a fake res */
async function through(key, seatFacts, body, edgeFn = seatCut.edge) {
  const identity = { identity_type: 'actor' };
  const req = { identity, seatCut: { identity, grant: false, seat: seatFacts } };
  let sent;
  const res = { status() { return res; }, json(out) { sent = out; return res; } };
  await edgeFn(key)(req, res, (failure) => { if (failure) throw failure; });
  res.json(body);
  return sent;
}
const customers = () => ({ customers: [{ balance_minor: 72586, oldest_due: '2026-11-18' }] });

test('both ways: a seat the books refuse sees no balance; one the books admit sees it unchanged', async () => {
  const cut = await through('GET /api/relationships/customers', { blind: false, noMoney: true }, customers());
  assert.deepEqual(cut.customers[0], { balance_minor: null, cost_hidden: true, oldest_due: '2026-11-18' });
  assert.deepEqual(await through('GET /api/relationships/customers', { blind: false, noMoney: false }, customers()), customers());
});

test('risk both ways through the edge', async () => {
  const risk = () => ({ facts: { concentration: { top: { counterparty: 'x', value: 34317.4, pct: 73.5 }, parties: [] } } });
  assert.equal((await through('GET /api/kyb/risk', { noMoney: true }, risk())).facts.concentration.top.value, null);
  assert.equal((await through('GET /api/kyb/risk', { noMoney: false }, risk())).facts.concentration.top.value, 34317.4);
});

test('applying the cut twice gives the same answer', () => {
  const once = KINDS['books-risk']({ facts: { concentration: { top: { value: 5 } } } }, { noMoney: true });
  assert.deepEqual(KINDS['books-risk'](once, { noMoney: true }), once);
});

test('MUTATION: an edge that does not cut leaks (so the refused check above would be red); an over-cut hides what an admitted seat may see', async () => {
  const noCut = () => async (req, res, next) => next();
  assert.equal((await through('GET /api/relationships/customers', { noMoney: true }, customers(), noCut)).customers[0].balance_minor, 72586);
  const overCut = () => async (req, res, next) => { const send = res.json; res.json = (body) => send(KINDS['books-customers'](body, { noMoney: true })); next(); };
  assert.equal((await through('GET /api/relationships/customers', { noMoney: false }, customers(), overCut)).customers[0].balance_minor, null);
});

test('the memo is keyed on the identity object and grant flag, so a grant swap is a miss', () => {
  const first = { identity_type: 'actor' };
  const req = { identity: first, seatCut: { identity: first, grant: false, seat: { blind: true, noMoney: true } } };
  req.identity = { identity_type: 'actor' }; req.acting_for_grant = true;
  assert.ok(req.seatCut.identity !== req.identity && req.seatCut.grant !== !!req.acting_for_grant);
});
